#pragma once

#include <atomic>
#include <chrono>
#include <cstdint>
#include <condition_variable>
#include <mutex>

namespace gateway {

// Wall-clock seconds for the labels and the stream card shown in the gateway window.
inline std::int64_t unixNow()
{
    return std::chrono::duration_cast<std::chrono::seconds>(std::chrono::system_clock::now().time_since_epoch()).count();
}

class GatewayShutdownSignal {
public:
    void request() noexcept;
    bool requested() const noexcept;
    void wait();
    bool waitFor(std::chrono::milliseconds timeout);

private:
    std::atomic<bool> requested_ = false;
    std::mutex mutex_;
    std::condition_variable condition_;
};

} // namespace gateway
