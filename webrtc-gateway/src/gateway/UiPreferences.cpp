#include "gateway/UiPreferences.h"
#include "gateway/PrivateRuntimeFile.h"

#include <regex>
#include <stdexcept>

namespace gateway {
namespace {
bool validVersion(const std::string& value)
{
    static const std::regex pattern(R"(^(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})$)");
    return value.empty() || std::regex_match(value, pattern);
}
}

bool validUiLanguage(const std::string& language)
{
    return language == "auto" || language == "en" || language == "pt-BR" || language == "es";
}

bool validUiTheme(const std::string& theme)
{
    return theme == "prism" || theme == "emerald" || theme == "midnight" || theme == "classic";
}

bool validGatewayPort(std::int64_t port)
{
    return port >= 1 && port <= 65535;
}

UiPreferences decodeUiPreferences(const nlohmann::json& value)
{
    if (!value.is_object() || !value.contains("version") || value.at("version") != 1
        || !value.contains("language") || !value.at("language").is_string()
        || !value.contains("checkUpdates") || !value.at("checkUpdates").is_boolean()
        || !value.contains("lastUpdateCheck") || !value.at("lastUpdateCheck").is_number_integer()
        || !value.contains("latestVersion") || !value.at("latestVersion").is_string())
        throw std::invalid_argument("Invalid saved window preferences");
    std::size_t expectedKeys = 5;
    std::string theme = "prism";
    std::uint16_t port = 8000;
    if (value.contains("theme")) {
        if (!value.at("theme").is_string()) throw std::invalid_argument("Invalid saved window preferences");
        theme = value.at("theme").get<std::string>();
        expectedKeys++;
    }
    if (value.contains("gatewayPort")) {
        if (!value.at("gatewayPort").is_number_integer()) throw std::invalid_argument("Invalid saved window preferences");
        const auto rawPort = value.at("gatewayPort").get<std::int64_t>();
        if (!validGatewayPort(rawPort)) throw std::invalid_argument("Invalid saved window preferences");
        port = static_cast<std::uint16_t>(rawPort);
        expectedKeys++;
    }
    if (value.size() != expectedKeys)
        throw std::invalid_argument("Invalid saved window preferences");
    UiPreferences result{value.at("language").get<std::string>(), value.at("checkUpdates").get<bool>(),
        value.at("lastUpdateCheck").get<std::int64_t>(), value.at("latestVersion").get<std::string>(),
        theme, port};
    if (!validUiLanguage(result.language) || result.lastUpdateCheck < 0 || !validVersion(result.latestVersion)
        || !validUiTheme(result.theme) || !validGatewayPort(result.gatewayPort))
        throw std::invalid_argument("Invalid saved window preferences");
    return result;
}

nlohmann::json encodeUiPreferences(const UiPreferences& value)
{
    if (!validUiLanguage(value.language) || value.lastUpdateCheck < 0 || !validVersion(value.latestVersion)
        || !validUiTheme(value.theme) || !validGatewayPort(value.gatewayPort))
        throw std::invalid_argument("Invalid window preferences");
    return {{"version", 1}, {"language", value.language}, {"checkUpdates", value.checkUpdates},
        {"lastUpdateCheck", value.lastUpdateCheck}, {"latestVersion", value.latestVersion},
        {"theme", value.theme}, {"gatewayPort", value.gatewayPort}};
}

UiPreferences loadUiPreferences(const std::filesystem::path& file)
{
    try {
        const auto text = readPrivateRuntimeFile(file);
        if (!text || text->size() > 4096) return {};
        return decodeUiPreferences(nlohmann::json::parse(*text));
    } catch (...) {
        return {};
    }
}

void saveUiPreferences(const std::filesystem::path& file, const UiPreferences& value)
{
    writePrivateRuntimeFile(file, encodeUiPreferences(value).dump());
}

} // namespace gateway
