#pragma once

#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <utility>

namespace gateway::platform {

// Declared in increasing scheduling order; comparisons rely on it.
enum class ProcessPriority { Idle, BelowNormal, Normal, AboveNormal, High, Realtime };

// The operating-system surface the streaming policy changes. It is injected so
// the policy can be tested without Windows; WindowsProcessPolicyApi implements it.
class ProcessPolicyApi {
public:
    virtual ~ProcessPolicyApi() = default;
    virtual std::optional<ProcessPriority> priority() = 0;
    virtual bool setPriority(ProcessPriority priority) = 0;
    // true: opt this process out of power (EcoQoS) and timer-resolution throttling
    // while it is a background process; false: hand control back to the system.
    virtual bool setThrottlingOptOut(bool optOut) = 0;
    // true: request a 1 ms system timer period; false: release one earlier request.
    virtual bool setHighResolutionTimer(bool enabled) = 0;
};

// PROCESS_POWER_THROTTLING_STATE masks for the opt-out (execution speed + timer
// resolution) or for returning to system-managed throttling (both zero).
struct PowerThrottlingMasks {
    unsigned long control;
    unsigned long state;
};
constexpr PowerThrottlingMasks powerThrottlingMasks(bool optOut)
{
    constexpr unsigned long executionSpeed = 0x1;
    constexpr unsigned long ignoreTimerResolution = 0x4;
    return {optOut ? (executionSpeed | ignoreTimerResolution) : 0UL, 0UL};
}

// While a media session is active the gateway forwards video, audio and input
// beside a game at full load. This keeps the process out of Windows' background
// throttling for that time and restores the original state afterwards. It is
// reference-counted so overlapping sessions never restore early. Every change is
// best effort and independent: a refused call never fails the session.
// Prior art: Sunshine streaming_will_start/stop, src/platform/windows/misc.cpp
// (LizardByte/Sunshine aed346b, GPL-3.0): HIGH priority class, 0.5 ms timer period
// (NtSetTimerResolution, timeBeginPeriod(1) fallback), restored when streaming stops.
// Only the idea is reused; no source is copied. Sunshine does not touch process power
// throttling (EcoQoS/timer-resolution opt-out), which is added here for a background
// process that sits beside a foreground game.
class StreamingProcessPolicy {
public:
    using Logger = std::function<void(const std::string&)>;

    class Lease {
    public:
        Lease() = default;
        Lease(Lease&& other) noexcept : owner_(std::exchange(other.owner_, nullptr)) {}
        Lease& operator=(Lease&& other) noexcept
        {
            if (this != &other) {
                reset();
                owner_ = std::exchange(other.owner_, nullptr);
            }
            return *this;
        }
        Lease(const Lease&) = delete;
        Lease& operator=(const Lease&) = delete;
        ~Lease() { reset(); }

    private:
        friend class StreamingProcessPolicy;
        explicit Lease(StreamingProcessPolicy* owner) : owner_(owner) {}
        void reset()
        {
            if (auto* owner = std::exchange(owner_, nullptr)) owner->release();
        }
        StreamingProcessPolicy* owner_ = nullptr;
    };

    explicit StreamingProcessPolicy(ProcessPolicyApi& api, Logger logger = {});

    [[nodiscard]] Lease acquire();

private:
    void release();

    ProcessPolicyApi& api_;
    Logger logger_;
    std::mutex mutex_;
    int leases_ = 0;
    std::optional<ProcessPriority> originalPriority_;
    bool throttlingOptedOut_ = false;
    bool timerRaised_ = false;
};

} // namespace gateway::platform
