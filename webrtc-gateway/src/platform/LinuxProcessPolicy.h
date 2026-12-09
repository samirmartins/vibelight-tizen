#pragma once

namespace platform {

// Linux streaming process policy: 1 ms timer slack + best-effort priority boost without requiring root.
class LinuxProcessPolicyScope {
public:
    LinuxProcessPolicyScope();
    ~LinuxProcessPolicyScope();
    LinuxProcessPolicyScope(const LinuxProcessPolicyScope&) = delete;
    LinuxProcessPolicyScope& operator=(const LinuxProcessPolicyScope&) = delete;

    bool timerSlackApplied() const { return timerSlackApplied_; }
    bool priorityApplied() const { return priorityApplied_; }

private:
    bool timerSlackApplied_ = false;
    bool priorityApplied_ = false;
    long previousSlackNs_ = 0;
    int previousNice_ = 0;
};

// Linux media socket QoS: DSCP AudioVideo (CS5/EF) via IP_TOS + SO_PRIORITY without requiring root.
bool applyLinuxMediaQoS(int socketFd);

} // namespace platform
