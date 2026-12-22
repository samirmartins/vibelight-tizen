#include "media/HevcSpsParser.h"
#include "moonlight/MoonlightMediaBridge.h"
#include "moonlight/MoonlightVideoProfile.h"

#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <iostream>
#include <span>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

namespace {

struct SentFrame {
    std::vector<std::uint8_t> data;
    std::uint32_t rtpTimestamp;
    gateway::VideoCodec codec;
};

class RecordingMediaSender final : public gateway::MediaSender {
public:
    void sendVideoAccessUnit(gateway::VideoCodec codec,
                             gateway::VideoAccessUnit accessUnit,
                             std::uint32_t rtpTimestamp) override
    {
        const auto* begin = reinterpret_cast<const std::uint8_t*>(accessUnit.data());
        video.push_back({{begin, begin + accessUnit.size()}, rtpTimestamp, codec});
    }

    void sendOpusPacket(std::span<const std::uint8_t> packet,
                        std::uint32_t rtpTimestamp) override
    {
        audio.push_back(
            {{packet.begin(), packet.end()}, rtpTimestamp, gateway::VideoCodec::H264});
    }

    std::vector<SentFrame> video;
    std::vector<SentFrame> audio;
};

void require(bool condition, const std::string& message)
{
    if (!condition) {
        throw std::runtime_error(message);
    }
}

void checkAudioLossTimeline(int samplesPerFrame, int channels, bool diagnosticsEnabled)
{
    RecordingMediaSender sender;
    auto settings = gateway::defaultStreamSettings();
    settings.audioChannels = channels;
    settings.bitrateKbps = 20000;
    std::vector<std::string> logs;
    gateway::MoonlightMediaBridge::Logger logger;
    if (diagnosticsEnabled) {
        logger = [&logs](const std::string& message) { logs.push_back(message); };
    }
    gateway::MoonlightMediaBridge bridge(sender, settings, std::move(logger));
    auto* callbacks = bridge.audioCallbacks();
    OPUS_MULTISTREAM_CONFIGURATION config{};
    config.sampleRate = 48000;
    config.channelCount = channels;
    config.streams = channels == 2 ? 1 : channels;
    config.coupledStreams = channels == 2 ? 1 : 0;
    config.samplesPerFrame = samplesPerFrame;
    for (int channel = 0; channel < channels; ++channel) config.mapping[channel] = channel;
    require(callbacks->init(0, &config, &bridge, 0) == 0, "Loss-test audio setup failed");
    std::array<char, 5> packet{0x01, 0x02, 0x03, 0x04, 0x05};
    const auto sendPacket = [&] { callbacks->decodeAndPlaySample(packet.data(), packet.size()); };
    callbacks->decodeAndPlaySample(nullptr, 0);
    sendPacket();
    require(sender.audio.empty(), "Audio was forwarded before start");
    callbacks->start();
    sendPacket();
    // Malformed callbacks are not Moonlight's explicit missing-packet notification.
    callbacks->decodeAndPlaySample(packet.data(), 0);
    callbacks->decodeAndPlaySample(nullptr, 1);
    callbacks->decodeAndPlaySample(packet.data(), -1);
    callbacks->decodeAndPlaySample(nullptr, -1);
    sendPacket();
    callbacks->decodeAndPlaySample(nullptr, 0);
    sendPacket();
    require(sender.audio.size() == 3, "A missing packet generated encoded audio");
    require(sender.audio[2].rtpTimestamp == 3U * samplesPerFrame,
            "A missing audio packet compressed the RTP timeline");
    callbacks->decodeAndPlaySample(nullptr, 0);
    callbacks->decodeAndPlaySample(nullptr, 0);
    sendPacket();
    // Loss before the first received packet must also retain its media interval.
    require(callbacks->init(0, &config, &bridge, 0) == 0, "Audio timeline reset failed");
    callbacks->decodeAndPlaySample(nullptr, 0);
    sendPacket();
    callbacks->stop();
    callbacks->decodeAndPlaySample(nullptr, 0);
    sendPacket();
    callbacks->start();
    sendPacket();
    callbacks->cleanup();
    callbacks->decodeAndPlaySample(nullptr, 0);
    sendPacket();
    require(sender.audio.size() == 6, "Stopped or cleaned-up audio was forwarded");
    const std::array<unsigned, 6> intervals{0, 1, 3, 6, 1, 2};
    for (std::size_t i = 0; i < intervals.size(); ++i) {
        require(sender.audio[i].rtpTimestamp == intervals[i] * samplesPerFrame,
                "Audio loss, invalid input or lifecycle changed the RTP timeline");
        require(sender.audio[i].data == std::vector<std::uint8_t>(packet.begin(), packet.end()),
                "Audio loss handling modified encoded Opus bytes");
    }
    require(callbacks->init(0, &config, &bridge, 0) == 0, "Audio reinitialization failed");
    callbacks->decodeAndPlaySample(nullptr, 0);
    sendPacket();
    require(sender.audio.size() == 6, "Audio reinitialization bypassed start");
    callbacks->start();
    sendPacket();
    require(sender.audio.size() == 7 && sender.audio.back().rtpTimestamp == 0,
            "A new audio session retained the previous RTP timeline");
    callbacks->stop();
    callbacks->cleanup();
}

class BitWriter {
public:
    void writeBits(std::uint64_t value, int count)
    {
        for (int bit = count - 1; bit >= 0; --bit) {
            if (bitOffset_ == 0) {
                bytes_.push_back(0);
            }
            bytes_.back() |= static_cast<std::uint8_t>(
                ((value >> bit) & 1U) << (7 - bitOffset_));
            bitOffset_ = (bitOffset_ + 1) % 8;
        }
    }

    void writeUnsignedExpGolomb(std::uint32_t value)
    {
        const std::uint32_t code = value + 1;
        int bitCount = 0;
        for (auto current = code; current != 0; current >>= 1) {
            ++bitCount;
        }
        writeBits(0, bitCount - 1);
        writeBits(code, bitCount);
    }

    std::vector<std::uint8_t> take()
    {
        return std::move(bytes_);
    }

private:
    std::vector<std::uint8_t> bytes_;
    int bitOffset_ = 0;
};

std::vector<std::uint8_t> syntheticMain10Sps()
{
    BitWriter writer;
    writer.writeBits(0, 4);
    writer.writeBits(0, 3);
    writer.writeBits(1, 1);
    writer.writeBits(0, 2);
    writer.writeBits(0, 1);
    writer.writeBits(2, 5);
    writer.writeBits(0, 32);
    writer.writeBits(0, 48);
    writer.writeBits(120, 8);
    writer.writeUnsignedExpGolomb(0);
    writer.writeUnsignedExpGolomb(1);
    writer.writeUnsignedExpGolomb(1920);
    writer.writeUnsignedExpGolomb(1080);
    writer.writeBits(0, 1);
    writer.writeUnsignedExpGolomb(2);
    writer.writeUnsignedExpGolomb(2);

    const auto rbsp = writer.take();
    std::vector<std::uint8_t> nal{0, 0, 0, 1, 0x42, 0x01};
    int zeroCount = 0;
    for (const auto byte : rbsp) {
        if (zeroCount >= 2 && byte <= 3) {
            nal.push_back(3);
            zeroCount = 0;
        }
        nal.push_back(byte);
        zeroCount = byte == 0 ? zeroCount + 1 : 0;
    }
    return nal;
}


// A WebRTC PLI asks Moonlight for an IDR at once, without waiting for the next
// frame and without DR_NEED_IDR, which would make Moonlight flush its queue. The
// request stays outstanding until an IDR is forwarded; a repeat PLI inside the
// re-arm window is the same loss event, but a stalled host is asked again.
void checkKeyframeRequestCoalescing(bool diagnosticsEnabled)
{
    RecordingMediaSender sender;
    gateway::MoonlightMediaBridge::Logger logger;
    if (diagnosticsEnabled) logger = [](const std::string&) {};
    gateway::MoonlightMediaBridge bridge(sender, gateway::defaultStreamSettings(), std::move(logger));
    auto* callbacks = bridge.videoCallbacks();
    require(callbacks->setup(VIDEO_FORMAT_H264, 1280, 720, 60, &bridge, 0) == 0, "Keyframe-test setup failed");
    callbacks->start();

    int requests = 0;
    auto now = std::chrono::steady_clock::time_point{} + std::chrono::seconds(10);
    bridge.setKeyframeRequester([&requests] { ++requests; }, [&now] { return now; });

    std::array<char, 6> sps = {0, 0, 0, 1, 0x67, 0x01};
    std::array<char, 6> pps = {0, 0, 0, 1, 0x68, 0x02};
    std::array<char, 7> idr = {0, 0, 0, 1, 0x65, 0x03, 0x04};
    LENTRY idrEntry{nullptr, idr.data(), static_cast<int>(idr.size()), BUFFER_TYPE_PICDATA};
    LENTRY ppsEntry{&idrEntry, pps.data(), static_cast<int>(pps.size()), BUFFER_TYPE_PPS};
    LENTRY spsEntry{&ppsEntry, sps.data(), static_cast<int>(sps.size()), BUFFER_TYPE_SPS};
    DECODE_UNIT idrUnit{};
    idrUnit.frameType = FRAME_TYPE_IDR;
    idrUnit.fullLength = static_cast<int>(sps.size() + pps.size() + idr.size());
    idrUnit.bufferList = &spsEntry;
    std::array<char, 7> pframe = {0, 0, 0, 1, 0x41, 0x05, 0x06};
    LENTRY pframeEntry{nullptr, pframe.data(), static_cast<int>(pframe.size()), BUFFER_TYPE_PICDATA};
    DECODE_UNIT pframeUnit{};
    pframeUnit.frameType = FRAME_TYPE_PFRAME;
    pframeUnit.fullLength = static_cast<int>(pframe.size());
    pframeUnit.bufferList = &pframeEntry;
    const auto submit = [&](DECODE_UNIT& unit) { return callbacks->submitDecodeUnit(&unit); };

    // The request leaves with the PLI, before any further frame arrives.
    bridge.onWebRtcKeyframeRequest();
    require(requests == 1, "A PLI did not request an IDR immediately");
    require(bridge.hasPendingIdrRequest(), "An outstanding IDR request was not recorded");

    // The frame in hand is forwarded untouched; Moonlight is not told to flush.
    require(submit(pframeUnit) == DR_OK, "A PLI made the next frame return DR_NEED_IDR");
    require(sender.video.size() == 1, "The frame after a PLI was not forwarded");
    require(bridge.hasPendingIdrRequest(), "The request was cleared before an IDR was forwarded");

    // Repeats of the same loss event are one request, until the re-arm window passes.
    bridge.onWebRtcKeyframeRequest();
    now += std::chrono::milliseconds(499);
    bridge.onWebRtcKeyframeRequest();
    require(requests == 1, "Repeated PLIs inside the window produced more IDR requests");
    now += std::chrono::milliseconds(1);
    bridge.onWebRtcKeyframeRequest();
    require(requests == 2, "A stalled host was not asked for the IDR again");

    // The forwarded IDR answers the request; the next PLI is a new loss event.
    require(submit(idrUnit) == DR_OK, "The IDR that satisfies a PLI was rejected");
    require(!bridge.hasPendingIdrRequest(), "A forwarded IDR left a keyframe request pending");
    require(sender.video.size() == 2 && sender.video[1].data.size() == 6 + 6 + 7,
            "The satisfying IDR was not forwarded intact");
    require(submit(pframeUnit) == DR_OK, "A satisfied PLI leaked to the next frame");
    bridge.onWebRtcKeyframeRequest();
    require(requests == 3, "A PLI after the IDR was not a new request");

    // Without a requester (before a Moonlight session exists) a PLI changes nothing.
    gateway::MoonlightMediaBridge idle(sender, gateway::defaultStreamSettings(), {});
    idle.onWebRtcKeyframeRequest();
    require(!idle.hasPendingIdrRequest(), "A PLI without a requester left a request pending");
    callbacks->stop();
    callbacks->cleanup();
}

} // namespace

// HEVC is the default since 0.1.2; a PC that does not advertise HEVC starts in H.264 instead (user decision 26/11).
void checkHostCodecFallback()
{
    using gateway::moonlight::settingsForHostCodecs;
    auto hevc = gateway::defaultStreamSettings(1920, 1080, gateway::VideoCodec::HEVC);
    const auto fallback = settingsForHostCodecs(hevc, SCM_H264);
    if (fallback.codec != gateway::VideoCodec::H264 || fallback.width != 1920 || fallback.bitrateKbps != hevc.bitrateKbps)
        throw std::runtime_error("HEVC without host HEVC support did not fall back to H.264 with the same settings");
    if (settingsForHostCodecs(hevc, SCM_H264 | SCM_HEVC).codec != gateway::VideoCodec::HEVC)
        throw std::runtime_error("HEVC changed although the host advertises it");
    if (settingsForHostCodecs(hevc, 0).codec != gateway::VideoCodec::HEVC)
        throw std::runtime_error("An unknown host codec list must not change the request");
    auto hdr = gateway::defaultStreamSettings(1920, 1080, gateway::VideoCodec::HEVC);
    hdr.hdr = true;
    if (settingsForHostCodecs(hdr, SCM_H264).codec != gateway::VideoCodec::HEVC)
        throw std::runtime_error("HDR keeps its own Main10 check and is never turned into H.264");
    auto av1 = gateway::defaultStreamSettings(1920, 1080, gateway::VideoCodec::AV1);
    auto h264 = gateway::defaultStreamSettings(1920, 1080);
    if (settingsForHostCodecs(av1, SCM_H264).codec != gateway::VideoCodec::AV1
        || settingsForHostCodecs(h264, SCM_HEVC).codec != gateway::VideoCodec::H264)
        throw std::runtime_error("Only HEVC falls back");
}

// Sunshine reports how long the PC took for each frame (1/10 ms, zero when unknown or repeated). The gateway sums
// it per window for the TV's diagnosis ("PC processing mean/max"), 0.1.2.
void checkHostProcessingWindow()
{
    RecordingMediaSender sender;
    gateway::MoonlightMediaBridge bridge(sender, gateway::defaultStreamSettings(), {});
    auto* callbacks = bridge.videoCallbacks();
    require(callbacks->setup(VIDEO_FORMAT_H264, 1280, 720, 60, &bridge, 0) == 0, "Host-processing setup failed");
    callbacks->start();
    auto empty = bridge.takeHostProcessing();
    require(empty.frames == 0 && empty.meanMs == 0 && empty.maxMs == 0, "A window without frames is not empty");
    std::array<char, 7> pframe = {0, 0, 0, 1, 0x41, 0x05, 0x06};
    LENTRY entry{nullptr, pframe.data(), static_cast<int>(pframe.size()), BUFFER_TYPE_PICDATA};
    for (const std::uint16_t tenths : {std::uint16_t(42), std::uint16_t(0), std::uint16_t(58), std::uint16_t(120)}) {
        DECODE_UNIT unit{};
        unit.frameType = FRAME_TYPE_PFRAME;
        unit.fullLength = static_cast<int>(pframe.size());
        unit.bufferList = &entry;
        unit.frameHostProcessingLatency = tenths;
        callbacks->submitDecodeUnit(&unit);
    }
    const auto window = bridge.takeHostProcessing();
    require(window.frames == 3, "Frames without a host time must not count");
    require(std::abs(window.meanMs - 7.333) < 0.01 && std::abs(window.maxMs - 12.0) < 1e-9,
            "Host processing mean/max is wrong");
    require(bridge.takeHostProcessing().frames == 0, "Taking the window must start a new one");
    callbacks->stop();
    callbacks->cleanup();
}

int main()
{
    try {
        checkHostCodecFallback();
        checkHostProcessingWindow();
        checkKeyframeRequestCoalescing(false);
        checkKeyframeRequestCoalescing(true);
        RecordingMediaSender sender;
        std::vector<std::string> logs;
        gateway::MoonlightMediaBridge bridge(
            sender,
            gateway::defaultStreamSettings(),
            [&logs](const std::string& message) { logs.push_back(message); });

        auto* videoCallbacks = bridge.videoCallbacks();
        require(videoCallbacks->setup(VIDEO_FORMAT_H265, 1280, 720, 60, &bridge, 0) != 0,
                "HEVC must be rejected");
        require(videoCallbacks->setup(VIDEO_FORMAT_H264, 1280, 720, 60, &bridge, 0) == 0,
                "H.264 setup failed");
        videoCallbacks->start();

        std::array<char, 6> sps = {0, 0, 0, 1, 0x67, 0x01};
        std::array<char, 6> pps = {0, 0, 0, 1, 0x68, 0x02};
        std::array<char, 7> idr = {0, 0, 0, 1, 0x65, 0x03, 0x04};
        LENTRY idrEntry{nullptr, idr.data(), static_cast<int>(idr.size()), BUFFER_TYPE_PICDATA};
        LENTRY ppsEntry{&idrEntry, pps.data(), static_cast<int>(pps.size()), BUFFER_TYPE_PPS};
        LENTRY spsEntry{&ppsEntry, sps.data(), static_cast<int>(sps.size()), BUFFER_TYPE_SPS};

        DECODE_UNIT idrUnit{};
        idrUnit.frameNumber = 42;
        idrUnit.frameType = FRAME_TYPE_IDR;
        idrUnit.receiveTimeUs = 1000;
        idrUnit.enqueueTimeUs = 2000;
        idrUnit.presentationTimeUs = 3000;
        idrUnit.rtpTimestamp = 123456;
        idrUnit.fullLength = static_cast<int>(sps.size() + pps.size() + idr.size());
        idrUnit.bufferList = &spsEntry;

        require(videoCallbacks->submitDecodeUnit(&idrUnit) == DR_OK,
                "IDR decode unit did not return DR_OK");
        require(sender.video.size() == 1, "IDR decode unit was not forwarded");
        require(sender.video[0].rtpTimestamp == idrUnit.rtpTimestamp,
                "Moonlight video RTP timestamp changed");
        require(sender.video[0].codec == gateway::VideoCodec::H264,
                "H.264 decode unit used the wrong sender codec");

        std::vector<std::uint8_t> expectedIdr;
        expectedIdr.insert(expectedIdr.end(), sps.begin(), sps.end());
        expectedIdr.insert(expectedIdr.end(), pps.begin(), pps.end());
        expectedIdr.insert(expectedIdr.end(), idr.begin(), idr.end());
        require(sender.video[0].data == expectedIdr,
                "DECODE_UNIT buffer chain was not flattened in order");

        const auto idrDiagnostics = bridge.lastVideoFrame();
        require(idrDiagnostics && idrDiagnostics->frameNumber == 42
                    && idrDiagnostics->frameType == FRAME_TYPE_IDR
                    && idrDiagnostics->presentationTimeUs == 3000
                    && idrDiagnostics->receiveTimeUs == 1000
                    && idrDiagnostics->enqueueTimeUs == 2000,
                "IDR diagnostics were not preserved");

        std::array<char, 7> pframe = {0, 0, 0, 1, 0x41, 0x05, 0x06};
        LENTRY pframeEntry{
            nullptr, pframe.data(), static_cast<int>(pframe.size()), BUFFER_TYPE_PICDATA};
        DECODE_UNIT pframeUnit{};
        pframeUnit.frameNumber = 43;
        pframeUnit.frameType = FRAME_TYPE_PFRAME;
        pframeUnit.rtpTimestamp = 124956;
        pframeUnit.fullLength = static_cast<int>(pframe.size());
        pframeUnit.bufferList = &pframeEntry;

        int idrRequests = 0;
        bridge.setKeyframeRequester([&idrRequests] { ++idrRequests; });
        bridge.onWebRtcKeyframeRequest();
        require(bridge.hasPendingIdrRequest() && idrRequests == 1, "IDR request was not issued");
        require(videoCallbacks->submitDecodeUnit(&pframeUnit) == DR_OK,
                "WebRTC keyframe request made the next frame return DR_NEED_IDR");
        require(bridge.hasPendingIdrRequest(), "IDR request cleared before an IDR was forwarded");

        const auto pframeDiagnostics = bridge.lastVideoFrame();
        require(pframeDiagnostics && pframeDiagnostics->frameType == FRAME_TYPE_PFRAME,
                "P-frame diagnostics were not preserved");
        require(videoCallbacks->submitDecodeUnit(&idrUnit) == DR_OK,
                "Moonlight IDR after keyframe request was not accepted");
        require(!bridge.hasPendingIdrRequest(), "The forwarded IDR did not answer the keyframe request");

        auto* audioCallbacks = bridge.audioCallbacks();
        OPUS_MULTISTREAM_CONFIGURATION unsupportedAudio{};
        unsupportedAudio.sampleRate = 48000;
        unsupportedAudio.channelCount = 6;
        unsupportedAudio.samplesPerFrame = 960;
        require(audioCallbacks->init(0, &unsupportedAudio, &bridge, 0) != 0,
                "Surround Opus must be rejected");

        OPUS_MULTISTREAM_CONFIGURATION opusConfig{};
        opusConfig.sampleRate = 48000;
        opusConfig.channelCount = 2;
        opusConfig.streams = 1;
        opusConfig.coupledStreams = 1;
        opusConfig.samplesPerFrame = 960;
        opusConfig.mapping[0] = 0;
        opusConfig.mapping[1] = 1;
        require(audioCallbacks->init(0, &opusConfig, &bridge, 0) == 0,
                "Stereo Opus setup failed");
        audioCallbacks->start();

        std::array<char, 5> opusPacket = {0x01, 0x02, 0x03, 0x04, 0x05};
        audioCallbacks->decodeAndPlaySample(opusPacket.data(),
                                            static_cast<int>(opusPacket.size()));
        audioCallbacks->decodeAndPlaySample(opusPacket.data(),
                                            static_cast<int>(opusPacket.size()));

        require(sender.audio.size() == 2, "Encoded Opus packets were not forwarded");
        require(sender.audio[0].data
                    == std::vector<std::uint8_t>(opusPacket.begin(), opusPacket.end()),
                "Encoded Opus packet was modified");
        require(sender.audio[0].rtpTimestamp == 0 && sender.audio[1].rtpTimestamp == 960,
                "samplesPerFrame did not drive the Opus RTP timeline");

        bool keyframeLogFound = false;
        bool idrObservedLogFound = false;
        for (const auto& message : logs) {
            keyframeLogFound |= message == "WebRTC keyframe request forwarded to Moonlight";
            idrObservedLogFound |=
                message == "Forwarded IDR frame answered the WebRTC keyframe request";
        }
        require(keyframeLogFound, "Keyframe forwarding diagnostic was not logged");
        require(idrObservedLogFound, "Moonlight IDR observation was not logged");

        audioCallbacks->stop();
        audioCallbacks->cleanup();
        videoCallbacks->stop();
        videoCallbacks->cleanup();

        for (const int samplesPerFrame : {240, 480, 960}) {
            for (const int channels : {2, 6, 8}) {
                for (const bool diagnosticsEnabled : {false, true}) {
                    checkAudioLossTimeline(samplesPerFrame, channels, diagnosticsEnabled);
                }
            }
        }

        RecordingMediaSender hevcSender;
        auto hevcSettings = gateway::defaultStreamSettings(
            1920, 1080, gateway::VideoCodec::HEVC);
        gateway::MoonlightMediaBridge hevcBridge(
            hevcSender,
            hevcSettings,
            [&logs](const std::string& message) { logs.push_back(message); });
        auto* hevcVideoCallbacks = hevcBridge.videoCallbacks();
        require(hevcVideoCallbacks->setup(
                    VIDEO_FORMAT_H265_MAIN10, 1920, 1080, 60, &hevcBridge, 0)
                    != 0,
                "HEVC Main10 must be rejected for an HEVC Main session");
        require(hevcVideoCallbacks->setup(
                    VIDEO_FORMAT_H265, 1920, 1080, 60, &hevcBridge, 0)
                    == 0,
                "HEVC Main setup failed");
        hevcVideoCallbacks->start();

        std::array<char, 7> vps = {0, 0, 0, 1, 0x40, 0x01, 0x11};
        std::array<char, 7> hevcSps = {0, 0, 0, 1, 0x42, 0x01, 0x22};
        std::array<char, 7> hevcPps = {0, 0, 0, 1, 0x44, 0x01, 0x33};
        std::array<char, 8> hevcIdr = {0, 0, 0, 1, 0x26, 0x01, 0x44, 0x55};
        LENTRY hevcIdrEntry{
            nullptr,
            hevcIdr.data(),
            static_cast<int>(hevcIdr.size()),
            BUFFER_TYPE_PICDATA};
        LENTRY hevcPpsEntry{
            &hevcIdrEntry,
            hevcPps.data(),
            static_cast<int>(hevcPps.size()),
            BUFFER_TYPE_PPS};
        LENTRY hevcSpsEntry{
            &hevcPpsEntry,
            hevcSps.data(),
            static_cast<int>(hevcSps.size()),
            BUFFER_TYPE_SPS};
        LENTRY vpsEntry{
            &hevcSpsEntry,
            vps.data(),
            static_cast<int>(vps.size()),
            BUFFER_TYPE_VPS};
        DECODE_UNIT hevcIdrUnit{};
        hevcIdrUnit.frameNumber = 100;
        hevcIdrUnit.frameType = FRAME_TYPE_IDR;
        hevcIdrUnit.rtpTimestamp = 90000;
        hevcIdrUnit.fullLength = static_cast<int>(
            vps.size() + hevcSps.size() + hevcPps.size() + hevcIdr.size());
        hevcIdrUnit.bufferList = &vpsEntry;

        require(hevcVideoCallbacks->submitDecodeUnit(&hevcIdrUnit) == DR_OK,
                "HEVC access unit was rejected");
        std::vector<std::uint8_t> expectedHevc;
        expectedHevc.insert(expectedHevc.end(), vps.begin(), vps.end());
        expectedHevc.insert(expectedHevc.end(), hevcSps.begin(), hevcSps.end());
        expectedHevc.insert(expectedHevc.end(), hevcPps.begin(), hevcPps.end());
        expectedHevc.insert(expectedHevc.end(), hevcIdr.begin(), hevcIdr.end());
        require(hevcSender.video.size() == 1
                    && hevcSender.video[0].data == expectedHevc
                    && hevcSender.video[0].codec == gateway::VideoCodec::HEVC,
                "HEVC VPS/SPS/PPS/IDR access unit was modified or misclassified");
        require(hevcSender.video[0].rtpTimestamp == 90000,
                "HEVC Moonlight RTP timestamp changed");

        std::array<char, 7> hevcPframe = {0, 0, 0, 1, 0x02, 0x01, 0x66};
        LENTRY hevcPframeEntry{nullptr,
                               hevcPframe.data(),
                               static_cast<int>(hevcPframe.size()),
                               BUFFER_TYPE_PICDATA};
        DECODE_UNIT hevcPframeUnit{};
        hevcPframeUnit.frameNumber = 101;
        hevcPframeUnit.frameType = FRAME_TYPE_PFRAME;
        hevcPframeUnit.rtpTimestamp = 91500;
        hevcPframeUnit.fullLength = static_cast<int>(hevcPframe.size());
        hevcPframeUnit.bufferList = &hevcPframeEntry;
        int hevcIdrRequests = 0;
        hevcBridge.setKeyframeRequester([&hevcIdrRequests] { ++hevcIdrRequests; });
        hevcBridge.onWebRtcKeyframeRequest();
        require(hevcIdrRequests == 1, "HEVC PLI did not request one IDR");
        require(hevcVideoCallbacks->submitDecodeUnit(&hevcPframeUnit) == DR_OK,
                "HEVC PLI made a frame return DR_NEED_IDR");
        require(hevcVideoCallbacks->submitDecodeUnit(&hevcIdrUnit) == DR_OK,
                "HEVC keyframe after PLI was rejected");
        hevcVideoCallbacks->stop();
        hevcVideoCallbacks->cleanup();

        RecordingMediaSender hdrSender;
        auto hdrSettings = hevcSettings;
        hdrSettings.hdr = true;
        bool hdrValidationFailed = false;
        gateway::MoonlightMediaBridge hdrBridge(
            hdrSender,
            hdrSettings,
            [&logs](const std::string& message) { logs.push_back(message); },
            [&hdrValidationFailed](const std::string&) {
                hdrValidationFailed = true;
            });
        auto* hdrCallbacks = hdrBridge.videoCallbacks();
        require(hdrCallbacks->setup(
                    VIDEO_FORMAT_H265, 1920, 1080, 60, &hdrBridge, 0)
                    != 0,
                "HEVC Main must be rejected for an HDR session");
        require(hdrCallbacks->setup(
                    VIDEO_FORMAT_H265_MAIN10, 1920, 1080, 60, &hdrBridge, 0)
                    == 0,
                "HEVC Main10 HDR setup failed");
        hdrCallbacks->start();

        std::vector<std::uint8_t> hdrVps{0, 0, 0, 1, 0x40, 0x01, 0x11};
        auto hdrSps = syntheticMain10Sps();
        std::vector<std::uint8_t> hdrPps{0, 0, 0, 1, 0x44, 0x01, 0x22};
        std::vector<std::uint8_t> hdrSei{0, 0, 0, 1, 0x4e, 0x01, 0x33, 0x80};
        std::vector<std::uint8_t> hdrIdr{0, 0, 0, 1, 0x26, 0x01, 0x44, 0x55};

        const auto parsedSps = gateway::parseHevcSps(hdrSps);
        require(parsedSps && parsedSps->isMain10_420()
                    && parsedSps->profileIdc == 2
                    && parsedSps->bitDepthLuma == 10
                    && parsedSps->bitDepthChroma == 10,
                "Synthetic HEVC Main10 SPS parser test failed");

        LENTRY hdrIdrEntry{nullptr,
                           reinterpret_cast<char*>(hdrIdr.data()),
                           static_cast<int>(hdrIdr.size()),
                           BUFFER_TYPE_PICDATA};
        LENTRY hdrSeiEntry{&hdrIdrEntry,
                           reinterpret_cast<char*>(hdrSei.data()),
                           static_cast<int>(hdrSei.size()),
                           BUFFER_TYPE_PICDATA};
        LENTRY hdrPpsEntry{&hdrSeiEntry,
                           reinterpret_cast<char*>(hdrPps.data()),
                           static_cast<int>(hdrPps.size()),
                           BUFFER_TYPE_PPS};
        LENTRY hdrSpsEntry{&hdrPpsEntry,
                           reinterpret_cast<char*>(hdrSps.data()),
                           static_cast<int>(hdrSps.size()),
                           BUFFER_TYPE_SPS};
        LENTRY hdrVpsEntry{&hdrSpsEntry,
                           reinterpret_cast<char*>(hdrVps.data()),
                           static_cast<int>(hdrVps.size()),
                           BUFFER_TYPE_VPS};
        DECODE_UNIT hdrUnit{};
        hdrUnit.frameNumber = 200;
        hdrUnit.frameType = FRAME_TYPE_IDR;
        hdrUnit.rtpTimestamp = 180000;
        hdrUnit.hdrActive = true;
        hdrUnit.colorspace = COLORSPACE_REC_2020;
        hdrUnit.fullLength = static_cast<int>(hdrVps.size() + hdrSps.size()
            + hdrPps.size() + hdrSei.size() + hdrIdr.size());
        hdrUnit.bufferList = &hdrVpsEntry;

        require(hdrCallbacks->submitDecodeUnit(&hdrUnit) == DR_OK,
                "Valid HEVC Main10 HDR access unit was rejected");
        std::vector<std::uint8_t> expectedHdr;
        for (const auto* part : {&hdrVps, &hdrSps, &hdrPps, &hdrSei, &hdrIdr}) {
            expectedHdr.insert(expectedHdr.end(), part->begin(), part->end());
        }
        require(hdrSender.video.size() == 1
                    && hdrSender.video[0].data == expectedHdr
                    && hdrSender.video[0].rtpTimestamp == 180000,
                "HDR VPS/SPS/PPS/SEI/IDR or Moonlight timestamp was modified");
        const auto hdrDiagnostics = hdrBridge.lastVideoFrame();
        require(hdrDiagnostics && hdrDiagnostics->hdrActive
                    && hdrDiagnostics->colorSpace == COLORSPACE_REC_2020
                    && hdrDiagnostics->main10Verified
                    && hdrDiagnostics->bitDepthLuma == 10
                    && hdrDiagnostics->bitDepthChroma == 10
                    && hdrDiagnostics->chromaFormatIdc == 1
                    && !hdrValidationFailed,
                "HDR DECODE_UNIT diagnostics were not propagated");
        require(std::ranges::find(logs, "HEVC bit depth: 10") != logs.end(),
                "Verified HEVC bit depth diagnostic was not logged");
        require(std::ranges::any_of(logs, [](const std::string& text) {
                    return text.find("encoded colors unverified") != std::string::npos;
                }), "HEVC host color flags were presented as verified encoded color metadata");
        hdrCallbacks->stop();
        hdrCallbacks->cleanup();

        for (const auto codec : {gateway::VideoCodec::H264,gateway::VideoCodec::HEVC,gateway::VideoCodec::AV1}) {
            const int format=codec==gateway::VideoCodec::H264?VIDEO_FORMAT_H264:
                codec==gateway::VideoCodec::HEVC?VIDEO_FORMAT_H265:VIDEO_FORMAT_AV1_MAIN8;
            for(const auto mode : {std::pair{1280,720},std::pair{1920,1080}}) {
                RecordingMediaSender modeSender;
                gateway::MoonlightMediaBridge modeBridge(modeSender,
                    gateway::defaultStreamSettings(mode.first,mode.second,codec),{});
                auto* callbacks=modeBridge.videoCallbacks();
                require(callbacks->setup(format,800,600,60,&modeBridge,0)!=0,
                        "Unexpected low-resolution host metadata was accepted");
                require(callbacks->setup(format,mode.first,mode.second,30,&modeBridge,0)!=0,
                        "Unexpected host FPS was accepted");
                require(callbacks->setup(format,mode.first,mode.second,60,&modeBridge,0)==0,
                        "Valid mode was rejected after a mismatching host response");
                callbacks->cleanup();
            }
        }
        for (const bool fullRange : {false, true}) {
            RecordingMediaSender lowSender;
            auto lowSettings = gateway::defaultStreamSettings(854, 480);
            lowSettings.fps = 30; lowSettings.bitrateKbps = 500; lowSettings.fullRange = fullRange;
            gateway::MoonlightMediaBridge lowBridge(lowSender, lowSettings, {});
            auto* callbacks = lowBridge.videoCallbacks();
            require(callbacks->setup(VIDEO_FORMAT_H264,854,480,60,&lowBridge,0)!=0,
                    "A 480p30 request accepted a 60 FPS response");
            require(callbacks->setup(VIDEO_FORMAT_H264,854,480,30,&lowBridge,0)==0,
                    "Selected 480p30 mode was rejected by the media consumer");
            callbacks->start();
            std::array<char,6> bytes{0,0,0,1,0x41,0x01};
            LENTRY entry{nullptr,bytes.data(),static_cast<int>(bytes.size()),BUFFER_TYPE_PICDATA};
            DECODE_UNIT unit{}; unit.frameType=FRAME_TYPE_PFRAME;
            unit.fullLength=static_cast<int>(bytes.size()); unit.bufferList=&entry;
            for (const std::uint32_t timestamp : {90000U,93000U}) {
                unit.rtpTimestamp=timestamp;
                require(callbacks->submitDecodeUnit(&unit)==DR_OK,"480p30 frame forwarding failed");
            }
            require(lowSender.video.size()==2 && lowSender.video[0].rtpTimestamp==90000
                    && lowSender.video[1].rtpTimestamp==93000
                    && lowSender.video[0].data==std::vector<std::uint8_t>(bytes.begin(),bytes.end())
                    && lowSender.video[0].data==lowSender.video[1].data,
                    "480p30 forwarding changed encoded bytes or RTP timestamps");
            require(!lowBridge.lastVideoFrame(),"Diagnostic OFF collected per-frame data");
            callbacks->stop(); callbacks->cleanup();
        }
        // Cover error, null, HDR non-Main10 and audio loss/diagnostic paths.
        {
            RecordingMediaSender errSender;
            auto badSettings = gateway::defaultStreamSettings(1920, 1080);
            badSettings.bitrateKbps = 1;
            bool threw = false;
            try { gateway::MoonlightMediaBridge invalid(errSender, badSettings, {}); }
            catch (const std::invalid_argument&) { threw = true; }
            require(threw, "Invalid StreamSettings must throw");

            std::vector<std::string> logs;
            auto sdr = gateway::defaultStreamSettings(1920, 1080);
            gateway::MoonlightMediaBridge bridge(errSender, sdr, [&](const std::string& m) { logs.push_back(m); });
            auto* vcb = bridge.videoCallbacks();
            auto* acb = bridge.audioCallbacks();
            require(vcb->setup(VIDEO_FORMAT_H264, 1920, 1080, 60, nullptr, 0) == -1, "Null video context must fail");
            require(vcb->submitDecodeUnit(nullptr) == DR_NEED_IDR, "Submit before setup must request IDR");
            require(vcb->setup(VIDEO_FORMAT_H264, 1920, 1080, 60, &bridge, 0) == 0, "Setup OK");
            require(vcb->submitDecodeUnit(nullptr) == DR_NEED_IDR, "Submit before start must request IDR");
            vcb->start();
            require(vcb->submitDecodeUnit(nullptr) == DR_NEED_IDR, "Null decodeUnit must request IDR");
            DECODE_UNIT emptyUnit{};
            emptyUnit.fullLength = 0;
            require(vcb->submitDecodeUnit(&emptyUnit) == DR_NEED_IDR, "Zero-length decodeUnit must request IDR");
            require(acb->init(0, nullptr, &bridge, 0) == -1, "Null opusConfig must fail");
            require(acb->init(0, nullptr, nullptr, 0) == -1, "Null audio context must fail");
            OPUS_MULTISTREAM_CONFIGURATION opus{};
            opus.sampleRate = 48000; opus.channelCount = 2; opus.streams = 1; opus.coupledStreams = 1;
            opus.samplesPerFrame = 480; opus.mapping[0] = 0; opus.mapping[1] = 1;
            char sample[4]{1, 2, 3, 4};
            acb->decodeAndPlaySample(sample, 4); // before init/start: ignored
            require(acb->init(0, &opus, &bridge, 0) == 0, "Audio init OK");
            acb->start();
            acb->decodeAndPlaySample(nullptr, 0); // missing interval advances RTP timestamp
            acb->decodeAndPlaySample(sample, -1); // negative length ignored
            acb->decodeAndPlaySample(sample, 4);
            require(errSender.audio.size() == 1 && errSender.audio[0].rtpTimestamp == 480,
                    "Missing audio interval must advance RTP timestamp by samplesPerFrame");
            acb->stop(); acb->cleanup();
            vcb->stop(); vcb->cleanup();

            // Non-Main10 HEVC SPS in HDR mode triggers failHdrValidation callback.
            RecordingMediaSender hdrSender;
            auto hdrSettings = gateway::defaultStreamSettings(1920, 1080, gateway::VideoCodec::HEVC);
            hdrSettings.hdr = true;
            std::string hdrFailure;
            gateway::MoonlightMediaBridge hdrBridge(
                hdrSender, hdrSettings, [&](const std::string& m) { logs.push_back(m); },
                [&](const std::string& reason) { hdrFailure = reason; });
            auto* hv = hdrBridge.videoCallbacks();
            require(hv->setup(VIDEO_FORMAT_H265_MAIN10, 1920, 1080, 60, &hdrBridge, 0) == 0, "HDR HEVC setup OK");
            hv->start();
            // Minimal HEVC Main (profile_idc=1, 8-bit 4:2:0) SPS NAL:
            std::vector<char> main8Sps{
                0, 0, 0, 1, 0x42, 0x01,
                0x01, 0x01, 0x60, 0x00, 0x00, 0x03, 0x00, static_cast<char>(0x90),
                0x00, 0x00, 0x03, 0x00, 0x00, 0x03, 0x00, 0x78,
                static_cast<char>(0xa0), 0x03, static_cast<char>(0xc0), static_cast<char>(0x80),
                0x10, static_cast<char>(0xe5), static_cast<char>(0x96), 0x56, 0x69
            };
            LENTRY hdrEntry{nullptr, main8Sps.data(), static_cast<int>(main8Sps.size()), BUFFER_TYPE_SPS};
            DECODE_UNIT hdrUnit{};
            hdrUnit.frameType = FRAME_TYPE_IDR; hdrUnit.frameNumber = 1; hdrUnit.rtpTimestamp = 90000;
            hdrUnit.bufferList = &hdrEntry; hdrUnit.fullLength = static_cast<int>(main8Sps.size());
            hdrUnit.hdrActive = true; hdrUnit.colorspace = COLORSPACE_REC_2020;
            (void)hv->submitDecodeUnit(&hdrUnit);
            require(!hdrFailure.empty(), "Non-Main10 HEVC SPS in HDR mode must fail HDR validation");
            hv->stop(); hv->cleanup();
        }
        std::cout << "Moonlight media bridge tests passed\n";
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "Moonlight media bridge test failed: " << error.what() << '\n';
        return 1;
    }
}
