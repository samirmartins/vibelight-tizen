#pragma once
#include "gateway/WindowsStartupPreferences.h"
#include <filesystem>
#include <string>

namespace gateway {
// The startup preferences of a data folder (start with the desktop session, start minimized, setup finished, port) and the
// per-user autostart entry. Never creates services, timers or scripts. Same use as the Windows gateway's startup settings.
class LinuxStartupSettings {
public:
    LinuxStartupSettings(std::filesystem::path root, std::filesystem::path executable);
    // A folder with nothing saved yet starts the gateway only when the user asks, unlike Windows' first run.
    WindowsStartupPreferences load() const;
    void save(const WindowsStartupPreferences& preferences) const;
    bool registered() const;
    const std::wstring& valueName() const { return valueName_; }
    const std::filesystem::path& root() const { return root_; }
    // Another running instance cannot be brought forward here: the second launch just stops.
    static bool showExisting(const std::filesystem::path&, bool) { return false; }
    static std::wstring profileName(const std::filesystem::path& root);
private:
    std::filesystem::path autostartFile() const;
    std::filesystem::path root_, executable_;
    std::wstring valueName_;
};
std::filesystem::path currentExecutable();
}
