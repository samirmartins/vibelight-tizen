#include "webrtc/WebRtcMediaSender.h"
#include "media/Av1Payload.h"
#include "media/OpusLayout.h"
#include "webrtc/SamsungSdp.h"
#include "webrtc/VideoRetransmission.h"

#include <stdexcept>
#include <utility>
#include <type_traits>

#include <rtc/rtc.hpp>

namespace gateway {
namespace {
class BoundedAv1Packetizer final : public rtc::RtpPacketizer {
public:
    using rtc::RtpPacketizer::RtpPacketizer;
private:
    std::vector<rtc::binary> fragment(rtc::binary data) override {
        return av1RtpPayloads({reinterpret_cast<const std::uint8_t*>(data.data()), data.size()},
                              WebRtcVideoMaxFragmentBytes);
    }
};
}

WebRtcMediaSender::WebRtcMediaSender(std::shared_ptr<rtc::Track> videoTrack,
                                     std::shared_ptr<rtc::Track> audioTrack,
                                     VideoCodec videoCodec)
    : videoTrack_(std::move(videoTrack))
    , audioTrack_(std::move(audioTrack))
    , videoCodec_(videoCodec)
{
    if (!videoTrack_ || !audioTrack_) {
        throw std::invalid_argument("WebRTC media tracks must not be null");
    }
}

void WebRtcMediaSender::sendVideoAccessUnit(VideoCodec codec,
                                            VideoAccessUnit accessUnit,
                                            std::uint32_t rtpTimestamp)
{
    if (codec != videoCodec_) {
        throw std::invalid_argument("Video access unit codec does not match the WebRTC track");
    }
    static_assert(std::is_same_v<VideoAccessUnit, rtc::binary>);
    videoTrack_->sendFrame(std::move(accessUnit), rtc::FrameInfo(rtpTimestamp));
}

WebRtcMediaTracks addWebRtcMediaTracks(rtc::PeerConnection& peerConnection,
                                       const StreamSettings& settings,
                                       std::function<void()> onKeyframeRequest)
{
    WebRtcMediaTracks tracks;
    const std::string cname(WebRtcRtpCname);

    rtc::Description::Video video("video", rtc::Description::Direction::SendOnly);
    if (settings.codec == VideoCodec::HEVC) {
        video.addH265Codec(WebRtcVideoPayloadType, hevcFormatParameters(settings));
    } else if (settings.codec == VideoCodec::AV1) {
        video.addAV1Codec(WebRtcVideoPayloadType, "profile=0;level-idx=13;tier=0");
    } else {
        video.addH264Codec(WebRtcVideoPayloadType, h264FormatParameters(settings));
        // Below 4K the former offer (Constrained Baseline 3.1) stays as a fallback in case the TV refuses High.
        if (offersH264Fallback(settings)) video.addH264Codec(H264FallbackPayloadType);
    }
    for (const int payloadType : {int(WebRtcVideoPayloadType), H264FallbackPayloadType}) {
        if (!video.hasPayloadType(payloadType)) continue;
        auto* map = video.rtpMap(payloadType);
        // libdatachannel adds goog-remb to every video codec; the gateway never reads REMB, so the TV is not asked to
        // estimate it for every packet (release 0.1.2, CPU study A2). NACK and PLI stay.
        map->removeFeedback("goog-remb");
        video.addAttribute(samsungGameModeImageAttribute(settings, payloadType));
    }
    video.addExtMap(rtc::Description::Entry::ExtMap(
        PreferredWebRtcPlayoutDelayExtensionId, std::string(WebRtcPlayoutDelayExtensionUri)));
    if (settings.hdr) {
        video.addExtMap(rtc::Description::Entry::ExtMap(
            PreferredWebRtcColorSpaceExtensionId, std::string(WebRtcColorSpaceExtensionUri)));
    }
    video.addSSRC(WebRtcVideoSsrc, cname, std::string(WebRtcVideoStreamId), "video");
    tracks.video = peerConnection.addTrack(video);

    tracks.videoRtp = std::make_shared<rtc::RtpPacketizationConfig>(
        WebRtcVideoSsrc, cname, WebRtcVideoPayloadType, WebRtcVideoRtpClockRate);
    auto packetizer = makeVideoRtpPacketizer(settings.codec, tracks.videoRtp);
    packetizer->addToChain(std::make_shared<rtc::RtcpSrReporter>(tracks.videoRtp));
    packetizer->addToChain(makeVideoNackResponder());
    packetizer->addToChain(std::make_shared<rtc::PliHandler>(std::move(onKeyframeRequest)));
    tracks.video->setMediaHandler(packetizer);

    rtc::Description::Audio audio("audio", rtc::Description::Direction::SendOnly);
    if (settings.audioChannels == 2) {
        audio.addOpusCodec(WebRtcAudioPayloadType, opusFormatParameters(settings));
        audio.addAttribute("ptime:" + std::to_string(opusPacketTimeMs(settings)));
    } else {
        audio.addAudioCodec(WebRtcAudioPayloadType,
                            "multiopus/48000/" + std::to_string(settings.audioChannels),
                            opusFormatParameters(settings));
    }
    audio.addSSRC(WebRtcAudioSsrc, cname, std::string(WebRtcAudioStreamId), "audio");
    tracks.audio = peerConnection.addTrack(audio);

    tracks.audioRtp = std::make_shared<rtc::RtpPacketizationConfig>(
        WebRtcAudioSsrc, cname, WebRtcAudioPayloadType, rtc::OpusRtpPacketizer::DefaultClockRate);
    auto audioPacketizer = std::make_shared<rtc::OpusRtpPacketizer>(tracks.audioRtp);
    audioPacketizer->addToChain(std::make_shared<rtc::RtcpSrReporter>(tracks.audioRtp));
    audioPacketizer->addToChain(std::make_shared<rtc::RtcpNackResponder>());
    tracks.audio->setMediaHandler(audioPacketizer);
    return tracks;
}

std::shared_ptr<rtc::RtpPacketizer> makeVideoRtpPacketizer(
    VideoCodec codec,
    const std::shared_ptr<rtc::RtpPacketizationConfig>& rtpConfiguration)
{
    if (!rtpConfiguration) {
        throw std::invalid_argument("Video RTP configuration must not be null");
    }
    switch (codec) {
    case VideoCodec::H264:
        return std::make_shared<rtc::H264RtpPacketizer>(
            rtc::NalUnit::Separator::StartSequence, rtpConfiguration, WebRtcVideoMaxFragmentBytes);
    case VideoCodec::HEVC:
        return std::make_shared<rtc::H265RtpPacketizer>(
            rtc::NalUnit::Separator::StartSequence, rtpConfiguration, WebRtcVideoMaxFragmentBytes);
    case VideoCodec::AV1:
        return std::make_shared<BoundedAv1Packetizer>(rtpConfiguration);
    }
    throw std::invalid_argument("Unsupported WebRTC video codec");
}

void configureHdrRtpColorSpace(
    const std::shared_ptr<rtc::RtpPacketizationConfig>& rtpConfiguration,
    int negotiatedExtensionId)
{
    if (!rtpConfiguration) {
        throw std::invalid_argument("Video RTP configuration must not be null");
    }
    if (negotiatedExtensionId <= 0 || negotiatedExtensionId > 14) {
        throw std::invalid_argument(
            "Color-space RTP extension requires a negotiated one-byte extension ID");
    }
    rtpConfiguration->colorSpaceId =
        static_cast<std::uint8_t>(negotiatedExtensionId);
    rtpConfiguration->colorChromaSitingHorz = 0;
    rtpConfiguration->colorChromaSitingVert = 0;
    rtpConfiguration->colorRange = 1;
    rtpConfiguration->colorPrimaries = 9;
    rtpConfiguration->colorTransfer = 16;
    rtpConfiguration->colorMatrix = 9;
}

bool configureVideoPlayoutDelay(
    const std::shared_ptr<rtc::RtpPacketizationConfig>& rtpConfiguration,
    std::string_view answerSdp)
{
    if (!rtpConfiguration) {
        throw std::invalid_argument("Video RTP configuration must not be null");
    }
    const auto id = videoExtensionId(answerSdp, WebRtcPlayoutDelayExtensionUri);
    if (!id || *id <= 0 || *id > 14) {
        return false;
    }
    rtpConfiguration->playoutDelayId = static_cast<std::uint8_t>(*id);
    // The extension counts in 10 ms units.
    rtpConfiguration->playoutDelayMin = WebRtcPlayoutDelayMinMs / 10;
    rtpConfiguration->playoutDelayMax = WebRtcPlayoutDelayMaxMs / 10;
    return true;
}

void disableRtpColorSpace(
    const std::shared_ptr<rtc::RtpPacketizationConfig>& rtpConfiguration)
{
    if (!rtpConfiguration) {
        throw std::invalid_argument("Video RTP configuration must not be null");
    }
    rtpConfiguration->colorSpaceId = 0;
}

void WebRtcMediaSender::sendOpusPacket(std::span<const std::uint8_t> packet,
                                       std::uint32_t rtpTimestamp)
{
    audioTrack_->sendFrame(reinterpret_cast<const rtc::byte*>(packet.data()),
                           packet.size(),
                           rtc::FrameInfo(rtpTimestamp));
}

} // namespace gateway
