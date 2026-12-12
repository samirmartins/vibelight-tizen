#include "gateway/GatewayProtocol.h"

#include <cmath>
#include <algorithm>
#include <initializer_list>
#include <limits>

namespace gateway::protocol {
namespace {

using Json = nlohmann::json;

Json envelope(std::string_view type)
{
    return {{"version", Version}, {"type", type}};
}

void requireVersion(const Json& message)
{
    if (!message.contains("version") || !message.at("version").is_number_integer()
        || message.at("version") != Version) {
        throw ProtocolError("unsupported-version", "Protocol version 1 is required");
    }
}

std::uint64_t sessionId(const Json& message)
{
    if (!message.contains("sessionId")
        || !message.at("sessionId").is_number_unsigned()) {
        throw ProtocolError("invalid-message", "A positive sessionId is required");
    }
    const auto value = message.at("sessionId").get<std::uint64_t>();
    if (value == 0) {
        throw ProtocolError("invalid-message", "A positive sessionId is required");
    }
    return value;
}

void requireKeys(const Json& value, std::initializer_list<std::string_view> allowed)
{
    if (!value.is_object()) throw ProtocolError("invalid-message", "Settings must be objects");
    for (const auto& item : value.items()) {
        if (std::find(allowed.begin(), allowed.end(), item.key()) == allowed.end())
            throw ProtocolError("unsupported-settings", "Unsupported settings field");
    }
}

int settingInteger(const Json& object, const char* key)
{
    const auto& value = object.at(key);
    if (!value.is_number_integer()) throw ProtocolError("invalid-message", "Settings must use integer values");
    if (value.is_number_unsigned()) {
        const auto number = value.get<std::uint64_t>();
        if (number > static_cast<std::uint64_t>(std::numeric_limits<int>::max()))
            throw ProtocolError("unsupported-settings", "Settings integer is out of range");
        return static_cast<int>(number);
    }
    const auto number = value.get<std::int64_t>();
    if (number < std::numeric_limits<int>::min() || number > std::numeric_limits<int>::max())
        throw ProtocolError("unsupported-settings", "Settings integer is out of range");
    return static_cast<int>(number);
}

StreamSettings parseSettings(const Json& message)
{
    try {
        const auto& video = message.at("video");
        const auto& audio = message.at("audio");
        requireKeys(message, {"version", "type", "appId", "video", "audio", "optimizeGames"});
        requireKeys(video, {"width", "height", "fps", "codec", "bitrateKbps", "hdr", "fullRange",
                            "refreshRateX100"});
        requireKeys(audio, {"channels", "playHostAudio"});
        const auto codecName = video.at("codec").get<std::string>();
        const auto codec = parseVideoCodec(codecName);
        if (!codec) {
            throw ProtocolError("unsupported-settings", "Unsupported video codec");
        }

        StreamSettings settings;
        settings.width = settingInteger(video, "width");
        settings.height = settingInteger(video, "height");
        settings.fps = settingInteger(video, "fps");
        settings.codec = *codec;
        settings.bitrateKbps = settingInteger(video, "bitrateKbps");
        settings.hdr = video.at("hdr").get<bool>();
        settings.audioChannels = settingInteger(audio, "channels");
        settings.fullRange = video.value("fullRange", false);
        settings.playHostAudio = audio.value("playHostAudio", false);
        settings.optimizeGames = message.value("optimizeGames", true);
        if (video.contains("refreshRateX100")) {
            settings.refreshRateX100 = settingInteger(video, "refreshRateX100");
            if (settings.refreshRateX100 < 2000 || settings.refreshRateX100 > 24000) {
                throw ProtocolError("unsupported-settings", "Unsupported refresh rate");
            }
        }
        if (const auto error = validateStreamSettings(settings)) {
            throw ProtocolError("unsupported-settings", *error);
        }
        return settings;
    } catch (const ProtocolError&) {
        throw;
    } catch (const std::exception&) {
        throw ProtocolError("invalid-message", "Invalid start-session settings");
    }
}

Json settingsJson(const StreamSettings& settings)
{
    Json video{
        {"width", settings.width},
        {"height", settings.height},
        {"fps", settings.fps},
        {"codec", videoCodecName(settings.codec)},
        {"bitrateKbps", settings.bitrateKbps},
        {"hdr", settings.hdr},
        {"fullRange", settings.fullRange}};
    if (settings.refreshRateX100 != 0) {
        video["refreshRateX100"] = settings.refreshRateX100;
    }
    return {
        {"video", std::move(video)},
        {"audio", {{"channels", settings.audioChannels}, {"sampleRate", 48000},
                   {"playHostAudio", settings.playHostAudio}}},
        {"optimizeGames", settings.optimizeGames},
    };
}

Json videoModeJson(const VideoMode& mode)
{
    Json codecs = Json::array();
    for (const auto codec : supportedVideoCodecs()) {
        if (videoModeSupportsCodec(mode, codec)) {
            codecs.push_back(videoCodecName(codec));
        }
    }
    return {
        {"width", mode.width},
        {"height", mode.height},
        {"fps", mode.fps},
        {"codecs", std::move(codecs)},
        {"defaultCodec", videoCodecName(mode.defaultCodec)},
        {"defaultBitrateKbps", mode.defaultBitrateKbps},
        {"experimental", mode.experimental},
        {"hdrSupported", mode.supportsHdr},
        {"hdrExperimental", mode.supportsHdr},
    };
}

} // namespace

ProtocolError::ProtocolError(std::string code, std::string message)
    : std::runtime_error(std::move(message))
    , code_(std::move(code))
{
}

const std::string& ProtocolError::code() const noexcept
{
    return code_;
}

ClientMessage parseClientMessage(std::string_view text)
{
    Json message;
    try {
        message = Json::parse(text);
    } catch (const std::exception&) {
        throw ProtocolError("invalid-json", "Message is not valid JSON");
    }

    try {
        requireVersion(message);
        const auto type = message.at("type").get<std::string>();
        if (type == "get-apps") {
            return {type, GetAppsRequest{}};
        }
        if (type == "get-app-artwork") {
            if (!message.at("appId").is_string()) {
                throw ProtocolError("invalid-message", "appId must be a string");
            }
            const auto appId = message.at("appId").get<std::string>();
            if (appId.empty()) {
                throw ProtocolError("invalid-message", "appId must not be empty");
            }
            std::optional<std::uint32_t> requestId;
            if (message.contains("requestId")) {
                const auto& value = message.at("requestId");
                if (!value.is_number_integer() || value.get<std::int64_t>() <= 0 ||
                    value.get<std::uint64_t>() > 0xffffffffu)
                    throw ProtocolError("invalid-message", "Invalid artwork request identity");
                requestId = value.get<std::uint32_t>();
            }
            std::optional<std::string> sourceId;
            if (message.contains("sourceId")) {
                if (!message.at("sourceId").is_string()) throw ProtocolError("invalid-message", "Invalid artwork source");
                sourceId = message.at("sourceId").get<std::string>();
                if (sourceId->empty() || sourceId->size() > 256) throw ProtocolError("invalid-message", "Invalid artwork source");
            }
            return {type, GetAppArtworkRequest{appId, requestId, sourceId}};
        }
        if (type == "stop-session") {
            return {type, StopSessionRequest{}};
        }
        if (type == "stop-host-session") {
            return {type, StopHostSessionRequest{}};
        }
        if (type == "start-session"||type=="resume-session") {
            if (!message.at("appId").is_string()) {
                throw ProtocolError("invalid-message", "appId must be a string");
            }
            const auto appId = message.at("appId").get<std::string>();
            if (appId.empty()) {
                throw ProtocolError("invalid-message", "appId must not be empty");
            }
            if(type=="resume-session")return {type,ResumeSessionRequest{appId,parseSettings(message)}};
            return {type, StartSessionRequest{appId, parseSettings(message)}};
        }
        if (type == "switch-session") {
            if (!message.at("appId").is_string()) {
                throw ProtocolError("invalid-message", "appId must be a string");
            }
            const auto appId = message.at("appId").get<std::string>();
            if (appId.empty()) {
                throw ProtocolError("invalid-message", "appId must not be empty");
            }
            return {type, SwitchSessionRequest{appId, parseSettings(message)}};
        }
        if (type == "answer") {
            return {type,
                    AnswerMessage{sessionId(message),
                                  message.at("sdp").get<std::string>()}};
        }
        if (type == "candidate") {
            return {type,
                    CandidateMessage{sessionId(message),
                                     message.at("candidate").get<std::string>(),
                                     message.at("mid").get<std::string>()}};
        }
        throw ProtocolError("unsupported-message", "Unsupported message type: " + type);
    } catch (const ProtocolError&) {
        throw;
    } catch (const std::exception&) {
        throw ProtocolError("invalid-message", "Message fields are invalid");
    }
}

Json makeGatewayStatus(const GatewayStatus& status)
{
    auto message = envelope("gateway-status");
    message["deviceKind"] = "pc";
    message.update({{"gatewayName", status.gatewayName},
                    {"sunshineDetected", status.sunshineDetected},
                    {"sunshinePaired", status.sunshinePaired},
                    {"sessionActive", status.sessionActive}});
    if (status.runningAppId) {
        message["runningAppId"] = *status.runningAppId;
    }
    if (status.hostMac) {
        message["hostMac"] = *status.hostMac;
    }
    return message;
}

Json makeCapabilities()
{
    auto message = envelope("capabilities");
    message["videoModes"] = Json::array();
    message["resolutions"] = Json::array();
    for (const auto& mode : SupportedVideoModes) {
        message["videoModes"].push_back(videoModeJson(mode));
        if (mode.fps == 60) message["resolutions"].push_back({
            {"width", mode.width},
            {"height", mode.height},
            {"experimental", mode.experimental},
        });
    }
    message.update({
        {"artworkTransfer", "chunks-v1"},
        {"frameRates", {30, 60}},
        {"codecs", {"h264", "hevc", "av1"}},
        {"hdr", true},
        {"audio", "stereo"},
        {"audioChannels", {2, 6, 8}},
        {"audioNegotiation", "opus-multiopus-v1"},
        {"bitrateRangeKbps", {{"min", 500}, {"max", 200000}}},
        {"fullRange", true},
        {"playHostAudio", true},
        {"optimizeGames", true},
        {"audioSampleRate", 48000},
        {"bitratesKbps", SupportedBitratesKbps},
        {"defaults",
         {{"720p60", 12000},
          {"1080p60", 20000},
          {"1440p60", 50000},
          {"2160p60", 80000}}},
    });
    return message;
}

Json makeApps(const std::vector<Application>& applications, std::string_view sourceId)
{
    auto message = envelope("apps");
    if (!sourceId.empty()) message["sourceId"] = sourceId;
    message["apps"] = Json::array();
    for (const auto& application : applications) {
        message["apps"].push_back({{"id", application.id},
                                   {"title", application.title},
                                   {"artworkAvailable", application.artworkAvailable},
                                   {"running", application.running}});
    }
    return message;
}

Json makeAppArtwork(std::string_view appId,
                    bool available,
                    std::string_view mimeType,
                    std::string_view base64Data)
{
    auto message = envelope("app-artwork");
    message.update({{"appId", appId}, {"available", available}});
    if (available) {
        message.update({{"mimeType", mimeType}, {"data", base64Data}});
    }
    return message;
}

Json makeSessionStatus(std::string_view state,
                       std::optional<std::uint64_t> sessionIdValue,
                       std::optional<StreamSettings> settings,
                       std::optional<std::string> detail)
{
    auto message = envelope("session-status");
    message["state"] = state;
    if (sessionIdValue) {
        message["sessionId"] = *sessionIdValue;
    }
    if (settings) {
        message.update(settingsJson(*settings));
    }
    if (detail) {
        message["message"] = *detail;
    }
    return message;
}

Json makeHostSessionStatus(std::string_view state,
                           std::optional<std::string> runningAppId,
                           std::optional<std::string> targetAppId,
                           std::optional<std::string> detail)
{
    auto message = envelope("host-session-status");
    message["state"] = state;
    if (runningAppId) {
        message["runningAppId"] = *runningAppId;
    }
    if (targetAppId) {
        message["targetAppId"] = *targetAppId;
    }
    if (detail) {
        message["message"] = *detail;
    }
    return message;
}

Json makeConnectionStatus(bool poor)
{
    auto message = envelope("connection-status");
    message["state"] = poor ? "poor" : "okay";
    return message;
}

Json makeHostStats(std::uint32_t frames, double processingMeanMs, double processingMaxMs)
{
    const auto tenth = [](double value) { return std::round(value * 10.0) / 10.0; };
    auto message = envelope("host-stats");
    message["frames"] = frames;
    message["processingMeanMs"] = tenth(processingMeanMs);
    message["processingMaxMs"] = tenth(processingMaxMs);
    return message;
}

Json makeMediaFacts(bool playoutDelayNegotiated, std::string_view networkPriority)
{
    auto message = envelope("media-facts");
    message["playoutDelayNegotiated"] = playoutDelayNegotiated;
    message["networkPriority"] = (networkPriority == "marked" || networkPriority == "refused")
        ? std::string(networkPriority) : std::string("not-applied");
    return message;
}

Json makeAuthenticationRequired(std::string_view fingerprint, std::string_view hostName)
{
    auto message = envelope("authentication-required");
    message.update({{"transport", "lan-ws"}, {"fingerprint", fingerprint}, {"deviceKind", "pc"}});
    // The name is shown on the TV's card: at most 96 bytes and no control characters, or it is left out.
    const bool usable = !hostName.empty() && hostName.size() <= 96
        && std::none_of(hostName.begin(), hostName.end(), [](unsigned char c) { return c < 32 || c == 127; });
    if (usable) message["name"] = hostName;
    return message;
}

Json makeError(std::string_view requestType,
               std::string_view code,
               std::string_view detail)
{
    auto message = envelope("error");
    message.update({{"requestType", requestType}, {"code", code}, {"message", detail}});
    return message;
}

Json makeOffer(std::uint64_t sessionIdValue, std::string_view sdp)
{
    auto message = envelope("offer");
    message.update({{"sessionId", sessionIdValue}, {"sdp", sdp}});
    return message;
}

Json makeCandidate(std::uint64_t sessionIdValue,
                   std::string_view candidate,
                   std::string_view mid)
{
    auto message = envelope("candidate");
    message.update({{"sessionId", sessionIdValue}, {"candidate", candidate}, {"mid", mid}});
    return message;
}

} // namespace gateway::protocol
