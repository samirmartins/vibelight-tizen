#include "moonlight/control/SunshineHttpClient.h"

#include <iomanip>
#include <sstream>

namespace gateway::moonlight {
namespace {
constexpr auto LaunchTimeout = std::chrono::seconds(120);

std::string bytesToHex(const char* data, std::size_t size)
{
    std::ostringstream result;
    result << std::hex << std::setfill('0');
    for (std::size_t index = 0; index < size; ++index) {
        result << std::setw(2)
               << static_cast<unsigned int>(static_cast<unsigned char>(data[index]));
    }
    return result.str();
}

} // namespace

std::string SunshineHttpClient::launchOrResume(
    const std::string& verb,
    int appId,
    const STREAM_CONFIGURATION& streamConfiguration,
    const StreamSettings& settings)
{
    const std::string xml = requestHttps(
        verb,
        makeLaunchQuery(appId, streamConfiguration, settings),
        LaunchTimeout,
        LiGetLaunchUrlQueryParameters());
    verifyResponseStatus(xml);
    const std::string sessionUrl = xmlValue(xml, "sessionUrl0");
    if (sessionUrl.empty()) {
        throw std::runtime_error("Sunshine launch response did not contain sessionUrl0");
    }
    return sessionUrl;
}

SunshineHttpClient::Query SunshineHttpClient::makeLaunchQuery(
    int appId,
    const STREAM_CONFIGURATION& streamConfiguration,
    const StreamSettings& settings)
{
    const auto* iv = reinterpret_cast<const unsigned char*>(streamConfiguration.remoteInputAesIv);
    const std::uint32_t remoteInputKeyId = (static_cast<std::uint32_t>(iv[0]) << 24)
        | (static_cast<std::uint32_t>(iv[1]) << 16)
        | (static_cast<std::uint32_t>(iv[2]) << 8) | static_cast<std::uint32_t>(iv[3]);

    Query query{
        {"appid", std::to_string(appId)},
        {"mode",
         std::to_string(streamConfiguration.width) + "x"
             + std::to_string(streamConfiguration.height) + "x"
             + std::to_string(streamConfiguration.fps)},
        {"additionalStates", "1"},
        {"sops", settings.optimizeGames ? "1" : "0"},
        {"rikey",
         bytesToHex(streamConfiguration.remoteInputAesKey,
                    sizeof(streamConfiguration.remoteInputAesKey))},
        {"rikeyid", std::to_string(remoteInputKeyId)},
        {"localAudioPlayMode", settings.playHostAudio ? "1" : "0"},
        {"surroundAudioInfo",
         std::to_string(SURROUNDAUDIOINFO_FROM_AUDIO_CONFIGURATION(
             streamConfiguration.audioConfiguration))},
        {"remoteControllersBitmap", "0"},
        {"gcmap", "0"},
        {"gcpersist", "0"},
    };
    if ((streamConfiguration.supportedVideoFormats & VIDEO_FORMAT_MASK_10BIT) != 0) {
        query.emplace_back("hdrMode", "1");
        query.emplace_back("clientHdrCapVersion", "0");
        query.emplace_back("clientHdrCapSupportedFlagsInUint32", "0");
        query.emplace_back("clientHdrCapMetaDataId", "NV_STATIC_METADATA_TYPE_1");
        query.emplace_back("clientHdrCapDisplayData", "0x0x0x0x0x0x0x0x0x0x0");
    }
    return query;
}

} // namespace gateway::moonlight
