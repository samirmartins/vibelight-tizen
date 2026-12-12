#include "platform/PlatformPolicy.h"

#include "platform/LinuxProcessPolicy.h"

#include <cerrno>
#include <mutex>
#include <sys/prctl.h>
#include <sys/resource.h>

namespace gateway::platform {
namespace {
// Linux has a nice value (-20 .. 19) where Windows has priority classes.
int niceFor(ProcessPriority priority)
{
    switch (priority) {
    case ProcessPriority::Idle: return 19;
    case ProcessPriority::BelowNormal: return 10;
    case ProcessPriority::Normal: return 0;
    case ProcessPriority::AboveNormal: return -5;
    case ProcessPriority::High: return -10;
    case ProcessPriority::Realtime: return -20;
    }
    return 0;
}

class LinuxProcessPolicyApi final : public ProcessPolicyApi {
public:
    std::optional<ProcessPriority> priority() override
    {
        errno = 0;
        const int nice = getpriority(PRIO_PROCESS, 0);
        if (nice == -1 && errno != 0) return std::nullopt;
        if (nice >= 15) return ProcessPriority::Idle;
        if (nice >= 5) return ProcessPriority::BelowNormal;
        if (nice > -3) return ProcessPriority::Normal;
        if (nice > -8) return ProcessPriority::AboveNormal;
        if (nice > -15) return ProcessPriority::High;
        return ProcessPriority::Realtime;
    }
    // Raising the priority needs CAP_SYS_NICE or an RLIMIT_NICE allowance; without it the call is refused and the session
    // goes on at the normal priority.
    bool setPriority(ProcessPriority priority) override { return setpriority(PRIO_PROCESS, 0, niceFor(priority)) == 0; }
    // There is no background power throttling to opt out of for a normal process.
    bool setThrottlingOptOut(bool) override { return true; }
    // The smallest timer slack the kernel allows (1 ns) while a stream runs, the default (50 us) afterwards.
    bool setHighResolutionTimer(bool enabled) override
    {
        if (enabled) {
            if (previousSlack_ <= 0) previousSlack_ = prctl(PR_GET_TIMERSLACK, 0, 0, 0, 0);
            return prctl(PR_SET_TIMERSLACK, 1UL, 0, 0, 0) == 0;
        }
        return prctl(PR_SET_TIMERSLACK, previousSlack_ > 0 ? static_cast<unsigned long>(previousSlack_) : 0UL, 0, 0, 0) == 0;
    }

private:
    long previousSlack_ = 0;
};

// DSCP and the socket priority are requested with the options of the socket itself; no flow service is involved.
class LinuxNetworkPriorityApi final : public NetworkPriorityApi {
public:
    bool addFlow(std::uintptr_t socket, const FlowDestination&, const void*) override
    {
        return ::platform::applyLinuxMediaQoS(static_cast<int>(socket));
    }
    void removeFlows() override {}
};

std::mutex& loggerMutex() { static std::mutex mutex; return mutex; }
NetworkPriority::Logger& loggerSlot() { static NetworkPriority::Logger logger; return logger; }
}

std::unique_ptr<ProcessPolicyApi> makeProcessPolicyApi() { return std::make_unique<LinuxProcessPolicyApi>(); }

NetworkPriority& streamNetworkPriority()
{
    static LinuxNetworkPriorityApi* api = new LinuxNetworkPriorityApi();
    static NetworkPriority* priority = new NetworkPriority(*api, [](const std::string& message) {
        const std::lock_guard lock(loggerMutex());
        if (loggerSlot()) loggerSlot()(message);
    });
    return *priority;
}

void setStreamNetworkPriorityLogger(NetworkPriority::Logger logger)
{
    const std::lock_guard lock(loggerMutex());
    loggerSlot() = std::move(logger);
}

} // namespace gateway::platform
