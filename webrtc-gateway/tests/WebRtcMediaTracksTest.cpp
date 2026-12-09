// Production track factory: the SDP, SSRC/payload identity and RTP
// configuration that both the gateway and the playout bench negotiate.
#include "webrtc/SamsungSdp.h"
#include "webrtc/WebRtcMediaSender.h"

#include <chrono>
#include <future>
#include <iostream>
#include <stdexcept>
#include <string>

#include <rtc/rtc.hpp>

namespace {
void require(bool condition, const std::string& message)
{
    if (!condition) throw std::runtime_error(message);
}

bool has(const std::string& text, const std::string& part)
{
    return text.find(part) != std::string::npos;
}

// Stream id of the "a=msid:<stream> <track>" line that names the given track.
std::string msidStreamId(const std::string& sdp, const std::string& track)
{
    const std::string suffix = " " + track;
    for (std::size_t at = sdp.find("a=msid:"); at != std::string::npos; at = sdp.find("a=msid:", at + 1)) {
        const auto end = sdp.find_first_of("\r\n", at);
        const auto line = sdp.substr(at + 7, end - at - 7);
        if (line.size() > suffix.size() && line.compare(line.size() - suffix.size(), suffix.size(), suffix) == 0)
            return line.substr(0, line.size() - suffix.size());
    }
    return {};
}

std::string offerFor(const gateway::StreamSettings& settings, gateway::WebRtcMediaTracks* tracksOut = nullptr)
{
    rtc::Configuration configuration;
    configuration.disableAutoNegotiation = true;
    auto peer = std::make_shared<rtc::PeerConnection>(configuration);
    std::promise<std::string> offer;
    peer->onLocalDescription([&](rtc::Description description) {
        try { offer.set_value(std::string(description)); } catch (const std::future_error&) {}
    });
    auto tracks = gateway::addWebRtcMediaTracks(*peer, settings, [] {});
    peer->setLocalDescription();
    auto future = offer.get_future();
    require(future.wait_for(std::chrono::seconds(5)) == std::future_status::ready,
            "The production offer was not generated");
    if (tracksOut) *tracksOut = tracks;
    const auto sdp = future.get();
    peer->close();
    return sdp;
}
}

int main()
{
    try {
        auto settings = gateway::defaultStreamSettings();
        gateway::WebRtcMediaTracks tracks;
        const auto sdp = offerFor(settings, &tracks);
        require(tracks.video && tracks.audio && tracks.videoRtp && tracks.audioRtp,
                "The factory did not return every track and RTP configuration");
        require(tracks.videoRtp->ssrc == gateway::WebRtcVideoSsrc
                    && tracks.videoRtp->payloadType == gateway::WebRtcVideoPayloadType
                    && tracks.videoRtp->clockRate == gateway::WebRtcVideoRtpClockRate
                    && tracks.audioRtp->ssrc == gateway::WebRtcAudioSsrc
                    && tracks.audioRtp->payloadType == gateway::WebRtcAudioPayloadType,
                "RTP identity differs from the shared constants");
        require(has(sdp, "a=rtpmap:96 H264/90000") && has(sdp, "a=rtpmap:111 opus/48000/2"),
                "Default offer lacks the H.264 and stereo Opus codecs");
        require(has(sdp, "a=ptime:10"), "Stereo offer lacks the 10 ms packetization time");
        require(has(sdp, "a=imageattr:96 send [x=[1280:1280],y=[720:720],fps=[60:60]]"),
                "Offer lacks the Samsung video mode definition");
        // H.264 below 4K: High at the level of the resolution on 96, the old Constrained Baseline on 97 as a fallback,
        // each with the Samsung video mode line.
        require(has(sdp, "a=fmtp:96 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=64002a")
                    && has(sdp, "a=rtpmap:97 H264/90000")
                    && has(sdp, "a=fmtp:97 profile-level-id=42e01f;packetization-mode=1;level-asymmetry-allowed=1")
                    && has(sdp, "a=imageattr:97 send [x=[1280:1280],y=[720:720],fps=[60:60]]")
                    && gateway::hasValidSamsungGameModeImageAttribute(sdp, settings, 96)
                    && gateway::hasValidSamsungGameModeImageAttribute(sdp, settings, 97),
                "The H.264 offer lacks High with its level or the Baseline fallback");
        {
            auto uhd = gateway::defaultStreamSettings(3840, 2160, gateway::VideoCodec::H264);
            const auto offer4k = offerFor(uhd);
            require(has(offer4k, "profile-level-id=640034") && !has(offer4k, "a=rtpmap:97"),
                    "4K H.264 must offer only High at its level");
            auto hevc = gateway::defaultStreamSettings(1920, 1080, gateway::VideoCodec::HEVC);
            require(!has(offerFor(hevc), "a=rtpmap:97"), "HEVC offers no H.264 fallback");
        }
        require(has(sdp, "a=ssrc:42 cname:moonlight-webrtc") && has(sdp, "a=ssrc:43 cname:moonlight-webrtc"),
                "Offer lacks the shared CNAME for both SSRCs");
        require(!has(sdp, "a=recvonly") && !has(sdp, "a=sendrecv"), "Media tracks must stay send-only");

        // Loss repair and keyframe requests stay; the receiver bandwidth estimate (REMB) is not offered, because the
        // gateway never reads it and the TV would compute it for every packet (0.1.2, CPU study A2).
        for (const auto codec : {gateway::VideoCodec::H264, gateway::VideoCodec::HEVC, gateway::VideoCodec::AV1}) {
            auto codecSettings = gateway::defaultStreamSettings();
            codecSettings.codec = codec;
            const auto offer = codec == gateway::VideoCodec::H264 ? sdp : offerFor(codecSettings);
            require(has(offer, "a=rtcp-fb:96 nack\r\n") && has(offer, "a=rtcp-fb:96 nack pli"),
                    "The video offer lost NACK or PLI feedback");
            require(!has(offer, "goog-remb"), "The video offer still asks the TV for REMB");
        }

        // Separate stream ids keep libwebrtc's A/V synchronizer from delaying
        // video to match the audio jitter buffer; the reference clients play
        // the two streams independently. Same CNAME stays for RTCP.
        const auto videoStream = msidStreamId(sdp, "video");
        const auto audioStream = msidStreamId(sdp, "audio");
        require(!videoStream.empty() && !audioStream.empty(), "Offer lacks a stream id for a track");
        require(videoStream != audioStream,
                "Video and audio share a stream id and would be synchronized by the receiver");
        require(has(sdp, "a=ssrc:42 msid:" + videoStream + " video")
                    && has(sdp, "a=ssrc:43 msid:" + audioStream + " audio"),
                "SSRC msid lines do not match the media stream ids");

        // The offer asks for the playout-delay extension so the gateway can request
        // immediate rendering once the receiver accepts it (id read from the answer).
        const std::string playoutDelayLine = "a=extmap:10 http://www.webrtc.org/experiments/rtp-hdrext/playout-delay";
        require(has(sdp, playoutDelayLine), "Offer lacks the playout-delay extension");
        require(!has(sdp, "a=extmap:9 http://www.webrtc.org/experiments/rtp-hdrext/color-space"),
                "SDR offer must not request the HDR color-space extension");

        settings.codec = gateway::VideoCodec::HEVC;
        settings.hdr = true;
        const auto hdr = offerFor(settings);
        require(has(hdr, "H265/90000")
                    && has(hdr, std::string("a=extmap:") + std::to_string(gateway::PreferredWebRtcColorSpaceExtensionId)
                                    + " " + std::string(gateway::WebRtcColorSpaceExtensionUri)),
                "HDR offer lacks HEVC and the color-space extension");
        require(has(hdr, playoutDelayLine), "HDR offer lacks the playout-delay extension");

        std::cout << "WebRTC media track factory tests passed\n";
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "WebRTC media track factory test failed: " << error.what() << '\n';
        return 1;
    }
}
