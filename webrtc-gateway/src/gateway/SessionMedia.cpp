#include "gateway/SessionMedia.h"
#include "gateway/GatewayLifecycle.h"
#include "gateway/GatewayProtocol.h"
#include "gateway/GatewaySession.h"
#include "gateway/SessionMessages.h"
#include "moonlight/input/MoonlightInputBridge.h"
#include "platform/PlatformPolicy.h"
#include "webrtc/WebRtcMediaSender.h"

#include <algorithm>
#include <chrono>
#include <sstream>
#include <thread>
#include <utility>

namespace gateway {
namespace {

constexpr double VideoFrameRate = 60.0;
constexpr std::uint32_t VideoRtpClockRate = WebRtcVideoRtpClockRate;
constexpr auto VideoSamplePath = "samples/test-720p60.h264";
constexpr auto AudioSamplePath = "samples/test-tone-48k-stereo.opus";

} // namespace

SessionMedia::SessionMedia(SessionMessages& messages, moonlight::MoonlightIdentity* identity, Options options)
    : messages_(messages)
    , identity_(identity)
    , options_(std::move(options))
    , processPolicyApi_(platform::makeProcessPolicyApi())
    , streamingPolicy_(*processPolicyApi_, [this](const std::string& message) { messages_.log(message); })
{
}

void SessionMedia::loadSamples()
{
    videoSource_ = std::make_unique<::moonlight::H264AnnexBReader>(VideoSamplePath);
    audioSource_ = std::make_unique<::moonlight::OpusFileReader>(AudioSamplePath);

    std::ostringstream message;
    message << "Loaded H.264 sample: " << videoSource_->accessUnits().size()
            << " access units";
    messages_.log(message.str());
    message.str("");
    message.clear();
    message << "Loaded Opus sample: " << audioSource_->packets().size()
            << " encoded packets";
    messages_.log(message.str());
}

void SessionMedia::start(const std::shared_ptr<Session>& session, std::uint64_t sessionId)
{
    const std::weak_ptr<Session> weakSession = session;
    session->streamingThread = std::thread([this, weakSession, sessionId] {
        if (const auto currentSession = weakSession.lock();
            currentSession && currentSession->isCurrent(sessionId)) {
            if (identity_) {
                streamMoonlightMedia(currentSession);
            } else {
                streamTestMedia(*currentSession);
            }
        }
    });
}

void SessionMedia::streamMoonlightMedia(const std::shared_ptr<Session>& session)
{
    if (!session->waitForMediaTracks()) {
        messages_.sendSessionStatus(session, "error", "Media negotiation cancelled or timed out");
        return;
    }

    // For the whole Moonlight session, keep the gateway out of Windows background
    // power/timer throttling and above ordinary game priority; restored on exit.
    const auto processPolicy = streamingPolicy_.acquire();
    messages_.sendSessionStatus(session, "connecting-sunshine");
    auto options = options_();
    options.applicationId = session->applicationId;
    options.settings = session->settings;
    options.resumeOnly = session->resumeOnly;

    auto moonlightSession = std::make_shared<moonlight::MoonlightSession>(
        *session->mediaSender,
        *identity_,
        std::move(options),
        messages_.diagnosticLogger(),
        [weakSession = std::weak_ptr<Session>(session)] {
            if (const auto currentSession = weakSession.lock()) {
                currentSession->requestStreamingStop();
            }
        },
        [weakInputBridge = std::weak_ptr<moonlight::MoonlightInputBridge>(
             session->inputBridge)](std::uint16_t controllerNumber,
                                    std::uint16_t lowFrequencyMotor,
                                    std::uint16_t highFrequencyMotor) {
            if (const auto inputBridge = weakInputBridge.lock()) {
                inputBridge->handleRumble(controllerNumber,
                                           lowFrequencyMotor,
                                           highFrequencyMotor);
            }
        },
        [weakInputBridge = std::weak_ptr<moonlight::MoonlightInputBridge>(
             session->inputBridge)](std::uint16_t controllerNumber,
                                    std::uint16_t leftTriggerMotor,
                                    std::uint16_t rightTriggerMotor) {
            if (const auto inputBridge = weakInputBridge.lock()) {
                inputBridge->handleTriggerRumble(controllerNumber,
                                                  leftTriggerMotor,
                                                  rightTriggerMotor);
            }
        });
    {
        const std::lock_guard lock(session->streamMutex);
        session->moonlightSession = moonlightSession;
    }
    // Forward Moonlight's own poor/okay transition to the TV banner. This is
    // the same status callback the 4.0.4 client uses; no diagnostic sampler
    // is involved and a closed socket must not break the receive thread.
    moonlightSession->setConnectionStatusHandler(
        [weakSession = std::weak_ptr<Session>(session)](bool poor) {
            const auto currentSession = weakSession.lock();
            if (!currentSession || !currentSession->streamingActive.load()) {
                return;
            }
            // Queue only: the control-stream callback must never wait on the
            // TV socket or format a message. The streaming thread delivers FIFO.
            {
                const std::lock_guard lock(currentSession->streamMutex);
                if (currentSession->pendingConnectionWarnings.size() >= 4) {
                    currentSession->pendingConnectionWarnings.pop_front();
                }
                currentSession->pendingConnectionWarnings.push_back(poor);
            }
            currentSession->streamCondition.notify_one();
        });

    try {
        messages_.sendSessionStatus(session, "starting-moonlight");
        moonlightSession->start();
        session->inputBridge->setMoonlightSessionActive(true);
        {
            const std::lock_guard lock(session->streamMutex);
            session->streamingActive = true;
            session->streamStartedAt = unixNow();
        }
        messages_.sendSessionStatus(session, "streaming");
        std::unique_lock lock(session->streamMutex);
        // Every 2 s the PC's encode time per frame goes to the TV's diagnosis (0.1.2).
        constexpr auto hostStatsPeriod = std::chrono::seconds(2);
        auto nextHostStats = std::chrono::steady_clock::now() + hostStatsPeriod;
        while (!session->stopRequested) {
            const bool signalled = session->streamCondition.wait_until(lock, nextHostStats, [&session] {
                return session->stopRequested
                    || !session->pendingConnectionWarnings.empty()
                    || session->mediaFactsPending;
            });
            if (session->stopRequested) {
                break;
            }
            if (!signalled) {
                nextHostStats = std::chrono::steady_clock::now() + hostStatsPeriod;
                lock.unlock();
                const auto window = moonlightSession->takeHostProcessing();
                if (window.frames > 0) {
                    try {
                        messages_.sendJson(session, protocol::makeHostStats(
                            window.frames, window.meanMs, window.maxMs));
                    } catch (const std::exception& error) {
                        messages_.log("Host stats delivery failed: " + std::string(error.what()));
                    }
                }
                lock.lock();
                continue;
            }
            if (session->mediaFactsPending) {
                session->mediaFactsPending = false;
                const bool negotiated = session->playoutDelayNegotiated;
                const std::string priority = session->networkPriority;
                lock.unlock();
                try {
                    messages_.sendJson(session, protocol::makeMediaFacts(negotiated, priority));
                } catch (const std::exception& error) {
                    messages_.log("Media facts delivery failed: " + std::string(error.what()));
                }
                lock.lock();
                continue;
            }
            const bool poor = session->pendingConnectionWarnings.front();
            session->pendingConnectionWarnings.pop_front();
            lock.unlock();
            try {
                messages_.sendJson(session,
                         protocol::makeConnectionStatus(poor));
            } catch (const std::exception& error) {
                messages_.log("Connection warning delivery failed: "
                    + std::string(error.what()));
            }
            lock.lock();
        }
    } catch (const std::exception& error) {
        messages_.log("Moonlight streaming error: " + std::string(error.what()));
        messages_.sendSessionStatus(session, "error", error.what());
        session->requestStreamingStop();
    }

    session->inputBridge->setMoonlightSessionActive(false);
    moonlightSession->stop();
    {
        const std::lock_guard lock(session->streamMutex);
        session->streamingActive = false;
        session->moonlightSession.reset();
    }
    messages_.log("Moonlight streaming stopped");
}

void SessionMedia::streamTestMedia(Session& session)
{
    if (!session.waitForMediaTracks()) {
        return;
    }

    messages_.log("Video streaming started");
    messages_.log("Audio streaming started");

    using Clock = std::chrono::steady_clock;
    const auto streamStart = Clock::now();
    auto nextVideoReport = streamStart + std::chrono::seconds(1);
    auto nextAudioReport = streamStart + std::chrono::seconds(1);
    std::uint64_t videoFramesSent = 0;
    std::uint64_t videoBytesSent = 0;
    std::uint64_t audioPacketsSent = 0;
    std::uint64_t audioBytesSent = 0;
    std::size_t videoFrameIndex = 0;
    std::size_t audioPacketIndex = 0;
    std::uint64_t audioSamplesSent = 0;
    std::chrono::microseconds audioElapsed{0};

    while (true) {
        {
            const std::lock_guard lock(session.streamMutex);
            if (session.stopRequested || !session.peerConnected || !session.videoTrackOpen
                || !session.audioTrackOpen) {
                break;
            }
        }

        const std::chrono::duration<double> videoTimestamp(
            static_cast<double>(videoFramesSent) / VideoFrameRate);
        const std::chrono::duration<double> audioTimestamp = audioElapsed;
        const bool sendVideo = videoTimestamp <= audioTimestamp;
        const std::chrono::duration<double> mediaTimestamp =
            sendVideo ? videoTimestamp : audioTimestamp;
        const auto sendTime = streamStart
            + std::chrono::duration_cast<Clock::duration>(mediaTimestamp);

        {
            std::unique_lock lock(session.streamMutex);
            if (session.streamCondition.wait_until(lock, sendTime, [&session] {
                    return session.stopRequested || !session.peerConnected
                        || !session.videoTrackOpen || !session.audioTrackOpen;
                })) {
                break;
            }
        }

        try {
            if (sendVideo) {
                const bool keyframeRequested = session.videoKeyframeRequested.exchange(
                    false, std::memory_order_relaxed);
                bool idrScheduled = false;
                if (keyframeRequested) {
                    const auto idrIndex = videoSource_->firstIdrAccessUnitIndex();
                    if (idrIndex) {
                        videoFrameIndex = *idrIndex;
                        idrScheduled = true;
                    }
                }

                const auto& accessUnit = videoSource_->accessUnits()[videoFrameIndex];
                const auto rtpTimestamp = session.videoRtpStartTimestamp
                    + static_cast<std::uint32_t>(
                        (videoFramesSent * VideoRtpClockRate)
                        / static_cast<std::uint64_t>(VideoFrameRate));
                const auto* frameBegin = reinterpret_cast<const std::byte*>(accessUnit.data());
                session.mediaSender->sendVideoAccessUnit(VideoCodec::H264,
                    VideoAccessUnit(frameBegin, frameBegin + accessUnit.size()), rtpTimestamp);

                ++videoFramesSent;
                videoBytesSent += accessUnit.size();
                ++videoFrameIndex;

                if (idrScheduled) {
                    messages_.log("H.264 IDR sent in response to RTCP PLI/FIR");
                } else if (keyframeRequested) {
                    messages_.log("RTCP PLI/FIR response unavailable: sample has no H.264 IDR");
                }

                if (videoFrameIndex == videoSource_->accessUnits().size()) {
                    videoFrameIndex = 0;
                    messages_.log("Video loop restarted");
                }
            } else {
                const auto& packet = audioSource_->packets()[audioPacketIndex];
                const auto rtpTimestamp = session.audioRtpStartTimestamp
                    + static_cast<std::uint32_t>(audioSamplesSent);
                session.mediaSender->sendOpusPacket(packet, rtpTimestamp);

                ++audioPacketsSent;
                audioBytesSent += packet.size();
                const auto packetDuration = audioSource_->packetDuration(audioPacketIndex);
                const auto packetSampleCount =
                    audioSource_->packetSampleCounts()[audioPacketIndex];
                audioElapsed += packetDuration;
                audioSamplesSent += packetSampleCount;
                ++audioPacketIndex;

                if (audioPacketIndex == audioSource_->packets().size()) {
                    audioPacketIndex = 0;
                    messages_.log("Audio loop restarted");
                }
            }
        } catch (const std::exception& error) {
            messages_.log("Media streaming error: " + std::string(error.what()));
            session.requestStreamingStop();
            break;
        }

        const auto now = Clock::now();
        if (now >= nextVideoReport) {
            std::ostringstream message;
            message << "Video streaming: " << videoFramesSent << " frames sent, "
                    << videoBytesSent << " bytes";
            messages_.log(message.str());

            do {
                nextVideoReport += std::chrono::seconds(1);
            } while (nextVideoReport <= now);
        }
        if (now >= nextAudioReport) {
            std::ostringstream message;
            message << "Audio streaming: " << audioPacketsSent << " packets sent, "
                    << audioBytesSent << " bytes";
            messages_.log(message.str());

            do {
                nextAudioReport += std::chrono::seconds(1);
            } while (nextAudioReport <= now);
        }
    }

    messages_.log("Video streaming stopped");
    messages_.log("Audio streaming stopped");
}

} // namespace gateway
