// Loopback playout bench sender. It builds the production WebRTC tracks and
// sends paced H.264 and Opus through the real WebRtcMediaSender to a browser
// receiver. Signaling is JSON lines on stdin/stdout; it is not a test of
// decoding quality, host capture or a physical network.
#include "BenchLink.h"
#include "H264AnnexBReader.h"
#include "OpusFileReader.h"
#include "SendTiming.h"
#include "webrtc/SamsungSdp.h"
#include "webrtc/WebRtcMediaSender.h"

#include <nlohmann/json.hpp>
#include <rtc/rtc.hpp>

#include <atomic>
#include <chrono>
#include <cstdlib>
#include <iostream>
#include <mutex>
#include <random>
#include <string>
#include <thread>

namespace {
using Clock = std::chrono::steady_clock;
using Json = nlohmann::json;
std::mutex outputMutex;

void emit(const Json& message)
{
    const std::lock_guard lock(outputMutex);
    std::cout << message.dump() << std::endl;
}

struct Options {
    std::string video;
    std::string audio;
    double seconds = 10;
    // Stress: each video frame leaves up to this many ms late (seeded, frames stay ordered).
    double jitterMs = 0;
    // A/B control: negotiate the extension but do not request immediate rendering.
    bool noPlayoutDelay = false;
    // Bottleneck link shared by audio and video (0 = loopback speed, no link model).
    bench::BenchLink::Config link{0.0};
    // Send video and audio from two threads, as the Moonlight callbacks do, and time every call.
    bool splitThreads = false;
    // Evaluation arms for decisions that need evidence before any product change.
    double paceMbps = 0;           // libdatachannel PacingHandler on the video track only
    int paceIntervalMs = 1;
    int playoutMaxMs = 0;          // playout-delay extension maximum (0 = the product value)
};

Options parse(int argc, char** argv)
{
    Options options;
    for (int i = 1; i < argc; ++i) {
        const std::string key = argv[i];
        if (key == "--no-playout-delay") { options.noPlayoutDelay = true; continue; }
        if (key == "--split-threads") { options.splitThreads = true; continue; }
        if (i + 1 >= argc) throw std::runtime_error("Missing value for " + key);
        if (key == "--video") options.video = argv[i + 1];
        else if (key == "--audio") options.audio = argv[i + 1];
        else if (key == "--seconds") options.seconds = std::atof(argv[i + 1]);
        else if (key == "--jitter-ms") options.jitterMs = std::atof(argv[i + 1]);
        else if (key == "--pace-mbps") options.paceMbps = std::atof(argv[i + 1]);
        else if (key == "--pace-interval-ms") options.paceIntervalMs = std::atoi(argv[i + 1]);
        else if (key == "--playout-max-ms") options.playoutMaxMs = std::atoi(argv[i + 1]);
        else if (key == "--link-mbps") options.link.mbps = std::atof(argv[i + 1]);
        else if (key == "--link-loss-pct") options.link.lossPercent = std::atof(argv[i + 1]);
        else if (key == "--link-queue-ms") options.link.queueMs = std::atof(argv[i + 1]);
        else throw std::runtime_error("Unknown option: " + key);
        ++i;
    }
    if (options.video.empty() || options.audio.empty() || options.seconds <= 0)
        throw std::runtime_error("Usage: PlayoutBenchSender --video f.h264 --audio f.opus --seconds N");
    return options;
}
}

int main(int argc, char** argv)
{
    try {
        const auto options = parse(argc, argv);
        const moonlight::H264AnnexBReader video(options.video);
        const moonlight::OpusFileReader audio(options.audio);
        const auto settings = gateway::defaultStreamSettings();

        rtc::Configuration configuration;
        configuration.disableAutoNegotiation = true;
        auto peer = std::make_shared<rtc::PeerConnection>(configuration);
        peer->onLocalDescription([](rtc::Description description) {
            emit({{"type", "offer"}, {"sdp", std::string(description)}});
        });
        peer->onLocalCandidate([](rtc::Candidate candidate) {
            emit({{"type", "candidate"}, {"candidate", candidate.candidate()}, {"mid", candidate.mid()}});
        });

        rtc::DataChannelInit control;
        control.reliability.unordered = false;
        auto controlChannel = peer->createDataChannel("control", control);
        rtc::DataChannelInit gamepad;
        gamepad.reliability.unordered = true;
        gamepad.reliability.maxRetransmits = 0;
        auto gamepadChannel = peer->createDataChannel("gamepad", gamepad);

        auto tracks = gateway::addWebRtcMediaTracks(*peer, settings, [] {});
        gateway::WebRtcMediaSender sender(tracks.video, tracks.audio, settings.codec);
        // Same chain position a pacer would take: after the NACK responder, so recovery history is unchanged.
        std::shared_ptr<bench::BenchLink> link;
        auto frameDelay = std::make_shared<bench::FrameDelayTracker>();
        if (options.link.mbps <= 0 && options.paceMbps > 0)
            throw std::runtime_error("--pace-mbps requires --link-mbps (the pacer is evaluated against the link)");
        if (options.link.mbps > 0) {
            link = std::make_shared<bench::BenchLink>(options.link);
            // After the NACK responder (recovery history keeps unpaced packets). The pacer sits inside the
            // link handler because it sends later through its own callback.
            std::shared_ptr<rtc::MediaHandler> pacer;
            if (options.paceMbps > 0)
                pacer = std::make_shared<rtc::PacingHandler>(
                    options.paceMbps * 1e6, std::chrono::milliseconds(options.paceIntervalMs));
            // A frame is delivered when the packet carrying the RTP marker bit leaves the link.
            tracks.video->getMediaHandler()->addToChain(link->makeHandler([frameDelay](const rtc::Message& packet) {
                if (packet.size() < 12 || (std::to_integer<unsigned>(packet[1]) & 0x80) == 0) return;
                std::uint32_t timestamp = 0;
                for (int i = 4; i < 8; ++i) timestamp = (timestamp << 8) | std::to_integer<unsigned>(packet[i]);
                frameDelay->delivered(timestamp);
            }, std::move(pacer)));
            tracks.audio->getMediaHandler()->addToChain(link->makeHandler());
        } else if (options.link.lossPercent > 0 || options.link.queueMs > 0) {
            throw std::runtime_error("--link-loss-pct and --link-queue-ms require --link-mbps");
        }
        auto videoTiming = std::make_shared<bench::SendTiming>();
        auto audioTiming = std::make_shared<bench::SendTiming>();
        auto emitStats = [link, config = options.link, split = options.splitThreads, videoTiming, audioTiming, frameDelay] {
            if (link) {
                const auto stats = link->stats();
                emit({{"type", "link"}, {"mbps", config.mbps}, {"lossPercent", config.lossPercent},
                      {"queueLimitMs", config.queueMs}, {"packets", stats.packets}, {"bytes", stats.bytes},
                      {"dropped", stats.dropped}, {"maxQueueMs", stats.maxQueueMs}});
            }
            if (link) {
                const auto summary = frameDelay->summary();
                emit({{"type", "frame-delivery"}, {"calls", summary.count}, {"p50Us", summary.p50Us},
                      {"p99Us", summary.p99Us}, {"maxUs", summary.maxUs}});
            }
            if (split) {
                const auto describe = [](const bench::SendTiming& timing) {
                    const auto summary = timing.summary();
                    return Json{{"calls", summary.count}, {"p50Us", summary.p50Us},
                                {"p99Us", summary.p99Us}, {"maxUs", summary.maxUs}};
                };
                emit({{"type", "send-timing"}, {"video", describe(*videoTiming)}, {"audio", describe(*audioTiming)}});
            }
        };
        peer->setLocalDescription();

        auto quit = std::make_shared<std::atomic<bool>>(false);
        std::thread([peer, quit, settings, videoRtp = tracks.videoRtp, noPlayoutDelay = options.noPlayoutDelay, playoutMaxMs = options.playoutMaxMs, emitStats] {
            std::string line;
            while (std::getline(std::cin, line)) {
                const auto message = Json::parse(line, nullptr, false);
                if (message.is_discarded()) continue;
                if (message["type"] == "answer") {
                    const auto answer = message["sdp"].get<std::string>();
                    // Same steps as the gateway: send on the video payload type the receiver accepted (the fallback when it
                    // refuses H.264 High) and use the extension IDs it accepted.
                    if (const auto payloadType = gateway::negotiatedVideoPayloadType(answer, settings))
                        videoRtp->payloadType = static_cast<std::uint8_t>(*payloadType);
                    const bool immediate = !noPlayoutDelay && gateway::configureVideoPlayoutDelay(videoRtp, answer);
                    // The extension counts in 10 ms units.
                    if (immediate && playoutMaxMs > 0) videoRtp->playoutDelayMax = static_cast<std::uint16_t>(playoutMaxMs / 10);
                    emit({{"type", "playout-delay"}, {"negotiated", immediate}});
                    peer->setRemoteDescription(rtc::Description(answer, "answer"));
                } else if (message["type"] == "candidate") {
                    peer->addRemoteCandidate(rtc::Candidate(
                        message["candidate"].get<std::string>(), message["mid"].get<std::string>()));
                } else if (message["type"] == "bench-stats") {
                    emitStats();
                } else if (message["type"] == "quit") {
                    break;
                }
            }
            quit->store(true);
        }).detach();

        const auto deadline = Clock::now() + std::chrono::seconds(20);
        while (!(tracks.video->isOpen() && tracks.audio->isOpen())) {
            if (Clock::now() > deadline) throw std::runtime_error("Tracks did not open");
            std::this_thread::sleep_for(std::chrono::milliseconds(5));
        }
        emit({{"type", "streaming"}});

        const auto start = Clock::now();
        const auto total = std::chrono::duration<double>(options.seconds);
        const auto& units = video.accessUnits();
        const auto& packets = audio.packets();
        std::size_t videoCount = 0, audioCount = 0, audioSamples = 0;
        const auto videoBase = tracks.videoRtp->startTimestamp;
        const auto audioBase = tracks.audioRtp->startTimestamp;
        std::chrono::duration<double> audioElapsed{0};
        if (options.splitThreads && options.jitterMs > 0)
            throw std::runtime_error("--split-threads cannot be combined with --jitter-ms");
        if (options.splitThreads) {
            // Video and audio each run on their own thread against the production sender, like the
            // Moonlight video and audio callbacks. Only the duration of each call is recorded.
            std::atomic<std::size_t> videoSent{0}, audioSent{0};
            // The receiver closing its tracks at the end of the measurement ends a thread, not the process.
            std::thread videoThread([&] { try {
                for (std::size_t index = 0;; ++index) {
                    const auto due = std::chrono::duration<double>(index / 60.0);
                    if (due >= total) break;
                    std::this_thread::sleep_until(start + std::chrono::duration_cast<Clock::duration>(due));
                    const auto& unit = units[index % units.size()];
                    const auto* begin = reinterpret_cast<const std::byte*>(unit.data());
                    gateway::VideoAccessUnit copy(begin, begin + unit.size());
                    frameDelay->submitted(videoBase + static_cast<std::uint32_t>(index * 1500));
                    const auto before = Clock::now();
                    sender.sendVideoAccessUnit(gateway::VideoCodec::H264, std::move(copy),
                        videoBase + static_cast<std::uint32_t>(index * 1500));
                    videoTiming->add(Clock::now() - before);
                    videoSent = index + 1;
                }
            } catch (const std::exception&) {} });
            std::thread audioThread([&] { try {
                std::chrono::duration<double> elapsed{0};
                std::size_t samples = 0;
                for (std::size_t index = 0; elapsed < total; ++index) {
                    std::this_thread::sleep_until(start + std::chrono::duration_cast<Clock::duration>(elapsed));
                    const auto slot = index % packets.size();
                    const auto before = Clock::now();
                    sender.sendOpusPacket(packets[slot], audioBase + static_cast<std::uint32_t>(samples));
                    audioTiming->add(Clock::now() - before);
                    elapsed += audio.packetDuration(slot);
                    samples += audio.packetSampleCounts()[slot];
                    audioSent = index + 1;
                }
            } catch (const std::exception&) {} });
            videoThread.join();
            audioThread.join();
            emit({{"type", "done"}, {"videoFrames", videoSent.load()}, {"audioPackets", audioSent.load()}});
            for (int i = 0; i < 3000 && !quit->load(); ++i)
                std::this_thread::sleep_for(std::chrono::milliseconds(10));
            peer->close();
            return 0;
        }
        std::mt19937 random(12345);
        std::uniform_real_distribution<double> late(0.0, options.jitterMs);
        auto lastVideoSend = start;
        for (;;) {
            const std::chrono::duration<double> videoTime(videoCount / 60.0);
            const bool sendVideo = videoTime <= audioElapsed;
            const auto due = sendVideo ? videoTime : audioElapsed;
            if (due >= total) break;
            auto sendAt = start + std::chrono::duration_cast<Clock::duration>(due);
            if (sendVideo && options.jitterMs > 0) {
                sendAt = std::max(lastVideoSend, sendAt + std::chrono::duration_cast<Clock::duration>(
                    std::chrono::duration<double, std::milli>(late(random))));
                lastVideoSend = sendAt;
            }
            std::this_thread::sleep_until(sendAt);
            if (sendVideo) {
                const auto& unit = units[videoCount % units.size()];
                const auto* begin = reinterpret_cast<const std::byte*>(unit.data());
                frameDelay->submitted(videoBase + static_cast<std::uint32_t>(videoCount * 1500));
                sender.sendVideoAccessUnit(gateway::VideoCodec::H264,
                    gateway::VideoAccessUnit(begin, begin + unit.size()),
                    videoBase + static_cast<std::uint32_t>(videoCount * 1500));
                ++videoCount;
            } else {
                const auto index = audioCount % packets.size();
                sender.sendOpusPacket(packets[index], audioBase + static_cast<std::uint32_t>(audioSamples));
                audioElapsed += audio.packetDuration(index);
                audioSamples += audio.packetSampleCounts()[index];
                ++audioCount;
            }
        }
        emit({{"type", "done"}, {"videoFrames", videoCount}, {"audioPackets", audioCount}});

        // Keep the connection until the orchestrator finishes measuring.
        for (int i = 0; i < 3000 && !quit->load(); ++i)
            std::this_thread::sleep_for(std::chrono::milliseconds(10));
        peer->close();
        return 0;
    } catch (const std::exception& error) {
        emit({{"type", "error"}, {"message", error.what()}});
        return 1;
    }
}
