#pragma once
#include <atomic>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <mutex>
#include <string>
#include <thread>

namespace gateway {
// Foreground enrollment only. No UI polling exists unless a request is displayed.
class WindowsTvApproval {
public:
    explicit WindowsTvApproval(const std::filesystem::path& certificate);
    ~WindowsTvApproval();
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
}
