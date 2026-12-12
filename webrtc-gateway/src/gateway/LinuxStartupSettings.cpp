#include "gateway/LinuxStartupSettings.h"
#include "gateway/PrivateRuntimeFile.h"

#include <openssl/evp.h>
#include <nlohmann/json.hpp>
#include <unistd.h>

#include <cstdlib>
#include <fstream>
#include <stdexcept>

namespace gateway {
namespace {
std::string quoteDesktopArgument(const std::string& argument)
{
    // The Exec key of a desktop entry: double quotes around, backslash before quote, backtick, dollar and backslash.
    std::string result = "\"";
    for (const char c : argument) {
        if (c == '"' || c == '`' || c == '$' || c == '\\') result += '\\';
        if (c == '%') result += '%';
        result += c;
    }
    return result + '"';
}
}

std::filesystem::path currentExecutable()
{
    if (const char* appImage = std::getenv("APPIMAGE"); appImage && *appImage) return std::filesystem::path(appImage);
    std::error_code error;
    const auto path = std::filesystem::read_symlink("/proc/self/exe", error);
    if (error || !path.is_absolute()) throw std::runtime_error("Unable to locate this gateway executable");
    return path;
}

std::wstring LinuxStartupSettings::profileName(const std::filesystem::path& root)
{
    const auto normalized = std::filesystem::absolute(root).lexically_normal().string();
    unsigned char digest[32]{};
    unsigned size = 0;
    if (EVP_Digest(normalized.data(), normalized.size(), digest, &size, EVP_sha256(), nullptr) != 1 || size != 32)
        throw std::runtime_error("Unable to identify the local gateway profile");
    constexpr wchar_t hex[] = L"0123456789abcdef";
    std::wstring result = L"VibeLightWebRTC-";
    for (unsigned i = 0; i < 16; ++i) { result += hex[digest[i] >> 4]; result += hex[digest[i] & 15]; }
    return result;
}

LinuxStartupSettings::LinuxStartupSettings(std::filesystem::path root, std::filesystem::path executable)
    : root_(std::filesystem::absolute(root).lexically_normal()), executable_(std::move(executable)), valueName_(profileName(root_))
{
    if (!executable_.is_absolute()) throw std::invalid_argument("An absolute gateway executable path is required");
}

std::filesystem::path LinuxStartupSettings::autostartFile() const
{
    const char* config = std::getenv("XDG_CONFIG_HOME");
    const char* home = std::getenv("HOME");
    const std::filesystem::path base = config && *config ? std::filesystem::path(config) : std::filesystem::path(home ? home : "/tmp") / ".config";
    std::string name(valueName_.begin(), valueName_.end());
    return base / "autostart" / (name + ".desktop");
}

WindowsStartupPreferences LinuxStartupSettings::load() const
{
    const auto contents = readPrivateRuntimeFile(root_ / "startup.private");
    if (!contents) return {false, false, false};
    try {
        if (contents->size() > 512) throw std::runtime_error("Oversized settings");
        return decodeStartupPreferences(nlohmann::json::parse(*contents));
    } catch (...) { throw std::runtime_error("Saved options are invalid; private files were preserved"); }
}

bool LinuxStartupSettings::registered() const { return std::filesystem::exists(autostartFile()); }

void LinuxStartupSettings::save(const WindowsStartupPreferences& preferences) const
{
    (void)load(); // Never overwrite corrupt or redirected storage.
    const auto entry = autostartFile();
    if (preferences.startWithWindows) {
        std::error_code error;
        std::filesystem::create_directories(entry.parent_path(), error);
        std::ofstream out(entry, std::ios::trunc);
        out << "[Desktop Entry]\nType=Application\nName=VibeLight Gateway\nTerminal=false\n"
            << "Exec=" << quoteDesktopArgument(executable_.string()) << " --manage --startup "
            << quoteDesktopArgument("--data-dir=" + root_.string()) << "\n";
        if (!out) throw std::runtime_error("Startup could not be changed");
    } else {
        std::error_code error;
        std::filesystem::remove(entry, error);
    }
    writePrivateRuntimeFile(root_ / "startup.private", encodeStartupPreferences(preferences).dump());
}
}
