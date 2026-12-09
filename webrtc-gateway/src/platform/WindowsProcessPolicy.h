#pragma once

#include "platform/StreamingProcessPolicy.h"

namespace gateway::platform {

// Windows implementation of the streaming process policy's operating-system surface.
class WindowsProcessPolicyApi final : public ProcessPolicyApi {
public:
    std::optional<ProcessPriority> priority() override;
    bool setPriority(ProcessPriority priority) override;
    bool setThrottlingOptOut(bool optOut) override;
    bool setHighResolutionTimer(bool enabled) override;
};

} // namespace gateway::platform
