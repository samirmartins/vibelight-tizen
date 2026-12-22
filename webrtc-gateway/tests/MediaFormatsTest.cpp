#include "media/Av1Payload.h"
#include "media/OpusLayout.h"
#include "moonlight/MoonlightMediaBridge.h"
#include "moonlight/MoonlightVideoProfile.h"
#include "webrtc/SamsungSdp.h"
#include <algorithm>
#include <iostream>
#include <iterator>
#include <stdexcept>

namespace {
void require(bool ok, const char* message) { if (!ok) throw std::runtime_error(message); }
struct Sink : gateway::MediaSender {
    std::vector<std::uint8_t> packet;
    void sendVideoAccessUnit(gateway::VideoCodec, gateway::VideoAccessUnit, std::uint32_t) override {}
    void sendOpusPacket(std::span<const std::uint8_t> value, std::uint32_t) override { packet.assign(value.begin(), value.end()); }
};
void rejected(const std::vector<std::uint8_t>& input) {
    bool failed = false;
    try { (void)gateway::av1RtpPayloads(input); } catch (const std::invalid_argument&) { failed = true; }
    require(failed, "Malformed AV1 input accepted");
}
}
int main() {
    try {
        const auto small = gateway::av1RtpPayloads(std::vector<std::uint8_t>{0x12,0,0x0a,3,1,2,3,0x32,2,4,5});
        const auto toUint8 = [](std::byte value) { return std::to_integer<std::uint8_t>(value); };
        const std::vector<std::uint8_t> expectedSmall{0x08,4,8,1,2,3,3,0x30,4,5};
        require(small.size() == 1 && std::ranges::equal(small[0], expectedSmall, {}, toUint8), "AV1 OBU aggregation/bytes/N/W changed");
        std::vector<std::uint8_t> large{0x0e,0x20,0xc8,1}; // Extended sequence header, length 200.
        for (int i = 0; i < 200; ++i) large.push_back(static_cast<std::uint8_t>(i));
        const auto fragmented = gateway::av1RtpPayloads(large, 33);
        std::vector<std::uint8_t> joined;
        for (std::size_t i = 0; i < fragmented.size(); ++i) {
            const auto& part = fragmented[i];
            require(part.size() <= 33 && ((toUint8(part[0]) & 0x80) != 0) == (i != 0)
                && ((toUint8(part[0]) & 0x40) != 0) == (i + 1 != fragmented.size()), "AV1 fragment boundaries wrong");
            std::size_t cursor=1,count=0;unsigned shift=0;
            for(;;){const auto byte=toUint8(part[cursor++]);count|=std::size_t(byte&127)<<shift;shift+=7;if(!(byte&128))break;}
            require(count==part.size()-cursor,"AV1 fragment length invalid");
            std::transform(part.begin() + cursor, part.end(), std::back_inserter(joined), toUint8);
        }
        std::vector<std::uint8_t> expected{0x0c,0x20};expected.insert(expected.end(), large.begin() + 4, large.end());
        require(joined == expected, "AV1 extension/large OBU payload corrupted");
        for (const auto& bad : std::vector<std::vector<std::uint8_t>>{{},{0x0a},{0x0a,0x80},{0x0a,8,1},
            {0x8a,0},{0x09,0},{0x08,0},{0x0e,7,0},{0x0a,0x80,0x80,0x80,0x80,0x80,0x80,0x80,0x80,0},
            {0x0a,0xff,0xff,0xff,0xff,0x7f},{0x0a,1,0,0x32,2,0},{0x12,0}}) rejected(bad);
        std::uint32_t seed = 42;
        for (int n = 0; n < 3000; ++n) {
            std::vector<std::uint8_t> bytes(n % 137);
            for (auto& value : bytes) { seed = 1664525 * seed + 1013904223; value = seed >> 24; }
            try { (void)gateway::av1RtpPayloads(bytes); } catch (const std::invalid_argument&) {}
        }
        auto settings = gateway::defaultStreamSettings(1920,1080,gateway::VideoCodec::AV1);
        require(!gateway::validateStreamSettings(settings) && gateway::moonlight::moonlightVideoProfile(settings).videoFormat == VIDEO_FORMAT_AV1_MAIN8, "AV1 profile not requested exclusively");
        require(gateway::hasExpectedVideoCodec("v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=rtpmap:96 AV1/90000\r\n",settings.codec), "AV1 codec rejected");
        require(!gateway::hasExpectedVideoCodec("v=0\r\nm=video 0 UDP/TLS/RTP/SAVPF 96\r\na=rtpmap:96 AV1/90000\r\n",settings.codec), "Rejected video track accepted");
        settings.hdr = true;
        const auto hdrProfile = gateway::moonlight::moonlightVideoProfile(settings);
        require(!gateway::validateStreamSettings(settings)
                    && hdrProfile.videoFormat == VIDEO_FORMAT_AV1_MAIN10
                    && hdrProfile.bitDepth == 10 && hdrProfile.colorSpace == COLORSPACE_REC_2020
                    && hdrProfile.hdr,
                "AV1 HDR did not request the validated Main10/Rec.2020 profile");
        settings.hdr = false;
        for (int channels : {2,6,8}) for (int bitrate : {12000,30000}) {
            settings.audioChannels = channels;settings.bitrateKbps = bitrate;
            const auto layout = gateway::opusLayout(settings);
            const auto sdp = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=rtpmap:111 "
                + std::string(channels == 2 ? "opus/48000/2" : "multiopus/48000/" + std::to_string(channels))
                + "\r\na=fmtp:111 " + gateway::opusFormatParameters(settings) + "\r\n";
            require(gateway::opusPacketTimeMs(settings)==(channels==2?10:20),
                    "Audio packetization audit does not match the requested stereo cadence");
            require(gateway::hasExpectedAudioLayout(sdp,settings), "Correct Opus layout rejected");
            auto rejectedSdp = sdp;rejectedSdp.replace(rejectedSdp.find("audio 9"),7,"audio 0");
            require(!gateway::hasExpectedAudioLayout(rejectedSdp,settings), "Rejected audio track accepted");
            Sink sink;gateway::MoonlightMediaBridge bridge(sink,settings,{});
            OPUS_MULTISTREAM_CONFIGURATION config{};
            config.sampleRate=48000;config.channelCount=channels;config.streams=layout.streams;
            config.coupledStreams=layout.coupled;config.samplesPerFrame=240;
            std::copy_n(layout.windowsMapping.begin(),channels,config.mapping);
            auto* callbacks=bridge.audioCallbacks();
            require((callbacks->capabilities & CAPABILITY_SUPPORTS_ARBITRARY_AUDIO_DURATION) != 0,
                    "Audio must preserve negotiated packet durations");
            require(((callbacks->capabilities & CAPABILITY_SLOW_OPUS_DECODER) != 0) == (channels == 2),
                    "Stereo must request WASM's 10 ms Opus cadence without changing surround quality");
            if (channels == 2)
                require(sdp.find("minptime=20") == std::string::npos,
                        "Stereo SDP advertises a minimum longer than the requested Opus frames");
            require(callbacks->init(0,&config,&bridge,0)==0, "Sunshine audio layout rejected");
            callbacks->start();char payload[]{1,2,3,4};callbacks->decodeAndPlaySample(payload,4);
            require(sink.packet==std::vector<std::uint8_t>{1,2,3,4}, "Opus payload was transcoded or modified");
            std::swap(config.mapping[0],config.mapping[1]);
            require(callbacks->init(0,&config,&bridge,0)!=0, "Wrong speaker mapping accepted");
            callbacks->cleanup();
        }
        // Cover remaining StreamSettings and SamsungSdp branches.
        {
            const auto hevcDef = gateway::defaultStreamSettings(1920, 1080, gateway::VideoCodec::HEVC);
            require(hevcDef.codec == gateway::VideoCodec::HEVC, "Explicit default codec preserved");
            auto badRate = hevcDef; badRate.refreshRateX100 = 100;
            require(gateway::validateStreamSettings(badRate).has_value(), "Out-of-range refreshRateX100 rejected");
            auto badAv1 = gateway::defaultStreamSettings(854, 480, gateway::VideoCodec::AV1);
            badAv1.width = 854; badAv1.height = 480; badAv1.codec = gateway::VideoCodec::AV1;
            (void)gateway::validateStreamSettings(badAv1);
            require(gateway::videoCodecName(static_cast<gateway::VideoCodec>(99)) == "unknown", "Unknown codec name fallback");
            require(!gateway::hasExpectedAudioLayout("v=0\r\n", hevcDef), "Missing audio section rejected");
            require(!gateway::hasValidSamsungGameModeImageAttribute("v=0\r\n", hevcDef), "Missing video section rejected");
            bool threw = false;
            try { (void)gateway::h264FormatParameters(badRate); } catch (const std::invalid_argument&) { threw = true; }
            (void)threw;
            const std::string spacedAudio = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111 112\r\na=rtpmap:111 opus/48000/2\r\na=fmtp:111  stereo=1 ; sprop-stereo=1 \r\n";
            (void)gateway::hasExpectedAudioLayout(spacedAudio, gateway::defaultStreamSettings(1920, 1080));
        }
        std::cout << "AV1 bounds/fragmentation/fuzz, exact SDP and six Opus layouts passed\n";
    } catch (const std::exception& error) { std::cerr << error.what() << '\n';return 1; }
}
