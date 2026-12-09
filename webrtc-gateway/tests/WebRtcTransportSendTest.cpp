#include "webrtc/WebRtcMediaSender.h"
#include "webrtc/VideoRetransmission.h"

#include <rtc/rtc.hpp>
#include <sys/socket.h>

#include <algorithm>
#include <array>
#include <cerrno>
#include <chrono>
#include <condition_variable>
#include <iostream>
#include <mutex>
#include <stdexcept>
#include <thread>
#include <vector>

namespace {
using namespace std::chrono_literals;
constexpr std::uint8_t videoPayload = 96, audioPayload = 111;
constexpr std::uint32_t videoSsrc = 42, audioSsrc = 43;

struct RtpHeader {
    unsigned payloadType;
    std::uint16_t sequence;
    std::uint32_t timestamp;
    std::uint32_t ssrc;
};
RtpHeader readHeader(const unsigned char* bytes)
{
    const auto u32 = [bytes](int offset) {
        return (std::uint32_t(bytes[offset]) << 24) | (std::uint32_t(bytes[offset + 1]) << 16)
            | (std::uint32_t(bytes[offset + 2]) << 8) | bytes[offset + 3];
    };
    return {bytes[1] & 127u, std::uint16_t((bytes[2] << 8) | bytes[3]), u32(4), u32(8)};
}

struct SendFault {
    unsigned payload;
    int error;
    unsigned failMask;
    std::array<RtpHeader, 4> attempts{};
    unsigned count = 0;
};
thread_local SendFault* activeFault = nullptr;

void require(bool ok, const char* message)
{
    if (!ok) throw std::runtime_error(message);
}
}

extern "C" ssize_t __real_sendto(int, const void*, size_t, int, const sockaddr*, socklen_t);
extern "C" ssize_t __wrap_sendto(int fd, const void* data, size_t size, int flags,
                                 const sockaddr* address, socklen_t length)
{
    // Restrict injection to synchronous RTP on the selected sending track.
    auto* fault = activeFault;
    const auto* bytes = static_cast<const unsigned char*>(data);
    if (fault && size >= 12 && (bytes[0] >> 6) == 2 && (bytes[1] & 127u) == fault->payload) {
        const auto header = readHeader(bytes);
        if (header.ssrc == (fault->payload == videoPayload ? videoSsrc : audioSsrc)) {
            const auto attempt = fault->count++;
            if (attempt < fault->attempts.size()) {
                fault->attempts[attempt] = header;
                if (fault->failMask & (1u << attempt)) {
                    errno = fault->error;
                    return -1;
                }
            }
        }
    }
    return __real_sendto(fd, data, size, flags, address, length);
}

namespace {
class ReceiveLog {
public:
    void record(const rtc::binary& packet)
    {
        if (packet.size() < 12 || rtc::IsRtcp(packet)) return;
        std::lock_guard lock(mutex);
        packets.push_back(readHeader(reinterpret_cast<const unsigned char*>(packet.data())));
        updated.notify_all();
    }

    void check(SendFault fault, unsigned expectedAttempts)
    {
        require(fault.count == expectedAttempts, "Wrong number of actual UDP send attempts");
        unsigned expectedReceived = 0;
        for (unsigned i = 0; i < expectedAttempts; ++i) {
            if (!(fault.failMask & (1u << i))) ++expectedReceived;
        }
        std::unique_lock lock(mutex);
        const auto timestamp = fault.attempts[0].timestamp;
        const auto received = [&] {
            return std::ranges::count_if(packets, [&](const auto& packet) {
                return packet.payloadType == fault.payload && packet.timestamp == timestamp;
            });
        };
        require(updated.wait_for(lock, 3s, [&] { return received() >= expectedReceived; }),
                "The receiving peer did not get every successful SRTP datagram");
        for (unsigned i = 0; i < expectedAttempts; ++i) {
            const auto& sent = fault.attempts[i];
            const auto count = std::ranges::count_if(packets, [&](const auto& packet) {
                return packet.ssrc == sent.ssrc && packet.timestamp == sent.timestamp
                    && packet.sequence == sent.sequence;
            });
            require(count == ((fault.failMask & (1u << i)) ? 0 : 1),
                    "The received packets do not match the injected UDP failures");
        }
    }

private:
    std::mutex mutex;
    std::condition_variable updated;
    std::vector<RtpHeader> packets;
};

rtc::binary av1Frame()
{
    rtc::binary unit(3593, std::byte{0x37});
    unit[0] = std::byte{0x32};
    unit[1] = std::byte{0x86};
    unit[2] = std::byte{0x1c};
    return unit;
}

template<class Send>
SendFault sendWithFault(SendFault fault, Send send)
{
    activeFault = &fault;
    try {
        send();
    } catch (...) {
        activeFault = nullptr;
        throw;
    }
    activeFault = nullptr;
    return fault;
}

void exerciseTransport()
{
    auto received = std::make_shared<ReceiveLog>();
    rtc::Configuration config;
    config.bindAddress = "127.0.0.1";
    auto source = std::make_shared<rtc::PeerConnection>(config);
    auto sink = std::make_shared<rtc::PeerConnection>(config);
    auto connectSignaling = [](const auto& from, std::weak_ptr<rtc::PeerConnection> to) {
        from->onLocalDescription([to](rtc::Description description) {
            if (auto peer = to.lock()) peer->setRemoteDescription(std::move(description));
        });
        from->onLocalCandidate([to](rtc::Candidate candidate) {
            if (auto peer = to.lock()) peer->addRemoteCandidate(std::move(candidate));
        });
    };
    connectSignaling(source, sink);
    connectSignaling(sink, source);
    struct Incoming {
        std::array<std::shared_ptr<rtc::Track>, 2> tracks;
        std::mutex mutex;
    };
    auto incoming = std::make_shared<Incoming>();
    sink->onTrack([received, incoming](std::shared_ptr<rtc::Track> track) {
        track->onMessage([received](rtc::message_variant message) {
            if (auto* packet = std::get_if<rtc::binary>(&message)) received->record(*packet);
        });
        std::lock_guard lock(incoming->mutex);
        incoming->tracks[track->mid() == "video" ? 0 : 1] = std::move(track);
    });

    rtc::Description::Video video("video", rtc::Description::Direction::SendOnly);
    video.addAV1Codec(videoPayload);
    video.addSSRC(videoSsrc, "loopback");
    auto videoTrack = source->addTrack(video);
    auto videoConfig = std::make_shared<rtc::RtpPacketizationConfig>(videoSsrc, "loopback", videoPayload, 90000);
    auto packetizer = gateway::makeVideoRtpPacketizer(gateway::VideoCodec::AV1, videoConfig);
    packetizer->addToChain(std::make_shared<rtc::RtcpSrReporter>(videoConfig));
    packetizer->addToChain(gateway::makeVideoNackResponder());
    videoTrack->setMediaHandler(packetizer);

    rtc::Description::Audio audio("audio", rtc::Description::Direction::SendOnly);
    audio.addOpusCodec(audioPayload);
    audio.addSSRC(audioSsrc, "loopback");
    auto audioTrack = source->addTrack(audio);
    auto audioConfig = std::make_shared<rtc::RtpPacketizationConfig>(audioSsrc, "loopback", audioPayload, 48000);
    auto opus = std::make_shared<rtc::OpusRtpPacketizer>(audioConfig);
    opus->addToChain(std::make_shared<rtc::RtcpSrReporter>(audioConfig));
    opus->addToChain(std::make_shared<rtc::RtcpNackResponder>());
    audioTrack->setMediaHandler(opus);

    source->setLocalDescription();
    const auto deadline = std::chrono::steady_clock::now() + 8s;
    while ((!videoTrack->isOpen() || !audioTrack->isOpen() || sink->state() != rtc::PeerConnection::State::Connected)
           && std::chrono::steady_clock::now() < deadline) {
        std::this_thread::sleep_for(10ms);
    }
    require(videoTrack->isOpen() && audioTrack->isOpen()
                && sink->state() == rtc::PeerConnection::State::Connected, "Loopback ICE/DTLS did not connect");

    gateway::WebRtcMediaSender sender(videoTrack, audioTrack, gateway::VideoCodec::AV1);
    std::uint32_t videoTimestamp = 90000, audioTimestamp = 48000;
    const auto sendVideo = [&] {
        sender.sendVideoAccessUnit(gateway::VideoCodec::AV1, av1Frame(), videoTimestamp);
        videoTimestamp += 1500;
    };
    const auto sendAudio = [&] {
        constexpr std::array<std::uint8_t, 3> opusSilence{0xf8, 0xff, 0xfe};
        sender.sendOpusPacket(opusSilence, audioTimestamp);
        audioTimestamp += 960;
    };

    received->check(sendWithFault({videoPayload, EAGAIN, 0}, sendVideo), 3);
    for (int error : {EAGAIN, ENOBUFS}) {
        for (unsigned mask : {1u, 2u, 4u, 7u}) {
            const auto failed = sendWithFault({videoPayload, error, mask}, sendVideo);
            received->check(sendWithFault({videoPayload, error, 0}, sendVideo), 3);
            received->check(failed, 3);
            if (mask == 2) {
                std::shared_ptr<rtc::Track> receiver;
                {
                    std::lock_guard lock(incoming->mutex);
                    receiver = incoming->tracks[0];
                }
                require(receiver && receiver->isOpen(), "Missing receiving AV1 track for RTCP");
                rtc::binary feedback(rtc::RtcpNack::Size(1));
                auto* nack = reinterpret_cast<rtc::RtcpNack*>(feedback.data());
                nack->preparePacket(videoSsrc, 1);
                nack->header.setPacketSenderSSRC(7);
                nack->parts[0].setPid(failed.attempts[1].sequence);
                nack->parts[0].setBlp(0);
                require(receiver->send(std::move(feedback)), "SRTCP NACK could not be sent");
                auto repaired = failed;
                repaired.failMask = 0;
                received->check(repaired, 3);
            }
        }
        const auto failed = sendWithFault({audioPayload, error, 1}, sendAudio);
        received->check(sendWithFault({audioPayload, error, 0}, sendAudio), 1);
        received->check(failed, 1);
    }
    videoTrack->close();
    bool closedSendThrew = false;
    try {
        sendVideo();
    } catch (const std::runtime_error&) {
        closedSendThrew = true;
    }
    require(closedSendThrew, "Closed track rejection was not propagated as an exception");
    source->close();
    sink->close();
}
}

int main()
{
    try {
        rtc::InitLogger(rtc::LogLevel::None);
        exerciseTransport();
        rtc::Cleanup().get();
        std::cout << "Eight AV1 and two Opus UDP fault cases passed over loopback SRTP, including two NACK repairs\n";
        return 0;
    } catch (const std::exception& error) {
        rtc::Cleanup().get();
        std::cerr << error.what() << '\n';
        return 1;
    }
}
