#include "webrtc/SamsungSdp.h"
#include "media/OpusLayout.h"

#include <algorithm>
#include <charconv>
#include <vector>
#include <stdexcept>

namespace gateway {

namespace {
bool hasLine(std::string_view section, std::string_view line) {
    const auto position = section.find(line);
    return position != std::string_view::npos
        && (position == 0 || section.substr(position - 2, 2) == "\r\n")
        && (position + line.size() == section.size() || section.substr(position + line.size(), 2) == "\r\n");
}
std::string_view mediaSection(std::string_view sdp, std::string_view kind) {
    const std::string prefix = "m=" + std::string(kind) + " ";
    const auto begin = sdp.find(prefix);
    if (begin == std::string_view::npos || (begin && sdp.substr(begin - 2, 2) != "\r\n")) return {};
    const auto end = sdp.find("\r\nm=", begin + 1);
    return sdp.substr(begin, end == std::string_view::npos ? end : end - begin);
}
bool activePayload(std::string_view section, int payloadType) {
    const auto line = section.substr(0, section.find("\r\n"));
    const auto first = line.find(' ');
    if (first == std::string_view::npos || line.substr(first + 1).starts_with("0 ")
        || hasLine(section, "a=inactive")) return false;
    auto payloads = line;
    for (int i = 0; i < 3; ++i) {
        const auto separator = payloads.find(' ');
        if (separator == std::string_view::npos) return false;
        payloads.remove_prefix(separator + 1);
    }
    const auto wanted = std::to_string(payloadType);
    while (!payloads.empty()) {
        const auto separator = payloads.find(' ');
        if (payloads.substr(0, separator) == wanted) return true;
        if (separator == std::string_view::npos) break;
        payloads.remove_prefix(separator + 1);
    }
    return false;
}

std::string_view videoSection(std::string_view sdp)
{
    const auto begin = sdp.find("m=video ");
    if (begin == std::string_view::npos) {
        return {};
    }
    const auto end = sdp.find("\r\nm=", begin + 1);
    return sdp.substr(begin, end == std::string_view::npos ? end : end - begin);
}

std::optional<std::string_view> formatParameter(std::string_view section,
                                                int payloadType,
                                                std::string_view name)
{
    const auto prefix = "a=fmtp:" + std::to_string(payloadType) + " ";
    const auto position = section.find(prefix);
    if (position == std::string_view::npos || (position && section.substr(position - 2, 2) != "\r\n")
        || section.find(prefix, position + prefix.size()) != std::string_view::npos) {
        return std::nullopt;
    }
    const auto end = section.find("\r\n", position);
    auto parameters = section.substr(position + prefix.size(), end - position - prefix.size());
    std::optional<std::string_view> found;
    while (!parameters.empty()) {
        const auto separator = parameters.find(';');
        auto parameter = parameters.substr(0, separator);
        while (!parameter.empty() && parameter.front() == ' ') {
            parameter.remove_prefix(1);
        }
        while (!parameter.empty() && parameter.back() == ' ') {
            parameter.remove_suffix(1);
        }
        const auto equals = parameter.find('=');
        if (equals != std::string_view::npos && parameter.substr(0, equals) == name) {
            if (found) return std::nullopt;
            found = parameter.substr(equals + 1);
        }
        if (separator == std::string_view::npos) {
            break;
        }
        parameters.remove_prefix(separator + 1);
    }
    return found;
}

} // namespace

std::string samsungGameModeImageAttribute(const StreamSettings& settings,
                                          int payloadType)
{
    return "imageattr:" + std::to_string(payloadType) + " send [x=["
        + std::to_string(settings.width) + ":"
        + std::to_string(settings.width) + "],y=[" + std::to_string(settings.height)
        + ":" + std::to_string(settings.height) + "],fps=["
        + std::to_string(settings.fps) + ":" + std::to_string(settings.fps) + "]]";
}

std::string samsungGameModeSdpLine(const StreamSettings& settings, int payloadType)
{
    return "a=" + samsungGameModeImageAttribute(settings, payloadType);
}

bool hasValidSamsungGameModeImageAttribute(std::string_view sdp,
                                           const StreamSettings& settings,
                                           int payloadType)
{
    for (std::size_t index = 0; index < sdp.size(); ++index) {
        if ((sdp[index] == '\n' && (index == 0 || sdp[index - 1] != '\r'))
            || (sdp[index] == '\r'
                && (index + 1 == sdp.size() || sdp[index + 1] != '\n'))) {
            return false;
        }
    }

    const auto videoPosition = sdp.find("m=video ");
    if (videoPosition == std::string_view::npos) return false;
    const auto nextMediaPosition = sdp.find("\r\nm=", videoPosition + 1);
    const auto expected = samsungGameModeSdpLine(settings, payloadType);
    // Every video mode line is a whole line in the video section, carries the requested mode, and names its payload
    // type once; the one asked for must be among them.
    int found = 0;
    std::vector<std::string> seen;
    for (auto position = sdp.find("a=imageattr:"); position != std::string_view::npos;
         position = sdp.find("a=imageattr:", position + 1)) {
        if (position != 0 && sdp.substr(position - 2, 2) != "\r\n") return false;
        if (position < videoPosition
            || (nextMediaPosition != std::string_view::npos && position > nextMediaPosition)) return false;
        const auto end = sdp.find("\r\n", position);
        if (end == std::string_view::npos) return false;
        const auto line = sdp.substr(position, end - position);
        const auto digits = line.substr(12, line.find(' ') == std::string_view::npos ? 0 : line.find(' ') - 12);
        int other = 0;
        const auto parsed = std::from_chars(digits.data(), digits.data() + digits.size(), other);
        if (digits.empty() || parsed.ec != std::errc{} || parsed.ptr != digits.data() + digits.size()) return false;
        if (line != samsungGameModeSdpLine(settings, other)) return false;
        if (std::find(seen.begin(), seen.end(), std::string(digits)) != seen.end()) return false;
        seen.emplace_back(digits);
        if (line == expected) ++found;
    }
    return found == 1;
}

bool hasExpectedVideoCodec(std::string_view sdp,
                           VideoCodec codec,
                           int payloadType)
{
    const auto section = videoSection(sdp);
    if (section.empty()) {
        return false;
    }
    const auto expected = "a=rtpmap:" + std::to_string(payloadType) + " "
        + (codec == VideoCodec::HEVC ? "H265/90000" : codec == VideoCodec::AV1 ? "AV1/90000" : "H264/90000");
    if (codec == VideoCodec::AV1) {
        const auto profile = formatParameter(section, payloadType, "profile");
        if (profile && *profile != "0") return false;
    }
    return activePayload(section, payloadType) && hasLine(section, expected);
}

bool hasExpectedAudioLayout(std::string_view sdp, const StreamSettings& settings, int payloadType) {
    const auto section = mediaSection(sdp, "audio");
    if (!activePayload(section, payloadType)) return false;
    const auto prefix = "a=rtpmap:" + std::to_string(payloadType) + " ";
    if (settings.audioChannels == 2)
        return hasLine(section, prefix + "opus/48000/2")
            && formatParameter(section, payloadType, "stereo") == "1";
    const auto layout = opusLayout(settings);
    return hasLine(section, prefix + "multiopus/48000/" + std::to_string(layout.channels))
        && formatParameter(section, payloadType, "num_streams") == std::to_string(layout.streams)
        && formatParameter(section, payloadType, "coupled_streams") == std::to_string(layout.coupled)
        && formatParameter(section, payloadType, "channel_mapping") == layout.sdpMapping;
}

bool offersH264Fallback(const StreamSettings& settings) {
    return settings.codec == VideoCodec::H264 && settings.width != 3840;
}
// The levels WASM declares to the Samsung decoder (wasmplayer.cpp): 4.2 up to 1080p60, 5.1 at 1440p60; 4K keeps 5.1/5.2.
std::optional<std::string> h264FormatParameters(const StreamSettings& settings) {
    if (settings.codec != VideoCodec::H264) return std::nullopt;
    const char* level = settings.width == 3840 ? (settings.fps == 30 ? "640033" : "640034")
        : settings.width == 2560 ? "640033" : "64002a";
    return "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=" + std::string(level);
}
std::optional<std::string_view> h264SdpProfileLevelId(std::string_view sdp, int payloadType)
{
    const auto profile = formatParameter(videoSection(sdp), payloadType, "profile-level-id");
    if (!profile || profile->size() != 6
        || profile->find_first_not_of("0123456789abcdefABCDEF") != std::string_view::npos) {
        return std::nullopt;
    }
    return profile;
}

bool hasExpectedH264FormatParameters(std::string_view sdp, const StreamSettings& settings, int payloadType) {
    if (!h264FormatParameters(settings)) return true;
    const auto section = videoSection(sdp);
    const auto profile = h264SdpProfileLevelId(sdp, payloadType);
    // Below 4K any High answer will do (the TV states its own receive level); 4K needs the level of the stream.
    if (profile && settings.width != 3840)
        return profile->substr(0, 2) == "64" && formatParameter(section, payloadType, "packetization-mode") == "1";
    if (!profile || profile->substr(0, 4) != "6400") return false;
    int level = 0;
    const auto value = profile->substr(4);
    const auto parsed = std::from_chars(value.data(), value.data()+value.size(), level, 16);
    return parsed.ec == std::errc{} && parsed.ptr == value.data()+value.size()
        && level >= (settings.fps == 30 ? 51 : 52)
        && formatParameter(section, payloadType, "packetization-mode") == "1";
}

std::optional<std::string> hevcFormatParameters(const StreamSettings& settings)
{
    if (settings.codec != VideoCodec::HEVC || !settings.hdr) {
        return std::nullopt;
    }
    if (const auto error = validateStreamSettings(settings)) {
        throw std::invalid_argument(*error);
    }
    int levelId = 123;
    if (settings.width == 2560) {
        levelId = 150;
    } else if (settings.width == 3840) {
        levelId = 153;
    }
    return "profile-id=2;tier-flag=0;level-id=" + std::to_string(levelId);
}

bool hasExpectedHevcFormatParameters(std::string_view sdp,
                                     const StreamSettings& settings,
                                     int payloadType)
{
    if (!hevcFormatParameters(settings)) {
        return true;
    }
    const auto section = videoSection(sdp);
    if (section.empty()) {
        return false;
    }
    return formatParameter(section, payloadType, "profile-id") == "2"
        && formatParameter(section, payloadType, "tier-flag") == "0";
}

std::optional<int> hevcLevelId(std::string_view sdp, int payloadType)
{
    const auto value = formatParameter(videoSection(sdp), payloadType, "level-id");
    if (!value) {
        return std::nullopt;
    }
    int level = 0;
    const auto parsed = std::from_chars(
        value->data(), value->data() + value->size(), level);
    if (parsed.ec != std::errc{}
        || parsed.ptr != value->data() + value->size()) {
        return std::nullopt;
    }
    return level;
}

std::optional<int> videoExtensionId(std::string_view sdp, std::string_view uri)
{
    auto section = videoSection(sdp);
    while (!section.empty()) {
        const auto lineEnd = section.find("\r\n");
        const auto line = section.substr(0, lineEnd);
        constexpr std::string_view prefix = "a=extmap:";
        if (line.starts_with(prefix)) {
            auto value = line.substr(prefix.size());
            const auto separator = value.find(' ');
            if (separator != std::string_view::npos) {
                const auto idAndDirection = value.substr(0, separator);
                const auto slash = idAndDirection.find('/');
                const auto idText = idAndDirection.substr(0, slash);
                auto extension = value.substr(separator + 1);
                const auto attributes = extension.find(' ');
                extension = extension.substr(0, attributes);
                int id = 0;
                const auto parsed = std::from_chars(
                    idText.data(), idText.data() + idText.size(), id);
                if (parsed.ec == std::errc{}
                    && parsed.ptr == idText.data() + idText.size()
                    && extension == uri) {
                    return id;
                }
            }
        }
        if (lineEnd == std::string_view::npos) {
            break;
        }
        section.remove_prefix(lineEnd + 2);
    }
    return std::nullopt;
}

std::optional<int> negotiatedVideoPayloadType(std::string_view answer, const StreamSettings& settings)
{
    constexpr int primary = 96;
    if (hasExpectedVideoCodec(answer, settings.codec, primary)
        && hasExpectedH264FormatParameters(answer, settings, primary)
        && hasExpectedHevcFormatParameters(answer, settings, primary)) {
        return primary;
    }
    if (offersH264Fallback(settings) && hasExpectedVideoCodec(answer, VideoCodec::H264, H264FallbackPayloadType)
        && formatParameter(videoSection(answer), H264FallbackPayloadType, "packetization-mode") == "1") {
        return H264FallbackPayloadType;
    }
    return std::nullopt;
}

} // namespace gateway
