#include "moonlight/control/MoonlightSession.h"
#include "moonlight/control/SunshineHttpClient.h"
#include "webrtc/SamsungSdp.h"

#include <iostream>
#include <map>
#include <stdexcept>

namespace {
void require(bool condition, const char* message) {
    if (!condition) throw std::runtime_error(message);
}
}

int main() {
    try {
        std::size_t configurations = 0;
        for (const auto& mode : gateway::SupportedVideoModes) {
            for (const auto codec : gateway::supportedVideoCodecs()) {
                if (!gateway::videoModeSupportsCodec(mode, codec)) continue;
                for (const bool hdr : {false, true}) {
                    if (hdr && !gateway::videoModeSupportsHdr(mode, codec)) continue;
                    for (const bool fullRange : {false, true}) {
                        for (const int channels : {2, 6, 8}) {
                            auto settings = gateway::defaultStreamSettings(mode.width, mode.height, codec);
                            settings.fps = mode.fps;
                            settings.bitrateKbps = 500;
                            settings.hdr = hdr;
                            settings.fullRange = fullRange;
                            settings.audioChannels = channels;
                            const auto config = gateway::moonlight::MoonlightSession::createStreamConfiguration(settings);
                            require(config.width == mode.width && config.height == mode.height
                                    && config.fps == mode.fps && config.bitrate == 500,
                                    "Requested video dimensions, rate or bitrate changed");
                            require(config.clientRefreshRateX100 == mode.fps * 100,
                                    "Refresh rate remained fixed at 60 FPS");
                            require(config.colorRange == (fullRange ? COLOR_RANGE_FULL : COLOR_RANGE_LIMITED),
                                    "Selected color range was ignored");
                            require(config.colorSpace == (hdr ? COLORSPACE_REC_2020 : COLORSPACE_REC_709),
                                    "HDR/SDR color matrix changed");
                            require(config.encryptionFlags == ENCFLG_ALL && config.packetSize == 1392,
                                    "Existing encryption or packet size changed");
                            require(config.audioConfiguration == (channels == 6 ? AUDIO_CONFIGURATION_51_SURROUND
                                    : channels == 8 ? AUDIO_CONFIGURATION_71_SURROUND : AUDIO_CONFIGURATION_STEREO),
                                    "Selected channel configuration was ignored");
                            const int format = codec == gateway::VideoCodec::H264 ? VIDEO_FORMAT_H264
                                : codec == gateway::VideoCodec::AV1 ? (hdr ? VIDEO_FORMAT_AV1_MAIN10 : VIDEO_FORMAT_AV1_MAIN8)
                                : hdr ? VIDEO_FORMAT_H265_MAIN10 : VIDEO_FORMAT_H265;
                            require(config.supportedVideoFormats == format, "Selected codec/HDR was substituted");
                            for (const bool audio : {false, true}) for (const bool sops : {false, true}) {
                                settings.playHostAudio = audio; settings.optimizeGames = sops;
                                const auto fields = gateway::moonlight::SunshineHttpClient::makeLaunchQuery(7, config, settings);
                                const std::map<std::string, std::string> query(fields.begin(), fields.end());
                                require(query.size() == fields.size(), "Duplicate host query parameters");
                                require(query.at("localAudioPlayMode") == (audio ? "1" : "0"), "PC audio choice was ignored");
                                require(query.at("sops") == (sops ? "1" : "0"), "SOPS choice was ignored");
                                require(query.at("mode") == std::to_string(mode.width) + "x"
                                        + std::to_string(mode.height) + "x" + std::to_string(mode.fps),
                                        "Host launch/resume mode differs from stream configuration");
                                require(query.contains("hdrMode") == hdr, "Host HDR request differs from selected format");
                                require(query.at("surroundAudioInfo") == std::to_string(
                                        SURROUNDAUDIOINFO_FROM_AUDIO_CONFIGURATION(config.audioConfiguration)),
                                        "Host channel layout differs from Moonlight configuration");
                            }
                            ++configurations;
                        }
                    }
                }
            }
        }
        std::cout << configurations << " configurations preserve exact Moonlight fields and shared launch/resume query choices\n";
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n'; return 1;
    }
}
