// The streaming process policy against an injected operating-system surface.
#include "platform/StreamingProcessPolicy.h"

#include <iostream>
#include <stdexcept>
#include <string>
#include <vector>

namespace {
using gateway::platform::ProcessPriority;

void require(bool condition, const std::string& message)
{
    if (!condition) throw std::runtime_error(message);
}

class FakeApi final : public gateway::platform::ProcessPolicyApi {
public:
    std::optional<ProcessPriority> priority() override { return priorityReadable ? std::optional<ProcessPriority>(current) : std::nullopt; }
    bool setPriority(ProcessPriority value) override
    {
        ++priorityCalls;
        if (!allowPriority) return false;
        current = value;
        return true;
    }
    bool setThrottlingOptOut(bool optOut) override
    {
        ++throttlingCalls;
        if (!allowThrottling) return false;
        throttlingOptOut = optOut;
        return true;
    }
    bool setHighResolutionTimer(bool enabled) override
    {
        ++timerCalls;
        if (!allowTimer) return false;
        timerRequests += enabled ? 1 : -1;
        return true;
    }

    ProcessPriority current = ProcessPriority::Normal;
    bool throttlingOptOut = false;
    int timerRequests = 0;
    int priorityCalls = 0, throttlingCalls = 0, timerCalls = 0;
    bool priorityReadable = true, allowPriority = true, allowThrottling = true, allowTimer = true;
};
}

int main()
{
    try {
        using gateway::platform::StreamingProcessPolicy;

        // A session raises the gateway above ordinary game/background work, opts out of
        // power and timer throttling, requests a 1 ms timer, and restores all of it.
        FakeApi api;
        std::vector<std::string> logs;
        StreamingProcessPolicy policy(api, [&](const std::string& line) { logs.push_back(line); });
        {
            auto session = policy.acquire();
            require(api.current == ProcessPriority::AboveNormal, "Priority was not raised above normal");
            require(api.throttlingOptOut, "Power/timer throttling was not disabled during the session");
            require(api.timerRequests == 1, "A 1 ms timer period was not requested");
            require(!logs.empty(), "Applied policy was not reported");
        }
        require(api.current == ProcessPriority::Normal, "Original priority was not restored");
        require(!api.throttlingOptOut, "Throttling control was not returned to the system");
        require(api.timerRequests == 0, "The timer request was not released exactly once");

        // Overlapping sessions apply once and restore only after the last one ends.
        {
            auto first = policy.acquire();
            const auto calls = api.priorityCalls + api.throttlingCalls + api.timerCalls;
            auto second = policy.acquire();
            require(calls == api.priorityCalls + api.throttlingCalls + api.timerCalls,
                    "An overlapping session re-applied the policy");
            { auto ended = std::move(first); }
            require(api.current == ProcessPriority::AboveNormal && api.throttlingOptOut && api.timerRequests == 1,
                    "The policy was restored while a session was still active");
        }
        require(api.current == ProcessPriority::Normal && !api.throttlingOptOut && api.timerRequests == 0,
                "The policy was not restored after the last overlapping session");
        { auto again = policy.acquire(); require(api.current == ProcessPriority::AboveNormal, "A later session was not applied"); }
        require(api.current == ProcessPriority::Normal, "A later session was not restored");

        // A process that already runs higher is never lowered, and keeps its class.
        FakeApi high;
        high.current = ProcessPriority::High;
        StreamingProcessPolicy highPolicy(high);
        { auto session = highPolicy.acquire(); require(high.current == ProcessPriority::High && high.priorityCalls == 0,
                                                       "A higher priority class was changed"); }
        require(high.current == ProcessPriority::High && high.priorityCalls == 0, "A higher class was touched on restore");
        require(high.throttlingOptOut == false && high.timerRequests == 0, "Throttling/timer were not restored");

        // Every change is independent: a refused call neither fails the session nor
        // causes a restore of something that was never applied.
        FakeApi refused;
        refused.allowPriority = false;
        StreamingProcessPolicy refusedPolicy(refused);
        {
            auto session = refusedPolicy.acquire();
            require(refused.throttlingOptOut && refused.timerRequests == 1, "A refused priority change blocked the rest");
        }
        require(refused.priorityCalls == 1 && !refused.throttlingOptOut && refused.timerRequests == 0,
                "Restore touched a priority that was never changed or leaked another setting");
        FakeApi noThrottling;
        noThrottling.allowThrottling = false;
        StreamingProcessPolicy noThrottlingPolicy(noThrottling);
        { auto session = noThrottlingPolicy.acquire(); require(noThrottling.current == ProcessPriority::AboveNormal && noThrottling.timerRequests == 1,
                                                                "A refused throttling change blocked the rest"); }
        require(noThrottling.throttlingCalls == 1 && noThrottling.current == ProcessPriority::Normal && noThrottling.timerRequests == 0,
                "Restore undid a throttling opt-out that was never applied");
        FakeApi noTimer;
        noTimer.allowTimer = false;
        StreamingProcessPolicy noTimerPolicy(noTimer);
        { auto session = noTimerPolicy.acquire(); require(noTimer.current == ProcessPriority::AboveNormal && noTimer.throttlingOptOut, "A refused timer request blocked the rest"); }
        require(noTimer.timerCalls == 1 && !noTimer.throttlingOptOut, "Restore released a timer request that was never made");
        FakeApi unreadable;
        unreadable.priorityReadable = false;
        StreamingProcessPolicy unreadablePolicy(unreadable);
        { auto session = unreadablePolicy.acquire(); require(unreadable.priorityCalls == 0 && unreadable.throttlingOptOut, "An unreadable priority was overwritten blindly"); }

        // The Windows PROCESS_POWER_THROTTLING_STATE masks: opt out of execution-speed and
        // timer-resolution throttling (control bits set, state bits clear); zero restores the system default.
        static_assert(gateway::platform::powerThrottlingMasks(true).control == 0x5);
        static_assert(gateway::platform::powerThrottlingMasks(true).state == 0);
        static_assert(gateway::platform::powerThrottlingMasks(false).control == 0);
        static_assert(gateway::platform::powerThrottlingMasks(false).state == 0);

        std::cout << "Streaming process policy tests passed\n";
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "Streaming process policy test failed: " << error.what() << '\n';
        return 1;
    }
}
