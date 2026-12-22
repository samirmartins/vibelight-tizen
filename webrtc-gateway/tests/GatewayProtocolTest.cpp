#include "gateway/GatewayProtocol.h"
#include "session/StreamSettings.h"
#include "webrtc/SamsungSdp.h"

#include <iostream>
#include <stdexcept>
#include <string>
#include <variant>

namespace {

void require(bool condition, const std::string& message)
{
    if (!condition) {
        throw std::runtime_error(message);
    }
}

template<typename Callback>
void requireProtocolError(Callback&& callback, const std::string& expectedCode)
{
    try {
        callback();
    } catch (const gateway::protocol::ProtocolError& error) {
        require(error.code() == expectedCode,
                "Unexpected protocol error code: " + error.code());
        return;
    }
    throw std::runtime_error("Expected protocol error was not thrown");
}

std::string startMessage(int width,
                         int height,
                         int fps,
                         const std::string& codec,
                         int bitrate,
                         bool hdr,
                         int channels)
{
    return nlohmann::json({
        {"version", 1},
        {"type", "start-session"},
        {"appId", "7"},
        {"video",
         {{"width", width},
          {"height", height},
          {"fps", fps},
          {"codec", codec},
          {"bitrateKbps", bitrate},
          {"hdr", hdr}}},
        {"audio", {{"channels", channels}}},
    }).dump();
}

} // namespace

int main()
{
    try {
        const auto settings720 = gateway::defaultStreamSettings();
        const auto settings1080 = gateway::defaultStreamSettings(1920, 1080);
        const auto settingsHevc1080 = gateway::defaultStreamSettings(
            1920, 1080, gateway::VideoCodec::HEVC);
        const auto settings1440 = gateway::defaultStreamSettings(2560, 1440);
        const auto settings4k = gateway::defaultStreamSettings(3840, 2160);
        auto settingsHdr1080 = settingsHevc1080;
        settingsHdr1080.hdr = true;
        auto settingsHdr1440 = settings1440;
        settingsHdr1440.hdr = true;
        auto settingsHdr4k = settings4k;
        settingsHdr4k.hdr = true;
        require(!gateway::validateStreamSettings(settings720)
                    && settings720.bitrateKbps == 12000,
                "Valid 720p60 settings were rejected");
        require(!gateway::validateStreamSettings(settings1080)
                    && settings1080.bitrateKbps == 20000,
                "Valid 1080p60 settings were rejected");
        require(!gateway::validateStreamSettings(settingsHevc1080),
                "Valid HEVC 1080p60 settings were rejected");
        require(!gateway::validateStreamSettings(settings1440)
                    && settings1440.codec == gateway::VideoCodec::HEVC
                    && settings1440.bitrateKbps == 50000,
                "Valid/default HEVC 1440p60 settings are incorrect");
        require(!gateway::validateStreamSettings(settings4k)
                    && settings4k.codec == gateway::VideoCodec::HEVC
                    && settings4k.bitrateKbps == 80000,
                "Valid/default HEVC 4K60 settings are incorrect");
        require(!gateway::validateStreamSettings(settingsHdr1080)
                    && !gateway::validateStreamSettings(settingsHdr1440)
                    && !gateway::validateStreamSettings(settingsHdr4k),
                "Valid 1080p/1440p/4K HEVC HDR settings were rejected");

        auto invalid = settings720;
        invalid.width = 1366;
        require(gateway::validateStreamSettings(invalid).has_value(),
                "Invalid resolution was accepted");
        invalid = settings720;
        invalid.fps = 45;
        require(gateway::validateStreamSettings(invalid).has_value(),
                "Invalid frame rate was accepted");
        invalid = settings720;
        invalid.hdr = true;
        require(gateway::validateStreamSettings(invalid).has_value(),
                "HDR streaming was accepted");
        invalid = settings1440;
        invalid.codec = gateway::VideoCodec::H264;
        invalid.hdr = true;
        require(gateway::validateStreamSettings(invalid).has_value(),
                "H.264 1440p HDR was accepted");
        invalid = settingsHevc1080;
        invalid.codec = gateway::VideoCodec::H264;
        invalid.hdr = true;
        require(gateway::validateStreamSettings(invalid).has_value(),
                "H.264 HDR was accepted");
        invalid = settings720;
        invalid.bitrateKbps = 999999;
        require(gateway::validateStreamSettings(invalid).has_value(),
                "Invalid bitrate was accepted");
        invalid = settings4k;
        invalid.codec = gateway::VideoCodec::H264;
        require(!gateway::validateStreamSettings(invalid),
                "H.264 4K selection was rejected");
        invalid = settings720;
        invalid.audioChannels = 3;
        require(gateway::validateStreamSettings(invalid).has_value(),
                "Unsupported audio channel count was accepted");

        const auto parsed720 = gateway::protocol::parseClientMessage(
            startMessage(1280, 720, 60, "h264", 12000, false, 2));
        const auto& start720 =
            std::get<gateway::protocol::StartSessionRequest>(parsed720.payload);
        require(start720.appId == "7" && start720.settings == settings720,
                "720p start-session parsing failed");

        const auto parsed1080 = gateway::protocol::parseClientMessage(
            startMessage(1920, 1080, 60, "H264", 20000, false, 2));
        const auto& start1080 =
            std::get<gateway::protocol::StartSessionRequest>(parsed1080.payload);
        require(start1080.settings == settings1080,
                "1080p start-session parsing failed");

        const auto parsedHevc1080 = gateway::protocol::parseClientMessage(
            startMessage(1920, 1080, 60, "hevc", 20000, false, 2));
        require(std::get<gateway::protocol::StartSessionRequest>(
                    parsedHevc1080.payload).settings
                    == settingsHevc1080,
                "HEVC 1080p start-session parsing failed");
        const auto parsedHevc1440 = gateway::protocol::parseClientMessage(
            startMessage(2560, 1440, 60, "HEVC", 50000, false, 2));
        require(std::get<gateway::protocol::StartSessionRequest>(
                    parsedHevc1440.payload).settings
                    == settings1440,
                "HEVC 1440p start-session parsing failed");
        const auto parsedHevc4k = gateway::protocol::parseClientMessage(
            startMessage(3840, 2160, 60, "hevc", 80000, false, 2));
        require(std::get<gateway::protocol::StartSessionRequest>(
                    parsedHevc4k.payload).settings
                    == settings4k,
                "HEVC 4K start-session parsing failed");
        const auto parsedHdr1080 = gateway::protocol::parseClientMessage(
            startMessage(1920, 1080, 60, "hevc", 20000, true, 2));
        require(std::get<gateway::protocol::StartSessionRequest>(
                    parsedHdr1080.payload).settings
                    == settingsHdr1080,
                "HEVC HDR 1080p start-session parsing failed");
        const auto parsedHdr1440 = gateway::protocol::parseClientMessage(
            startMessage(2560, 1440, 60, "hevc", 50000, true, 2));
        require(std::get<gateway::protocol::StartSessionRequest>(
                    parsedHdr1440.payload).settings
                    == settingsHdr1440,
                "HEVC HDR 1440p start-session parsing failed");
        const auto parsedHdr4k = gateway::protocol::parseClientMessage(
            startMessage(3840, 2160, 60, "hevc", 80000, true, 2));
        require(std::get<gateway::protocol::StartSessionRequest>(
                    parsedHdr4k.payload).settings
                    == settingsHdr4k,
                "HEVC HDR 4K start-session parsing failed");

        requireProtocolError(
            [] {
                gateway::protocol::parseClientMessage(
                    startMessage(1366, 768, 60, "h264", 12000, false, 2));
            },
            "unsupported-settings");
        requireProtocolError(
            [] {
                gateway::protocol::parseClientMessage(
                    startMessage(2560, 1440, 60, "h264", 50000, true, 2));
            },
            "unsupported-settings");
        requireProtocolError(
            [] {
                gateway::protocol::parseClientMessage(
                    startMessage(1920, 1080, 60, "h264", 20000, true, 2));
            },
            "unsupported-settings");
        requireProtocolError(
            [] {
                gateway::protocol::parseClientMessage(
                    startMessage(1280, 720, 45, "h264", 12000, false, 2));
            },
            "unsupported-settings");
        requireProtocolError(
            [] {
                gateway::protocol::parseClientMessage(
                    startMessage(3840, 2160, 60, "h264", 80000, true, 2));
            },
            "unsupported-settings");
        requireProtocolError(
            [] {
                gateway::protocol::parseClientMessage(
                    startMessage(1920, 1080, 60, "vp9", 20000, false, 2));
            },
            "unsupported-settings");
        requireProtocolError(
            [] {
                gateway::protocol::parseClientMessage(
                    startMessage(1920, 1080, 60, "hevc", 20000, false, 3));
            },
            "unsupported-settings");
        requireProtocolError(
            [] {
                gateway::protocol::parseClientMessage(
                    startMessage(1280, 720, 60, "h264", 12000, true, 2));
            },
            "unsupported-settings");
        requireProtocolError(
            [] {
                gateway::protocol::parseClientMessage(
                    startMessage(1280, 720, 60, "h264", 200001, false, 2));
            },
            "unsupported-settings");

        const auto getApps = gateway::protocol::parseClientMessage(
            R"({"version":1,"type":"get-apps"})");
        require(std::holds_alternative<gateway::protocol::GetAppsRequest>(getApps.payload),
                "get-apps parsing failed");
        const auto getArtwork = gateway::protocol::parseClientMessage(
            R"({"version":1,"type":"get-app-artwork","appId":"7"})");
        require(std::get<gateway::protocol::GetAppArtworkRequest>(getArtwork.payload).appId == "7",
                "get-app-artwork parsing failed");
        requireProtocolError(
            [] {
                gateway::protocol::parseClientMessage(
                    R"({"version":1,"type":"get-app-artwork","appId":""})");
            },
            "invalid-message");
        const auto stop = gateway::protocol::parseClientMessage(
            R"({"version":1,"type":"stop-session"})");
        require(std::holds_alternative<gateway::protocol::StopSessionRequest>(stop.payload),
                "stop-session parsing failed");
        const auto stopHost = gateway::protocol::parseClientMessage(
            R"({"version":1,"type":"stop-host-session"})");
        require(std::holds_alternative<gateway::protocol::StopHostSessionRequest>(stopHost.payload),
                "stop-host-session parsing failed");
        const auto switchSession = gateway::protocol::parseClientMessage(
            nlohmann::json({
                {"version", 1},
                {"type", "switch-session"},
                {"appId", "7"},
                {"video",
                 {{"width", 1920},
                  {"height", 1080},
                  {"fps", 60},
                  {"codec", "hevc"},
                  {"bitrateKbps", 20000},
                  {"hdr", false}}},
                {"audio", {{"channels", 2}}},
            }).dump());
        const auto& switchRequest =
            std::get<gateway::protocol::SwitchSessionRequest>(switchSession.payload);
        require(switchRequest.appId == "7" && switchRequest.settings == settingsHevc1080,
                "switch-session parsing failed");
        requireProtocolError(
            [] {
                gateway::protocol::parseClientMessage(
                    R"({"version":2,"type":"stop-session"})");
            },
            "unsupported-version");

        const auto hostStopping = gateway::protocol::makeHostSessionStatus(
            "stopping", "7", std::nullopt, "Stopping Desktop");
        require(hostStopping.at("type") == "host-session-status"
                    && hostStopping.at("state") == "stopping"
                    && hostStopping.at("runningAppId") == "7"
                    && hostStopping.at("message") == "Stopping Desktop",
                "host session status generation failed");

        const auto imageAttribute720 = gateway::samsungGameModeImageAttribute(settings720);
        const auto imageAttribute1080 = gateway::samsungGameModeImageAttribute(settings1080);
        const auto imageAttribute1440 = gateway::samsungGameModeImageAttribute(settings1440);
        const auto imageAttribute4k = gateway::samsungGameModeImageAttribute(settings4k);
        require(imageAttribute720
                    == "imageattr:96 send [x=[1280:1280],y=[720:720],fps=[60:60]]",
                "720p imageattr generation failed");
        require(imageAttribute1080
                    == "imageattr:96 send [x=[1920:1920],y=[1080:1080],fps=[60:60]]",
                "1080p imageattr generation failed");
        require(imageAttribute1440
                    == "imageattr:96 send [x=[2560:2560],y=[1440:1440],fps=[60:60]]",
                "1440p imageattr generation failed");
        require(gateway::samsungGameModeImageAttribute(settingsHdr1440)
                    == "imageattr:96 send [x=[2560:2560],y=[1440:1440],fps=[60:60]]",
                "1440p HDR imageattr generation failed");
        require(imageAttribute4k
                    == "imageattr:96 send [x=[3840:3840],y=[2160:2160],fps=[60:60]]",
                "4K imageattr generation failed");

        const std::string sdp720 = "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na="
            + imageAttribute720 + "\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n";
        const std::string sdp1080 = "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na="
            + imageAttribute1080 + "\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n";
        const std::string sdp1440 = "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na="
            + imageAttribute1440 + "\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n";
        const std::string sdp4k = "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na="
            + imageAttribute4k + "\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n";
        require(gateway::hasValidSamsungGameModeImageAttribute(sdp720, settings720),
                "720p imageattr validation failed");
        require(gateway::hasValidSamsungGameModeImageAttribute(sdp1080, settings1080),
                "1080p imageattr validation failed");
        require(gateway::hasValidSamsungGameModeImageAttribute(sdp1440, settings1440),
                "1440p imageattr validation failed");
        require(gateway::hasValidSamsungGameModeImageAttribute(
                    sdp1440, settingsHdr1440),
                "1440p HDR imageattr validation failed");
        require(gateway::hasValidSamsungGameModeImageAttribute(sdp4k, settings4k),
                "4K imageattr validation failed");
        require(!gateway::hasValidSamsungGameModeImageAttribute(sdp720, settings1080),
                "Mismatched imageattr was accepted");
        // Below 4K an H.264 offer carries High (96) and the old Constrained Baseline (97) as a fallback; each payload
        // type gets the same Samsung video mode line.
        const std::string twoPayloads1080 = "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96 97\r\na=" + imageAttribute1080
            + "\r\na=" + gateway::samsungGameModeImageAttribute(settings1080, 97) + "\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n";
        require(gateway::hasValidSamsungGameModeImageAttribute(twoPayloads1080, settings1080, 96)
                    && gateway::hasValidSamsungGameModeImageAttribute(twoPayloads1080, settings1080, 97),
                "One video mode line per offered payload type was rejected");
        require(!gateway::hasValidSamsungGameModeImageAttribute(
                    "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96 97\r\na=" + imageAttribute1080 + "\r\na="
                        + gateway::samsungGameModeImageAttribute(settings720, 97) + "\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n",
                    settings1080, 96)
                    && !gateway::hasValidSamsungGameModeImageAttribute(
                        "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=" + imageAttribute1080 + "\r\na=" + imageAttribute1080
                            + "\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n",
                        settings1080, 96),
                "A second video mode line with other values, or a repeated one, was accepted");

        const std::string hevcSdp =
            "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n"
            "a=rtpmap:96 H265/90000\r\n"
            "a=" + imageAttribute4k + "\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n";
        const std::string h264Sdp =
            "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n"
            "a=rtpmap:96 H264/90000\r\n"
            "a=fmtp:96 packetization-mode=1\r\n"
            "a=" + imageAttribute1080 + "\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n";
        require(gateway::hasExpectedVideoCodec(
                    hevcSdp, gateway::VideoCodec::HEVC),
                "HEVC SDP codec validation failed");
        require(gateway::hasExpectedVideoCodec(
                    h264Sdp, gateway::VideoCodec::H264),
                "H.264 SDP codec validation failed");
        require(!gateway::hasExpectedVideoCodec(
                    h264Sdp, gateway::VideoCodec::HEVC),
                "H.264 SDP was accepted for HEVC");
        require(gateway::hevcFormatParameters(settingsHevc1080) == std::nullopt
                    && gateway::hevcFormatParameters(settingsHdr1080)
                        == "profile-id=2;tier-flag=0;level-id=123"
                    && gateway::hevcFormatParameters(settingsHdr1440)
                        == "profile-id=2;tier-flag=0;level-id=150"
                    && gateway::hevcFormatParameters(settingsHdr4k)
                        == "profile-id=2;tier-flag=0;level-id=153",
                "HEVC Main10 SDP format parameters are incorrect");
        const std::string hdrMain10Sdp =
            "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n"
            "a=rtpmap:96 H265/90000\r\n"
            "a=fmtp:96 level-id=123;profile-id=2;tier-flag=0\r\n"
            "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\n";
        const std::string hdrMainSdp =
            "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n"
            "a=rtpmap:96 H265/90000\r\n"
            "a=fmtp:96 profile-id=1;tier-flag=0;level-id=123\r\n"
            "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\n";
        const std::string hdrMain10Level5Sdp =
            "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n"
            "a=rtpmap:96 H265/90000\r\n"
            "a=fmtp:96 level-id=150;profile-id=2;tier-flag=0\r\n"
            "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\n";
        const std::string hdrMain10LowerLevelSdp =
            "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n"
            "a=rtpmap:96 H265/90000\r\n"
            "a=fmtp:96 level-id=93;profile-id=2;tier-flag=0\r\n"
            "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\n";
        require(gateway::hasExpectedHevcFormatParameters(
                    hdrMain10Sdp, settingsHdr1080)
                    && gateway::hasExpectedHevcFormatParameters(
                        hdrMain10Level5Sdp, settingsHdr1440)
                    && gateway::hasExpectedHevcFormatParameters(
                        hdrMain10LowerLevelSdp, settingsHdr1080)
                    && !gateway::hasExpectedHevcFormatParameters(
                        hdrMainSdp, settingsHdr1080)
                    && gateway::hevcLevelId(hdrMain10LowerLevelSdp) == 93,
                "HEVC Main10 SDP answer validation is incorrect");
        auto h264_4k = settings4k;
        h264_4k.codec = gateway::VideoCodec::H264;
        auto h264_4k30 = h264_4k;
        h264_4k30.fps = 30;
        require(gateway::h264FormatParameters(h264_4k)
                    == "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640034"
                    && gateway::h264FormatParameters(h264_4k30)
                        == "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640033"
                    && gateway::h264FormatParameters(settings1080)
                        == "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=64002a"
                    && gateway::h264FormatParameters(gateway::defaultStreamSettings(1280, 720, gateway::VideoCodec::H264))
                        == "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=64002a"
                    && gateway::h264FormatParameters(gateway::defaultStreamSettings(2560, 1440, gateway::VideoCodec::H264))
                        == "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640033"
                    && gateway::h264FormatParameters(settingsHevc1080) == std::nullopt,
                "H.264 format parameters are not High at the level of each resolution (as WASM)");
        require(gateway::offersH264Fallback(settings1080)
                    && gateway::offersH264Fallback(gateway::defaultStreamSettings(2560, 1440, gateway::VideoCodec::H264))
                    && !gateway::offersH264Fallback(h264_4k) && !gateway::offersH264Fallback(settingsHevc1080)
                    && gateway::H264FallbackPayloadType == 97,
                "Only H.264 below 4K offers the Constrained Baseline fallback");
        const std::string h264_4kSdp =
            "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n"
            "a=rtpmap:96 H264/90000\r\n"
            "a=fmtp:96 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640034\r\n"
            "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\n";
        const std::string h264_4k30Sdp =
            "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n"
            "a=rtpmap:96 H264/90000\r\n"
            "a=fmtp:96 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640033\r\n"
            "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\n";
        require(gateway::hasExpectedH264FormatParameters(h264_4kSdp, h264_4k)
                    && gateway::hasExpectedH264FormatParameters(h264_4k30Sdp, h264_4k30)
                    && !gateway::hasExpectedH264FormatParameters(h264_4k30Sdp, h264_4k)
                    && !gateway::hasExpectedH264FormatParameters(
                        "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n"
                        "a=fmtp:96 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640032\r\n",
                        h264_4k)
                    && !gateway::hasExpectedH264FormatParameters(
                        "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n"
                        "a=fmtp:96 level-asymmetry-allowed=1;profile-level-id=640034\r\n",
                        h264_4k)
                    && !gateway::hasExpectedH264FormatParameters(h264Sdp, settings1080),
                "H.264 4K SDP answer validation is incorrect");
        // The answer decides the payload type: High (96) when the TV took it, else the Baseline fallback (97).
        const auto answer = [](const std::string& payloads, const std::string& lines) {
            return "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF " + payloads + "\r\n" + lines + "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\n";
        };
        const auto high = std::string("a=rtpmap:96 H264/90000\r\na=fmtp:96 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=64001f\r\n");
        const auto baseline = std::string("a=rtpmap:97 H264/90000\r\na=fmtp:97 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f\r\n");
        require(gateway::negotiatedVideoPayloadType(answer("96 97", high + baseline), settings1080) == 96
                    && gateway::negotiatedVideoPayloadType(answer("97", baseline), settings1080) == 97
                    && gateway::negotiatedVideoPayloadType(
                        answer("97", baseline), gateway::defaultStreamSettings(2560, 1440, gateway::VideoCodec::H264)) == 97
                    && !gateway::negotiatedVideoPayloadType(answer("97", baseline), h264_4k)
                    && !gateway::negotiatedVideoPayloadType(answer("98", "a=rtpmap:98 H264/90000\r\n"), settings1080)
                    && gateway::negotiatedVideoPayloadType(h264_4kSdp, h264_4k) == 96
                    && !gateway::negotiatedVideoPayloadType(h264_4k30Sdp, h264_4k),
                "The negotiated H.264 payload type is wrong");
        require(gateway::negotiatedVideoPayloadType(
                    answer("96", "a=rtpmap:96 H265/90000\r\n"), settingsHevc1080) == 96
                    && !gateway::negotiatedVideoPayloadType(answer("96", high), settingsHevc1080),
                "The negotiated HEVC payload type is wrong");
        require(gateway::h264SdpProfileLevelId(h264_4kSdp, 96) == "640034"
                    && !gateway::h264SdpProfileLevelId(h264_4kSdp, 111)
                    && !gateway::h264SdpProfileLevelId(
                        "m=video 9 UDP/TLS/RTP/SAVPF 96\r\na=fmtp:96 profile-level-id=6400xz\r\n", 96),
                "H.264 diagnostics reported an absent or invalid SDP profile");
        const std::string colorSpaceSdp =
            "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n"
            "a=extmap:9/sendonly http://www.webrtc.org/experiments/rtp-hdrext/color-space\r\n"
            "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\n";
        require(gateway::videoExtensionId(
                    colorSpaceSdp,
                    "http://www.webrtc.org/experiments/rtp-hdrext/color-space")
                    == 9,
                "Video color-space extmap was not parsed");
        require(!gateway::videoExtensionId(
                    colorSpaceSdp, "urn:example:not-negotiated"),
                "Unrelated video extmap was accepted");

        const auto capabilities = gateway::protocol::makeCapabilities();
        require(capabilities.at("resolutions").size() == 5
                    && capabilities.at("videoModes").size() == 10
                    && capabilities.at("frameRates") == nlohmann::json::array({30, 60})
                    && capabilities.at("codecs")
                        == nlohmann::json::array({"h264", "hevc", "av1"})
                    && capabilities.at("hdr").get<bool>()
                    && capabilities.at("audio") == "stereo",
                "Advertised capabilities are incorrect");

        // The greeting every socket gets: what the TV pins, what kind of host this is and its name, so a card can say
        // "Gaming PC" before any credential exists. The name is shown, so it is cleaned or left out, never passed raw.
        const auto hello = gateway::protocol::makeAuthenticationRequired(std::string(64, 'a'), "Gaming PC");
        require(hello.size() == 6 && hello.at("version") == 1 && hello.at("type") == "authentication-required"
                    && hello.at("transport") == "lan-ws" && hello.at("fingerprint") == std::string(64, 'a')
                    && hello.at("deviceKind") == "pc" && hello.at("name") == "Gaming PC",
                "The greeting does not carry the host kind and name");
        require(!gateway::protocol::makeAuthenticationRequired(std::string(64, 'a'), "").contains("name")
                    && !gateway::protocol::makeAuthenticationRequired(std::string(64, 'a'), "bad\nname").contains("name")
                    && !gateway::protocol::makeAuthenticationRequired(std::string(64, 'a'), std::string(97, 'x')).contains("name")
                    && gateway::protocol::makeAuthenticationRequired(std::string(64, 'a'), std::string(96, 'x')).contains("name"),
                "An unusable name reached the greeting");
        require(capabilities.at("videoModes").at(2).at("experimental") == true
                    && capabilities.at("videoModes").at(2).at("defaultCodec")
                        == "hevc"
                    && capabilities.at("videoModes").at(2).at("defaultBitrateKbps")
                        == 50000
                    && capabilities.at("videoModes").at(3).at("defaultBitrateKbps")
                        == 80000
                    && capabilities.at("videoModes").at(0).at("hdrSupported")
                           .get<bool>()
                    && capabilities.at("videoModes").at(1).at("hdrSupported")
                           .get<bool>()
                    && capabilities.at("videoModes").at(2).at("hdrSupported")
                           .get<bool>()
                    && capabilities.at("videoModes").at(2).at("hdrExperimental")
                           .get<bool>()
                    && capabilities.at("videoModes").at(3).at("hdrSupported")
                           .get<bool>()
                    && capabilities.at("videoModes").at(3).at("hdrExperimental")
                           .get<bool>(),
                "High-resolution capability defaults are incorrect");

        const auto apps = gateway::protocol::makeApps(
            {{"7", "Desktop", true, true}, {"8", "Steam", false, false}});
        require(apps.at("apps").at(0).at("id") == "7"
                    && apps.at("apps").at(0).at("artworkAvailable") == true
                    && apps.at("apps").at(0).at("running") == true
                    && apps.at("apps").at(1).at("artworkAvailable") == false
                    && apps.at("apps").at(1).at("running") == false,
                "Application metadata must preserve artwork and running state");
        const auto artwork = gateway::protocol::makeAppArtwork(
            "7", true, "image/jpeg", "/9j/");
        require(artwork.at("type") == "app-artwork" && artwork.at("appId") == "7"
                    && artwork.at("available") == true && artwork.at("mimeType") == "image/jpeg"
                    && artwork.at("data") == "/9j/",
                "Application artwork response is incorrect");
        const std::string largeArtworkData(1024 * 1024, 'A');
        const auto largeArtwork = gateway::protocol::makeAppArtwork(
            "large-artwork", true, "image/png", largeArtworkData);
        require(largeArtwork.dump().size() > largeArtworkData.size()
                    && largeArtwork.at("data") == largeArtworkData,
                "Artwork protocol must preserve large Base64 payloads for WebSocket transport");
        const auto missingArtwork = gateway::protocol::makeAppArtwork("8", false);
        require(missingArtwork.at("available") == false && !missingArtwork.contains("data"),
                "Missing artwork must remain a small fallback response");
        gateway::protocol::GatewayStatus runningStatus;
        runningStatus.runningAppId = "7";
        require(gateway::protocol::makeGatewayStatus(runningStatus).at("runningAppId") == "7",
                "Gateway status must expose the current Sunshine application");
        const auto poorConnection = gateway::protocol::makeConnectionStatus(true);
        const auto okayConnection = gateway::protocol::makeConnectionStatus(false);
        require(poorConnection.at("version") == 1
                    && poorConnection.at("type") == "connection-status"
                    && poorConnection.at("state") == "poor"
                    && okayConnection.at("version") == 1
                    && okayConnection.at("type") == "connection-status"
                    && okayConnection.at("state") == "okay",
                "Connection warnings must preserve the Moonlight poor/okay states");
        const auto marked = gateway::protocol::makeMediaFacts(true, "marked");
        const auto refused = gateway::protocol::makeMediaFacts(false, "refused");
        const auto unknown = gateway::protocol::makeMediaFacts(false, "anything else");
        require(marked.at("version") == 1 && marked.at("type") == "media-facts"
                    && marked.at("playoutDelayNegotiated") == true && marked.at("networkPriority") == "marked"
                    && refused.at("playoutDelayNegotiated") == false && refused.at("networkPriority") == "refused"
                    && unknown.at("networkPriority") == "not-applied" && marked.size() == 4,
                "Media facts must carry exactly the playout-delay result and a fixed network priority word");
        // The PC's encode time per window, for the TV's diagnosis: rounded to 0.1 ms, frames counted.
        const auto host = gateway::protocol::makeHostStats(120, 7.3333, 12.04);
        require(host.at("version") == 1 && host.at("type") == "host-stats" && host.at("frames") == 120
                    && host.at("processingMeanMs") == 7.3 && host.at("processingMaxMs") == 12.0 && host.size() == 5,
                "Host stats must carry frames and the mean/max PC processing time in 0.1 ms");

        // Cover remaining protocol parsers, validation errors, and response makers.
        const auto expectProtocolError = [](std::string_view payload, std::string_view expectedCode) {
            bool threw = false;
            try {
                (void)gateway::protocol::parseClientMessage(payload);
            } catch (const gateway::protocol::ProtocolError& error) {
                threw = (error.code() == expectedCode);
            }
            require(threw, "Expected ProtocolError code");
        };
        expectProtocolError("{bad json", "invalid-json");
        expectProtocolError(R"({"version":2,"type":"get-apps"})", "unsupported-version");
        expectProtocolError(R"({"version":1,"type":"unknown-type"})", "unsupported-message");
        expectProtocolError(R"({"version":1,"type":"answer","sdp":"v=0"})", "invalid-message");
        expectProtocolError(R"({"version":1,"type":"answer","sessionId":0,"sdp":"v=0"})", "invalid-message");
        expectProtocolError(R"({"version":1,"type":"answer","sessionId":-1,"sdp":"v=0"})", "invalid-message");
        expectProtocolError(R"({"version":1,"type":"candidate","sessionId":0,"candidate":"c","mid":"0"})", "invalid-message");
        expectProtocolError(R"({"version":1,"type":"switch-session","appId":123})", "invalid-message");
        expectProtocolError(R"({"version":1,"type":"switch-session","appId":""})", "invalid-message");
        expectProtocolError(R"({"version":1,"type":"start-session","appId":123})", "invalid-message");
        expectProtocolError(R"({"version":1,"type":"start-session","appId":""})", "invalid-message");
        expectProtocolError(R"({"version":1,"type":"get-app-artwork","appId":7})", "invalid-message");
        expectProtocolError(R"({"version":1,"type":"get-app-artwork","appId":""})", "invalid-message");
        expectProtocolError(R"({"version":1,"type":"get-app-artwork","appId":"7","requestId":0})", "invalid-message");
        expectProtocolError(R"({"version":1,"type":"get-app-artwork","appId":"7","sourceId":123})", "invalid-message");
        expectProtocolError(R"({"version":1,"type":"get-app-artwork","appId":"7","sourceId":""})", "invalid-message");
        expectProtocolError(
            R"({"version":1,"type":"start-session","appId":"1","video":{"width":1920,"height":1080,"fps":60,"codec":"h264","bitrateKbps":-9999999999999,"hdr":false},"audio":{"channels":2}})",
            "unsupported-settings");
        expectProtocolError(
            R"({"version":1,"type":"start-session","appId":"1","video":{"width":1920,"height":1080,"fps":60,"codec":"h264","bitrateKbps":9999999999999,"hdr":false},"audio":{"channels":2}})",
            "unsupported-settings");
        expectProtocolError(
            R"({"version":1,"type":"start-session","appId":"1","video":{"width":1920,"height":1080,"fps":60,"codec":"h264","bitrateKbps":20000,"hdr":false,"refreshRateX100":100},"audio":{"channels":2}})",
            "unsupported-settings");
        expectProtocolError(
            R"({"version":1,"type":"start-session","appId":"1","video":"bad","audio":{"channels":2}})",
            "invalid-message");
        expectProtocolError(
            R"({"version":1,"type":"start-session","appId":"1","video":{"width":1920,"height":1080,"fps":60,"codec":"vp8","bitrateKbps":20000,"hdr":false},"audio":{"channels":2}})",
            "unsupported-settings");

        const auto ans = gateway::protocol::parseClientMessage(R"({"version":1,"type":"answer","sessionId":42,"sdp":"v=0\r\n"})");
        require(std::get<gateway::protocol::AnswerMessage>(ans.payload).sessionId == 42, "Answer parsed");
        const auto cand = gateway::protocol::parseClientMessage(R"({"version":1,"type":"candidate","sessionId":42,"candidate":"a=candidate:1","mid":"0"})");
        require(std::get<gateway::protocol::CandidateMessage>(cand.payload).mid == "0", "Candidate parsed");
        const auto stopReq = gateway::protocol::parseClientMessage(R"({"version":1,"type":"stop-session"})");
        require(std::holds_alternative<gateway::protocol::StopSessionRequest>(stopReq.payload), "StopSession parsed");
        const auto stopHostReq = gateway::protocol::parseClientMessage(R"({"version":1,"type":"stop-host-session"})");
        require(std::holds_alternative<gateway::protocol::StopHostSessionRequest>(stopHostReq.payload), "StopHostSession parsed");
        const auto resumeReq = gateway::protocol::parseClientMessage(
            R"({"version":1,"type":"resume-session","appId":"1","video":{"width":1920,"height":1080,"fps":60,"codec":"h264","bitrateKbps":20000,"hdr":false,"refreshRateX100":5994},"audio":{"channels":2}})");
        require(std::holds_alternative<gateway::protocol::ResumeSessionRequest>(resumeReq.payload), "ResumeSession parsed");
        const auto switchReq = gateway::protocol::parseClientMessage(
            R"({"version":1,"type":"switch-session","appId":"2","video":{"width":1920,"height":1080,"fps":60,"codec":"h264","bitrateKbps":20000,"hdr":false},"audio":{"channels":2}})");
        require(std::get<gateway::protocol::SwitchSessionRequest>(switchReq.payload).appId == "2", "SwitchSession parsed");

        auto fullSettings = gateway::defaultStreamSettings(1920, 1080);
        fullSettings.refreshRateX100 = 5994;
        const auto sessStatus = gateway::protocol::makeSessionStatus("streaming", 7, fullSettings, "active");
        require(sessStatus.at("sessionId") == 7 && sessStatus.at("video").at("refreshRateX100") == 5994
                    && sessStatus.at("message") == "active",
                "Session status carries settings and detail");
        const auto hostSess = gateway::protocol::makeHostSessionStatus("stopping", "1", "2", "closing");
        require(hostSess.at("runningAppId") == "1" && hostSess.at("targetAppId") == "2" && hostSess.at("message") == "closing",
                "Host session status carries all optional fields");
        const auto appsMsg = gateway::protocol::makeApps({{"1", "Game", true, false}}, "src-1");
        require(appsMsg.at("sourceId") == "src-1" && appsMsg.at("apps").size() == 1, "Apps carries sourceId");
        const auto artOk = gateway::protocol::makeAppArtwork("1", true, "image/png", "AAAA");
        require(artOk.at("available") == true && artOk.at("data") == "AAAA", "Available artwork carries data");
        const auto authNamed = gateway::protocol::makeAuthenticationRequired("0123", "MyPC");
        require(authNamed.at("name") == "MyPC", "Valid host name included");
        const auto authCtrl = gateway::protocol::makeAuthenticationRequired("0123", "Bad\nName");
        require(!authCtrl.contains("name"), "Control chars omitted from host name");
        const auto errMsg = gateway::protocol::makeError("start-session", "failed", "boom");
        require(errMsg.at("code") == "failed", "Error message built");
        const auto offMsg = gateway::protocol::makeOffer(9, "v=0");
        require(offMsg.at("sessionId") == 9, "Offer message built");
        const auto candMsg = gateway::protocol::makeCandidate(9, "c", "0");
        require(candMsg.at("mid") == "0", "Candidate message built");
        gateway::protocol::GatewayStatus macStatus;
        macStatus.hostMac = "02:00:00:00:00:01";
        require(gateway::protocol::makeGatewayStatus(macStatus).at("hostMac") == "02:00:00:00:00:01",
                "Gateway status includes hostMac when set");
        const auto artReq = gateway::protocol::parseClientMessage(
            R"({"version":1,"type":"get-app-artwork","appId":"7","requestId":12,"sourceId":"src-1"})");
        require(std::get<gateway::protocol::GetAppArtworkRequest>(artReq.payload).requestId == 12u,
                "Valid artwork requestId parsed");

        std::cout << "Gateway protocol tests passed\n";
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "Gateway protocol test failed: " << error.what() << '\n';
        return 1;
    }
}
