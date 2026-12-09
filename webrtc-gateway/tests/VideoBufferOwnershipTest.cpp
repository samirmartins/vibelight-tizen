#include "moonlight/MoonlightMediaBridge.h"
#include <rtc/message.hpp>

#include <algorithm>
#include <array>
#include <cstdlib>
#include <iostream>
#include <memory>
#include <new>
#include <stdexcept>
#include <type_traits>

namespace {
thread_local std::size_t watchedSize = 0;
thread_local std::size_t payloadAllocations = 0;
}

// Count full-payload allocations only inside the synchronous forwarding callback.
void* operator new(std::size_t size) {
    if (watchedSize != 0 && size == watchedSize) ++payloadAllocations;
    if (auto* result = std::malloc(size == 0 ? 1 : size)) return result;
    throw std::bad_alloc();
}
void operator delete(void* data) noexcept { std::free(data); }
void operator delete(void* data, std::size_t) noexcept { std::free(data); }
void* operator new[](std::size_t size) { return ::operator new(size); }
void operator delete[](void* data) noexcept { std::free(data); }
void operator delete[](void* data, std::size_t) noexcept { std::free(data); }

namespace {
static_assert(std::is_same_v<rtc::binary, std::vector<std::byte>>);
void require(bool value, const char* message) {
    if (!value) throw std::runtime_error(message);
}

class RetainingSender final : public gateway::MediaSender {
public:
    // The borrowed overload is a tripwire: using it requires another payload allocation.
    void sendVideoAccessUnit(gateway::VideoCodec codec, std::span<const std::uint8_t> data,
                             std::uint32_t timestamp) {
        const auto* begin = reinterpret_cast<const std::byte*>(data.data());
        retain(codec, rtc::binary(begin, begin + data.size()), timestamp);
    }
    void sendVideoAccessUnit(gateway::VideoCodec codec, std::vector<std::byte> data,
                             std::uint32_t timestamp) {
        retain(codec, std::move(data), timestamp);
    }
    void sendOpusPacket(std::span<const std::uint8_t>, std::uint32_t) override {}
    std::array<std::unique_ptr<rtc::Message>, 2> frames;
    std::array<std::uint32_t, 2> timestamps{};
    std::array<gateway::VideoCodec, 2> codecs{};
    std::size_t count = 0;
private:
    void retain(gateway::VideoCodec codec, rtc::binary data, std::uint32_t timestamp) {
        require(count < frames.size(), "Unexpected extra video submission");
        const auto* originalAllocation = data.data();
        frames[count] = std::make_unique<rtc::Message>(std::move(data));
        require(frames[count]->data() == originalAllocation,
                "libdatachannel message creation copied the owned payload");
        timestamps[count] = timestamp; codecs[count] = codec; ++count;
    }
};

void checkOwnership(gateway::VideoCodec codec, bool diagnosticsEnabled, std::size_t size) {
    RetainingSender sender;
    std::vector<char> payload(size);
    for (std::size_t i = 0; i < size; ++i) payload[i] = static_cast<char>(i * 17U + 3U);
    const auto expected = payload;
    constexpr std::array<std::uint32_t, 2> timestamps{0xfffffff0U, 2984U};
    {
        gateway::MoonlightMediaBridge::Logger logger;
        if (diagnosticsEnabled) logger = [](const std::string&) {};
        gateway::MoonlightMediaBridge bridge(sender,
            gateway::defaultStreamSettings(1920, 1080, codec), std::move(logger));
        auto* callbacks = bridge.videoCallbacks();
        const int format = codec == gateway::VideoCodec::H264 ? VIDEO_FORMAT_H264
            : codec == gateway::VideoCodec::HEVC ? VIDEO_FORMAT_H265 : VIDEO_FORMAT_AV1_MAIN8;
        require(callbacks->setup(format, 1920, 1080, 60, &bridge, 0) == 0, "Video setup failed");
        callbacks->start();
        const auto split = static_cast<int>(size / 3);
        LENTRY second{nullptr, payload.data() + split, static_cast<int>(size) - split, BUFFER_TYPE_PICDATA};
        LENTRY first{&second, payload.data(), split, BUFFER_TYPE_PICDATA};
        DECODE_UNIT unit{};
        unit.fullLength = static_cast<int>(size); unit.bufferList = &first;
        for (std::size_t frame = 0; frame < timestamps.size(); ++frame) {
            unit.frameType = frame == 0 ? FRAME_TYPE_IDR : FRAME_TYPE_PFRAME;
            unit.rtpTimestamp = timestamps[frame];
            payloadAllocations = 0; watchedSize = size;
            const int result = callbacks->submitDecodeUnit(&unit);
            watchedSize = 0;
            require(result == DR_OK && sender.count == frame + 1, "Video submission failed");
            require(payloadAllocations == 1,
                    "Video forwarding allocated the complete encoded payload more than once");
            const auto diagnostics = bridge.lastVideoFrame();
            require(diagnostics.has_value() == diagnosticsEnabled, "Diagnostic OFF behavior changed");
            if (diagnostics) require(diagnostics->bytes == size
                    && diagnostics->rtpTimestamp == timestamps[frame],
                    "Moving the payload changed diagnostic size or RTP timestamp");
        }
        callbacks->stop(); callbacks->cleanup();
    }
    std::fill(payload.begin(), payload.end(), 0);
    require(sender.frames[0]->data() != sender.frames[1]->data(), "Successive frames alias one payload");
    for (std::size_t frame = 0; frame < timestamps.size(); ++frame) {
        const auto& retained = *sender.frames[frame];
        require(retained.size() == expected.size() && sender.timestamps[frame] == timestamps[frame]
                && sender.codecs[frame] == codec, "Retained frame metadata changed");
        const auto* begin = reinterpret_cast<const char*>(retained.data());
        require(std::equal(expected.begin(), expected.end(), begin),
                "Encoded bytes changed or outlived the source/bridge incorrectly");
    }
}
}

int main() {
    try {
        for (const auto codec : {gateway::VideoCodec::H264, gateway::VideoCodec::HEVC, gateway::VideoCodec::AV1})
            for (const bool diagnostics : {false, true})
                for (const auto size : {65536U, 1048576U, 4194304U}) checkOwnership(codec, diagnostics, size);
        std::cout << "Owned video: 18 cases, one payload allocation, retained bytes/timestamps passed\n";
    } catch (const std::exception& error) {
        watchedSize = 0;
        std::cerr << error.what() << '\n'; return 1;
    }
}
