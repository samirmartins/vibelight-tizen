#pragma once

#include <nlohmann/json.hpp>

#include <cstdint>
#include <filesystem>
#include <string>

namespace gateway {

// What the gateway window remembers that is not a Windows startup option: its language and the check for a
// newer release (on by default, once a day, public release data only; nothing is requested while it is off).
struct UiPreferences {
    std::string language = "auto"; // auto, en, pt-BR or es
    bool checkUpdates = true;
    std::int64_t lastUpdateCheck = 0; // Unix seconds of the last finished check
    std::string latestVersion;        // the newer release that check found, if any
    std::string theme = "prism";      // prism, emerald, midnight or classic
    std::uint16_t gatewayPort = 8000; // 1..65535
    bool operator==(const UiPreferences&) const = default;
};

bool validUiLanguage(const std::string& language);
bool validUiTheme(const std::string& theme);
bool validGatewayPort(std::int64_t port);
UiPreferences decodeUiPreferences(const nlohmann::json& value);
nlohmann::json encodeUiPreferences(const UiPreferences& value);
// A missing or damaged file gives the defaults; the window never stops on it.
UiPreferences loadUiPreferences(const std::filesystem::path& file);
void saveUiPreferences(const std::filesystem::path& file, const UiPreferences& value);

} // namespace gateway
