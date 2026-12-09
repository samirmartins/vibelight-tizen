#include "webrtc/WebRtcMediaSender.h"
#include "media/OpusLayout.h"
#include "webrtc/SamsungSdp.h"

#include <algorithm>
#include <cstdlib>
#include <iostream>
#include <new>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>

#include <rtc/rtc.hpp>

namespace {
thread_local bool countFragments = false;
thread_local std::size_t fragmentAllocations = 0;
}
void* operator new(std::size_t size)
{
    if (countFragments && size == gateway::WebRtcVideoMaxFragmentBytes) ++fragmentAllocations;
    if (auto* result = std::malloc(size == 0 ? 1 : size)) return result;
    throw std::bad_alloc();
}
void operator delete(void* data) noexcept { std::free(data); }
void operator delete(void* data, std::size_t) noexcept { std::free(data); }

namespace {

void require(bool condition, const std::string& message)
{
    if (!condition) {
        throw std::runtime_error(message);
    }
}

} // namespace

int main()
{
    try {
        auto h264Configuration = std::make_shared<rtc::RtpPacketizationConfig>(
            42, "test", 96, 90000);
        auto h264Packetizer = gateway::makeVideoRtpPacketizer(
            gateway::VideoCodec::H264, h264Configuration);
        require(std::dynamic_pointer_cast<rtc::H264RtpPacketizer>(h264Packetizer)
                    != nullptr,
                "H.264 did not select rtc::H264RtpPacketizer");
        require(std::dynamic_pointer_cast<rtc::H265RtpPacketizer>(h264Packetizer)
                    == nullptr,
                "H.264 selected the H.265 packetizer");

        auto hevcConfiguration = std::make_shared<rtc::RtpPacketizationConfig>(
            43, "test", 96, 90000);
        auto hevcPacketizer = gateway::makeVideoRtpPacketizer(
            gateway::VideoCodec::HEVC, hevcConfiguration);
        require(std::dynamic_pointer_cast<rtc::H265RtpPacketizer>(hevcPacketizer)
                    != nullptr,
                "HEVC did not select rtc::H265RtpPacketizer");
        require(std::dynamic_pointer_cast<rtc::H264RtpPacketizer>(hevcPacketizer)
                    == nullptr,
                "HEVC selected the H.264 packetizer");
        require(h264Configuration->clockRate == 90000
                    && hevcConfiguration->clockRate == 90000,
                "Video RTP clock is not 90000 Hz");
        require(hevcConfiguration->colorSpaceId == 0,
                "RTP color-space extension was enabled before negotiation");
        gateway::configureHdrRtpColorSpace(hevcConfiguration, 9);
        require(hevcConfiguration->colorSpaceId == 9
                    && hevcConfiguration->colorRange == 1
                    && hevcConfiguration->colorPrimaries == 9
                    && hevcConfiguration->colorTransfer == 16
                    && hevcConfiguration->colorMatrix == 9
                    && hevcConfiguration->colorChromaSitingHorz == 0
                    && hevcConfiguration->colorChromaSitingVert == 0,
                "Negotiated BT.2020/PQ limited-range RTP values are incorrect");
        gateway::disableRtpColorSpace(hevcConfiguration);
        require(hevcConfiguration->colorSpaceId == 0,
                "RTP color-space extension was not disabled");

        // Playout-delay: nothing is sent until the answer accepts the offered
        // extension; then every video packet carries min=max=0 under the answered id.
        const auto playoutDelayPacket = [](const std::shared_ptr<rtc::RtpPacketizationConfig>& configuration) {
            auto packetizer = gateway::makeVideoRtpPacketizer(gateway::VideoCodec::H264, configuration);
            const std::vector<std::uint8_t> frame{0, 0, 0, 1, 0x65, 0x11, 0x22};
            const auto* first = reinterpret_cast<const std::byte*>(frame.data());
            rtc::message_vector packets{rtc::make_message(
                first, first + frame.size(), std::make_shared<rtc::FrameInfo>(std::uint32_t{3000}))};
            packetizer->outgoing(packets, [](rtc::message_ptr) {});
            require(packets.size() == 1, "Expected one RTP packet for the playout-delay frame");
            return std::vector<std::uint8_t>(
                reinterpret_cast<const std::uint8_t*>(packets[0]->data()),
                reinterpret_cast<const std::uint8_t*>(packets[0]->data()) + packets[0]->size());
        };
        const std::string answerHead = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:audio\r\n"
                                       "m=video 9 UDP/TLS/RTP/SAVPF 96\r\na=mid:video\r\n";
        auto playoutConfiguration = std::make_shared<rtc::RtpPacketizationConfig>(45, "test", 96, 90000);
        require(playoutConfiguration->playoutDelayId == 0, "Playout delay was enabled before negotiation");
        require(!gateway::configureVideoPlayoutDelay(playoutConfiguration, answerHead)
                    && playoutConfiguration->playoutDelayId == 0
                    && (playoutDelayPacket(playoutConfiguration)[0] & 0x10) == 0,
                "An answer without playout-delay changed the video RTP");
        require(gateway::configureVideoPlayoutDelay(
                    playoutConfiguration,
                    answerHead + "a=extmap:10 http://www.webrtc.org/experiments/rtp-hdrext/playout-delay\r\n"
                                 "m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n"),
                "A negotiated playout-delay extension was not applied");
        // min 0 and max above 0 select the browser's low-latency renderer (cloud gaming): each frame is shown as soon as
        // it is ready, and only a composition queue longer than max (50 ms, about 3 frames at 60 fps) is trimmed.
        require(playoutConfiguration->playoutDelayId == 10 && playoutConfiguration->playoutDelayMin == 0
                    && playoutConfiguration->playoutDelayMax == 5,
                "Playout delay is not min 0, max 50 ms (five 10 ms units) under the answered id");
        static_assert(gateway::WebRtcPlayoutDelayMinMs == 0 && gateway::WebRtcPlayoutDelayMaxMs == 50);
        const auto withExtension = playoutDelayPacket(playoutConfiguration);
        // RTP header (12 bytes) + one-byte extension profile 0xBEDE, one 4-byte word.
        require(withExtension.size() > 12 + 4 + 4 && (withExtension[0] & 0x10) != 0
                    && withExtension[12] == 0xBE && withExtension[13] == 0xDE
                    && withExtension[14] == 0 && withExtension[15] == 1
                    && withExtension[16] == ((10 << 4) | 2) && withExtension[17] == 0x00
                    && withExtension[18] == 0x00 && withExtension[19] == 0x05,
                "RTP packet does not carry playout-delay min 0, max 50 ms (0x000005)");
        auto outOfRange = std::make_shared<rtc::RtpPacketizationConfig>(46, "test", 96, 90000);
        require(!gateway::configureVideoPlayoutDelay(
                    outOfRange, answerHead + "a=extmap:15 http://www.webrtc.org/experiments/rtp-hdrext/playout-delay\r\n")
                    && outOfRange->playoutDelayId == 0,
                "An id outside the one-byte header range was applied");

        // Wired LAN: video RTP payloads use the full Ethernet MTU, not the IPv6 minimum.
        // A 14000-byte NAL unit takes eleven fragments at 1400 and twelve at libdatachannel's 1220.
        static_assert(gateway::WebRtcVideoMaxFragmentBytes == 1400);
        for (const auto codec : {gateway::VideoCodec::H264, gateway::VideoCodec::HEVC}) {
            auto configuration = std::make_shared<rtc::RtpPacketizationConfig>(47, "test", 96, 90000);
            auto packetizer = gateway::makeVideoRtpPacketizer(codec, configuration);
            rtc::binary nal(14000, std::byte{0x5a});
            const std::byte start[]{std::byte{0}, std::byte{0}, std::byte{0}, std::byte{1}};
            std::copy(std::begin(start), std::end(start), nal.begin());
            nal[4] = codec == gateway::VideoCodec::H264 ? std::byte{0x65} : std::byte{0x02};
            nal[5] = std::byte{0x01};
            rtc::message_vector nalPackets{rtc::make_message(
                std::move(nal), std::make_shared<rtc::FrameInfo>(std::uint32_t{9000}))};
            packetizer->outgoing(nalPackets, [](rtc::message_ptr) {});
            require(nalPackets.size() == 11, "A 14000-byte NAL unit did not use eleven 1400-byte fragments, got "
                        + std::to_string(nalPackets.size()));
            for (const auto& packet : nalPackets)
                require(packet->size() <= 12 + gateway::WebRtcVideoMaxFragmentBytes,
                        "A video RTP packet exceeded the fragment limit");
        }

        rtc::Description::Video h264Description(
            "video", rtc::Description::Direction::SendOnly);
        h264Description.addH264Codec(96);
        const std::string h264Sdp = h264Description.generateSdp();
        require(h264Sdp.find("a=rtpmap:96 H264/90000") != std::string::npos,
                "libdatachannel H.264 SDP description is incorrect");
        auto av1Configuration=std::make_shared<rtc::RtpPacketizationConfig>(44,"test",96,90000);
        auto av1=gateway::makeVideoRtpPacketizer(gateway::VideoCodec::AV1,av1Configuration);
        const std::vector<std::uint8_t> unit{0x0a,3,1,2,3,0x32,2,4,5};
        const auto* begin=reinterpret_cast<const std::byte*>(unit.data());
        rtc::message_vector packets{rtc::make_message(begin,begin+unit.size(),std::make_shared<rtc::FrameInfo>(std::uint32_t{9000}))};
        av1->outgoing(packets,[](rtc::message_ptr){});
        require(packets.size()==1,"AV1 sequence header not aggregated with frame");
        for(std::size_t i=0;i<packets.size();++i){
            const auto* bytes=reinterpret_cast<const std::uint8_t*>(packets[i]->data());
            require((bytes[1]&127)==96 && bool(bytes[1]&128)==(i+1==packets.size()),"AV1 RTP marker/PT wrong");
            require(bytes[4]==0&&bytes[5]==0&&bytes[6]==0x23&&bytes[7]==0x28,"AV1 RTP timestamp changed");
        }
        require(std::uint8_t((*packets[0])[12])==0x08,"AV1 aggregation header wrong");
        // 4191 OBU bytes produce three full payloads, including RTP AV1 framing.
        rtc::binary large(4193, std::byte{0x37});
        large[0] = std::byte{0x32};
        large[1] = std::byte{0xde};
        large[2] = std::byte{0x20};
        rtc::message_vector fragments{
            rtc::make_message(std::move(large), std::make_shared<rtc::FrameInfo>(std::uint32_t{9060}))};
        countFragments = true;
        av1->outgoing(fragments, [](rtc::message_ptr){});
        countFragments = false;
        require(fragments.size() == 3, "Expected three full AV1 RTP payloads");
        require(fragmentAllocations == fragments.size(),
                "Expected one full-size allocation per fragment, got " + std::to_string(fragmentAllocations));
        for (std::size_t i = 0; i < fragments.size(); ++i) {
            const auto& packet = *fragments[i];
            require(packet.size() == 12 + gateway::WebRtcVideoMaxFragmentBytes, "RTP payload size changed");
            require((std::to_integer<unsigned>(packet[1]) & 128) == (i == 2 ? 128 : 0),
                    "Only final fragment must be marked");
            constexpr std::byte headers[]{std::byte{0x40}, std::byte{0xc0}, std::byte{0x80}};
            require(packet[12] == headers[i] && packet[13] == std::byte{0xf5}
                        && packet[14] == std::byte{0x0a}, "AV1 fragment header or length changed");
            require(packet[15] == (i == 0 ? std::byte{0x30} : std::byte{0x37})
                        && std::all_of(packet.begin() + 16, packet.end(),
                                       [](std::byte value) { return value == std::byte{0x37}; }),
                    "AV1 fragment bytes changed");
            require(packet[4] == std::byte{0} && packet[5] == std::byte{0}
                        && packet[6] == std::byte{0x23} && packet[7] == std::byte{0x64},
                    "Fragmented AV1 RTP timestamp changed");
        }
        rtc::Description::Video av1Description("video",rtc::Description::Direction::SendOnly);
        av1Description.addAV1Codec(96,"profile=0;level-idx=13;tier=0");
        require(gateway::hasExpectedVideoCodec(av1Description.generateSdp(),gateway::VideoCodec::AV1),"Generated AV1 SDP rejected");
        for(int n:{2,6,8})for(int bitrate:{12000,30000}){
            auto settings=gateway::defaultStreamSettings();settings.audioChannels=n;settings.bitrateKbps=bitrate;
            rtc::Description::Audio audio("audio",rtc::Description::Direction::SendOnly);
            if(n==2)audio.addOpusCodec(111,gateway::opusFormatParameters(settings));
            else audio.addAudioCodec(111,"multiopus/48000/"+std::to_string(n),gateway::opusFormatParameters(settings));
            require(gateway::hasExpectedAudioLayout(audio.generateSdp(),settings),"Generated multiopus SDP rejected");
        }

        rtc::Description::Video hevcDescription(
            "video", rtc::Description::Direction::SendOnly);
        hevcDescription.addH265Codec(96);
        hevcDescription.addExtMap(rtc::Description::Entry::ExtMap(
            gateway::PreferredWebRtcColorSpaceExtensionId,
            std::string(gateway::WebRtcColorSpaceExtensionUri)));
        const std::string hevcSdp = hevcDescription.generateSdp();
        require(hevcSdp.find("a=rtpmap:96 H265/90000") != std::string::npos
                    && hevcSdp.find("a=fmtp:96") == std::string::npos
                    && hevcSdp.find("H264/90000") == std::string::npos
                    && hevcSdp.find(
                           "a=extmap:9 http://www.webrtc.org/experiments/rtp-hdrext/color-space")
                        != std::string::npos,
                "libdatachannel HEVC SDP description is incorrect");

        rtc::Description::Video main10Description(
            "video", rtc::Description::Direction::SendOnly);
        main10Description.addH265Codec(
            96, "profile-id=2;tier-flag=0;level-id=123");
        const std::string main10Sdp = main10Description.generateSdp();
        require(main10Sdp.find(
                    "a=fmtp:96 profile-id=2;tier-flag=0;level-id=123")
                    != std::string::npos,
                "libdatachannel did not generate the HEVC Main10 fmtp line");

        std::cout << "WebRTC media sender tests passed\n";
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "WebRTC media sender test failed: " << error.what() << '\n';
        return 1;
    }
}
