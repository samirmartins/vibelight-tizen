#include "gateway/UiPreferences.h"

#include <filesystem>
#include <fstream>
#include <iostream>
#include <stdexcept>
#include <string>

namespace {
void require(bool value, const std::string& message) {
    if (!value) throw std::runtime_error(message);
}
}

int main() {
    using namespace gateway;
    try {
        const UiPreferences defaults;
        require(defaults.language == "auto" && defaults.checkUpdates && defaults.lastUpdateCheck == 0
                && defaults.latestVersion.empty() && defaults.theme == "prism" && defaults.gatewayPort == 8000,
                "Defaults: automatic language, update check on, prism theme, port 8000");
        UiPreferences value{"pt-BR", true, 1764100000, "5.0.2", "emerald", 8443};
        require(decodeUiPreferences(encodeUiPreferences(value)) == value, "Round trip");
        for (const char* bad : {
                 R"({"version":2,"language":"en","checkUpdates":false,"lastUpdateCheck":0,"latestVersion":""})",
                 R"({"version":1,"language":"fr","checkUpdates":false,"lastUpdateCheck":0,"latestVersion":""})",
                 R"({"version":1,"language":"en","checkUpdates":"yes","lastUpdateCheck":0,"latestVersion":""})",
                 R"({"version":1,"language":"en","checkUpdates":false,"lastUpdateCheck":-5,"latestVersion":""})",
                 R"({"version":1,"language":"en","checkUpdates":false,"lastUpdateCheck":0,"latestVersion":"1.0.0-beta"})",
                 R"({"version":1,"language":"en","checkUpdates":false,"lastUpdateCheck":0,"latestVersion":"","theme":"neon"})",
                 R"({"version":1,"language":"en","checkUpdates":false,"lastUpdateCheck":0,"latestVersion":"","gatewayPort":0})",
                 R"({"version":1,"language":"en","checkUpdates":false,"lastUpdateCheck":0,"latestVersion":"","gatewayPort":70000})",
                 R"({"version":1,"language":"en","checkUpdates":false,"lastUpdateCheck":0,"latestVersion":"","extra":1})",
                 R"([])"}) {
            bool rejected = false;
            try { decodeUiPreferences(nlohmann::json::parse(bad)); } catch (const std::invalid_argument&) { rejected = true; }
            require(rejected, std::string("Must be rejected: ") + bad);
        }
        const auto folder = std::filesystem::temp_directory_path() / "vibelight-ui-preferences-test";
        std::filesystem::remove_all(folder);
        std::filesystem::create_directories(folder);
        const auto file = folder / "ui-preferences.private";
        require(loadUiPreferences(file) == defaults, "A missing file gives the defaults");
        saveUiPreferences(file, value);
        require(loadUiPreferences(file) == value, "Saved preferences come back");
        { std::ofstream broken(file, std::ios::trunc); broken << "not json"; }
        require(loadUiPreferences(file) == defaults, "A damaged file gives the defaults");
        std::filesystem::remove_all(folder);
    } catch (const std::exception& error) {
        std::cerr << "UiPreferencesTest failed: " << error.what() << '\n';
        return 1;
    }
    std::cout << "UiPreferencesTest passed\n";
    return 0;
}
