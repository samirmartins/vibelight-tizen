#pragma once
#include "gateway/WindowsStartupPreferences.h"
#include <filesystem>
#include <optional>
#include <string>
#include <vector>

namespace gateway {
std::wstring quoteWindowsArgument(const std::wstring& argument);
std::filesystem::path currentWindowsExecutable();

// Per-user startup only. Never creates services, scheduled tasks or shell scripts.
class WindowsStartupSettings {
public:
    WindowsStartupSettings(std::filesystem::path root,std::filesystem::path executable);
    WindowsStartupPreferences load()const;
    void save(const WindowsStartupPreferences& preferences)const;
    bool registered()const;
    std::wstring command()const;
    const std::wstring& valueName()const{return valueName_;}
    const std::filesystem::path& root()const{return root_;}
    static bool showExisting(const std::filesystem::path& root,bool restore);
    static std::wstring profileName(const std::filesystem::path& root);
private:
    std::filesystem::path root_,executable_;
    std::wstring valueName_;
};
}
