#pragma once

#include "media/MediaSender.h"
#include "session/StreamSettings.h"

#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <string_view>

namespace rtc {
class PeerConnection;
class RtpPacketizationConfig;
class RtpPacketizer;
class Track;
}

namespace gateway {

inline constexpr std::string_view WebRtcColorSpaceExtensionUri =
    "http://www.webrtc.org/experiments/rtp-hdrext/color-space";
inline constexpr int PreferredWebRtcColorSpaceExtensionId = 9;
inline constexpr std::string_view WebRtcPlayoutDelayExtensionUri =
    "http://www.webrtc.org/experiments/rtp-hdrext/playout-delay";
inline constexpr int PreferredWebRtcPlayoutDelayExtensionId = 10;
// Receiver playout delay requested through the extension, in ms. Min 0 with a max above 0 selects the browser's
// low-latency renderer (the cloud gaming path): each frame is shown as soon as it is ready and frames that land in the
// same vsync wait in a short queue instead of being dropped; only a queue longer than max (about 3 frames) is trimmed.
// Before 0.1.2: min = max = 10 ms, which kept the standard renderer and its drops (user decision 26/11/2026).
inline constexpr int WebRtcPlayoutDelayMinMs = 0;
inline constexpr int WebRtcPlayoutDelayMaxMs = 50;

inline constexpr std::uint8_t WebRtcVideoPayloadType = 96;
inline constexpr std::uint8_t WebRtcAudioPayloadType = 111;
inline constexpr std::uint32_t WebRtcVideoSsrc = 42;
inline constexpr std::uint32_t WebRtcAudioSsrc = 43;
inline constexpr std::uint32_t WebRtcVideoRtpClockRate = 90000;
// Largest video RTP payload fragment for a wired Ethernet LAN. With the 12-byte header,
// up to 16 bytes of header extensions, a 16-byte SRTP tag, UDP and IPv6 this is
// at most 1492 bytes on the wire, inside 1500. libdatachannel's default (1220)
// targets the IPv6 minimum MTU and spends about 13% more packets per frame.
inline constexpr std::size_t WebRtcVideoMaxFragmentBytes = 1400;
inline constexpr std::string_view WebRtcRtpCname = "moonlight-webrtc";
// Distinct stream ids put audio and video in separate receiver sync groups: the
// A/V synchronizer must not delay video to the audio jitter buffer (the reference
// clients play the streams independently). Both keep one CNAME for RTCP.
inline constexpr std::string_view WebRtcVideoStreamId = "video-stream";
inline constexpr std::string_view WebRtcAudioStreamId = "audio-stream";

class WebRtcMediaSender final : public MediaSender {
public:
    WebRtcMediaSender(std::shared_ptr<rtc::Track> videoTrack,
                      std::shared_ptr<rtc::Track> audioTrack,
                      VideoCodec videoCodec);

    void sendVideoAccessUnit(VideoCodec codec,
                             VideoAccessUnit accessUnit,
                             std::uint32_t rtpTimestamp) override;
    void sendOpusPacket(std::span<const std::uint8_t> packet,
                        std::uint32_t rtpTimestamp) override;

private:
    std::shared_ptr<rtc::Track> videoTrack_;
    std::shared_ptr<rtc::Track> audioTrack_;
    VideoCodec videoCodec_;
};

struct WebRtcMediaTracks {
    std::shared_ptr<rtc::Track> video;
    std::shared_ptr<rtc::Track> audio;
    std::shared_ptr<rtc::RtpPacketizationConfig> videoRtp;
    std::shared_ptr<rtc::RtpPacketizationConfig> audioRtp;
};

// Adds the gateway's send-only video and audio tracks, with their SDP
// description, packetizers and RTCP handlers, to a peer connection. Both the
// product and the native playout tests build their tracks here.
WebRtcMediaTracks addWebRtcMediaTracks(rtc::PeerConnection& peerConnection,
                                       const StreamSettings& settings,
                                       std::function<void()> onKeyframeRequest);

std::shared_ptr<rtc::RtpPacketizer> makeVideoRtpPacketizer(
    VideoCodec codec,
    const std::shared_ptr<rtc::RtpPacketizationConfig>& rtpConfiguration);
void configureHdrRtpColorSpace(
    const std::shared_ptr<rtc::RtpPacketizationConfig>& rtpConfiguration,
    int negotiatedExtensionId);
// Applies the playout-delay extension the receiver accepted in its answer:
// min = max = 0 asks it to render each frame as soon as it is complete. Returns
// false, leaving the packets unchanged, when the answer did not accept it.
bool configureVideoPlayoutDelay(
    const std::shared_ptr<rtc::RtpPacketizationConfig>& rtpConfiguration,
    std::string_view answerSdp);
void disableRtpColorSpace(
    const std::shared_ptr<rtc::RtpPacketizationConfig>& rtpConfiguration);

} // namespace gateway
