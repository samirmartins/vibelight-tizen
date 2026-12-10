#include "gateway/ReleaseCheck.h"

#include <array>
#include <regex>

namespace gateway {
namespace {
std::optional<std::array<long, 3>> version(const std::string& value)
{
    static const std::regex pattern(R"(^(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})$)");
    std::smatch match;
    if (!std::regex_match(value, match, pattern)) return std::nullopt;
    return std::array<long, 3>{std::stol(match[1]), std::stol(match[2]), std::stol(match[3])};
}
bool validIdentity(const ReleaseIdentity& identity)
{
    static const std::regex repository(R"(^[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$)");
    static const std::regex label(R"(^[A-Za-z0-9]{1,32}$)");
    return version(identity.installed) && std::regex_match(identity.repository, repository)
        && std::regex_match(identity.label, label);
}
std::string lower(std::string value)
{
    for (auto& character : value) if (character >= 'A' && character <= 'Z') character = static_cast<char>(character - 'A' + 'a');
    return value;
}
// A github.com URL inside this repository whose remaining path is exactly the given suffix.
bool ownUrl(const nlohmann::json& value, const ReleaseIdentity& identity, const std::string& suffix)
{
    if (!value.is_string()) return false;
    const auto url = value.get<std::string>();
    const std::string prefix = "https://github.com/" + identity.repository + "/";
    return url.size() > prefix.size() && lower(url.substr(0, prefix.size())) == lower(prefix)
        && url.substr(prefix.size()) == suffix;
}
}

std::string releaseEndpoint(const ReleaseIdentity& identity)
{
    return "https://api.github.com/repos/" + identity.repository + "/releases/latest";
}

std::optional<std::string> newerRelease(const ReleaseIdentity& identity, const nlohmann::json& latest)
{
    try {
        if (!validIdentity(identity) || !latest.is_object() || latest.value("draft", true) != false
            || latest.value("prerelease", true) != false || !latest.contains("tag_name") || !latest.at("tag_name").is_string())
            return std::nullopt;
        const auto tag = latest.at("tag_name").get<std::string>();
        if (tag.size() < 2 || tag[0] != 'v') return std::nullopt;
        const auto name = tag.substr(1);
        const auto found = version(name), installed = version(identity.installed);
        if (!found || !(*found > *installed) || !ownUrl(latest.value("html_url", nlohmann::json()), identity, "releases/tag/" + tag)
            || !latest.contains("assets") || !latest.at("assets").is_array() || latest.at("assets").size() > 128)
            return std::nullopt;
        const auto exe = "VibeLight-WebRTC-" + identity.label + "-" + name + ".exe";
        const auto unifiedExe = "VibeLight-Gateway-v" + name + "-x64.exe";
        for (const auto& asset : latest.at("assets")) {
            if (!asset.is_object() || asset.value("state", "") != "uploaded"
                || !asset.contains("size") || !asset.at("size").is_number_integer() || asset.at("size").get<long long>() <= 0)
                continue;
            const auto assetName = asset.value("name", "");
            if ((assetName == exe || assetName == unifiedExe)
                && ownUrl(asset.value("browser_download_url", nlohmann::json()), identity, "releases/download/" + tag + "/" + assetName))
                return name;
        }
    } catch (...) {
    }
    return std::nullopt;
}

} // namespace gateway
