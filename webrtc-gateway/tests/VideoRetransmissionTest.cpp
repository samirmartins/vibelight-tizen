#include "webrtc/VideoRetransmission.h"
#include <rtc/rtp.hpp>

#include <algorithm>
#include <array>
#include <iostream>
#include <stdexcept>
#include <vector>

namespace {
constexpr std::size_t PacketBytes = 1212; // 12-byte RTP header plus 1200 encoded bytes.
void require(bool value, const char* message) {
    if (!value) throw std::runtime_error(message);
}
rtc::message_ptr packet(std::uint16_t sequence, bool last = false) {
    auto data = rtc::make_message(PacketBytes);
    auto* header = reinterpret_cast<rtc::RtpHeader*>(data->data());
    header->preparePacket(); header->setPayloadType(96); header->setSeqNumber(sequence);
    header->setSsrc(42); header->setTimestamp(90000); header->setMarker(last);
    std::fill(data->begin() + 12, data->end(), std::byte(sequence & 255));
    return data;
}
void store(rtc::RtcpNackResponder& responder, const rtc::message_ptr& data) {
    const rtc::binary original(data->begin(), data->end());
    rtc::message_vector messages{data};
    responder.outgoing(messages, [](rtc::message_ptr) {
        throw std::runtime_error("NACK storage sent unsolicited media");
    });
    require(messages.size() == 1 && messages.front() == data
            && static_cast<const rtc::binary&>(*data) == original,
            "NACK storage withheld, copied, replaced or modified the outgoing packet");
}
rtc::message_ptr nack(const std::vector<std::uint16_t>& missing, std::uint16_t mask = 0) {
    auto data = rtc::make_message(12 + 4 * missing.size(), rtc::Message::Control);
    auto* bytes = reinterpret_cast<unsigned char*>(data->data());
    bytes[0] = 0x81; bytes[1] = 205; // RTPFB, Generic NACK (RFC 4585).
    const auto words = static_cast<unsigned>(data->size() / 4 - 1);
    bytes[2] = words >> 8; bytes[3] = words & 255;
    bytes[7] = 7; bytes[11] = 42; // Synthetic receiver SSRC and media SSRC.
    for (std::size_t i = 0; i < missing.size(); ++i) {
        const auto offset = 12 + 4 * i;
        bytes[offset] = missing[i] >> 8; bytes[offset + 1] = missing[i] & 255;
        bytes[offset + 2] = mask >> 8; bytes[offset + 3] = mask & 255;
    }
    return data;
}
std::vector<rtc::message_ptr> request(rtc::RtcpNackResponder& responder,
                                     const std::vector<std::uint16_t>& missing) {
    std::vector<rtc::message_ptr> recovered;
    rtc::message_vector messages{nack(missing)};
    responder.incoming(messages, [&](rtc::message_ptr data) { recovered.push_back(std::move(data)); });
    return recovered;
}

void baselineLimit() {
    rtc::RtcpNackResponder baseline;
    auto first = packet(1);
    store(baseline, first);
    for (unsigned i = 2; i <= 1024; ++i) store(baseline, packet(i));
    require(request(baseline, {1}).empty() && request(baseline, {1024}).size() == 1,
            "The frozen 512-packet baseline no longer reproduces early-packet eviction");
}

void largeFrame(std::size_t framePackets, std::uint16_t start, std::size_t laterPackets) {
    auto responder = gateway::makeVideoNackResponder();
    const std::array<std::size_t, 3> indices{0, framePackets / 2, framePackets - 1};
    std::vector<rtc::message_ptr> lost;
    std::vector<rtc::binary> original;
    std::vector<std::uint16_t> missing;
    for (std::size_t i = 0; i < framePackets; ++i) {
        const auto sequence = static_cast<std::uint16_t>(start + i);
        auto data = packet(sequence, i + 1 == framePackets);
        store(*responder, data);
        if (std::find(indices.begin(), indices.end(), i) != indices.end()) {
            lost.push_back(data); original.emplace_back(data->begin(), data->end()); missing.push_back(sequence);
        }
    }
    // A delayed NACK arrives after later RTP packets, without a wall-clock sleep.
    for (std::size_t i = 0; i < laterPackets; ++i)
        store(*responder, packet(static_cast<std::uint16_t>(start + framePackets + i)));
    const auto recovered = request(*responder, missing);
    require(recovered.size() == lost.size(), "A large frame evicted its missing packets before NACK recovery");
    for (std::size_t i = 0; i < lost.size(); ++i) {
        require(recovered[i] == lost[i] && static_cast<const rtc::binary&>(*recovered[i]) == original[i],
                "Retransmission changed payload/header/sequence/timestamp or allocated a replacement packet");
    }
}

void boundedLifetime() {
    std::vector<std::weak_ptr<rtc::Message>> observations;
    {
        auto responder = gateway::makeVideoNackResponder();
        for (std::size_t i = 0; i < gateway::VideoNackPacketCapacity + 32; ++i) {
            auto data = packet(static_cast<std::uint16_t>(i));
            observations.push_back(data); store(*responder, data);
        }
        const auto retained = std::count_if(observations.begin(), observations.end(),
            [](const auto& weak) { return !weak.expired(); });
        require(retained == gateway::VideoNackPacketCapacity && observations.front().expired(),
                "Retransmission storage exceeded its packet bound");
        require(request(*responder, {0}).empty()
                && request(*responder, {static_cast<std::uint16_t>(gateway::VideoNackPacketCapacity + 31)}).size() == 1,
                "Cache eviction lost a recent packet or retained an expired entry");
    }
    require(std::all_of(observations.begin(), observations.end(), [](const auto& weak) { return weak.expired(); }),
            "Session teardown retained retransmission payloads");
    auto fresh = gateway::makeVideoNackResponder();
    require(request(*fresh, {0, 42}).empty(), "A new session reused old retransmission history");
}

void bitmaskAndCompoundFeedback() {
    auto responder = gateway::makeVideoNackResponder();
    for (const auto sequence : {65535, 0, 2}) store(*responder, packet(sequence));
    auto feedback = nack({65535}, 0x0005); // PID + bitmask recovers 65535, 0 and 2.
    auto compound = rtc::make_message(8 + feedback->size(), rtc::Message::Control);
    auto* bytes = reinterpret_cast<unsigned char*>(compound->data());
    bytes[0] = 0x80; bytes[1] = 201; bytes[3] = 1; bytes[7] = 7;
    std::copy(feedback->begin(), feedback->end(), compound->begin() + 8);
    std::vector<std::uint16_t> recovered;
    rtc::message_vector messages{compound};
    responder->incoming(messages, [&](rtc::message_ptr data) {
        recovered.push_back(reinterpret_cast<const rtc::RtpHeader*>(data->data())->seqNumber());
    });
    require(recovered == std::vector<std::uint16_t>{65535, 0, 2},
            "Compound RTCP or NACK bitmask/sequence rollover recovery changed");
}
}

int main() {
    try {
        baselineLimit();
        for (const auto count : {64U, 512U, 1024U, 3456U})
            for (const auto start : {100U, 65000U})
                for (const auto later : {0U, 256U}) largeFrame(count, start, later);
        boundedLifetime(); bitmaskAndCompoundFeedback();
        std::cout << "NACK: 16 loss/burst/rollover cases, bounded lifetime and compound/bitmask feedback passed\n";
    } catch (const std::exception& error) { std::cerr << error.what() << '\n'; return 1; }
}
