#pragma once
#include <atomic>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <mutex>
#include <string>
#include <thread>

namespace gateway {
// Foreground enrollment only, like the Windows gateway's approval window: the window exists only while a request is shown.
// It is built on the GTK main loop of the gateway window, whichever thread asks.
class LinuxTvApproval {
public:
    explicit LinuxTvApproval(const std::filesystem::path& certificate);
    ~LinuxTvApproval();
    void shutdown();
    // remainingMs: how long the pairing window stays open, shown as a countdown.
    bool show(std::string code, std::function<bool()> valid, std::function<std::uint64_t()> remainingMs,
              std::function<void()> ready, std::function<void(bool)> result);
    const std::string& fingerprint() const { return fingerprint_; }
private:
    std::string fingerprint_;
    std::mutex mutex_;
    std::thread thread_;
    std::atomic<bool> stop_{false}, finished_{true};
};
// The theme the approval window uses; the gateway window sets it whenever its own theme changes.
void setApprovalTheme(const std::string& themeId);
}
