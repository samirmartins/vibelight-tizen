#pragma once

#include "platform/NetworkPriority.h"

namespace gateway::platform {

// qWAVE (qwave.dll) implementation of the network priority surface. The library is loaded on first use so a
// system without the QoS service only logs a refusal. A flow of type AudioVideo is requested: the system marks
// it (DSCP 0x28, 802.1p 5, the Wi-Fi video access category) without administrator rights; fixing another DSCP
// value would need them and is not attempted.
class WindowsNetworkPriorityApi final : public NetworkPriorityApi {
public:
    ~WindowsNetworkPriorityApi() override;
    bool addFlow(std::uintptr_t socket, const FlowDestination& destination, const void* native) override;
    void removeFlows() override;

private:
    bool load();
    void* library_ = nullptr;
    void* handle_ = nullptr;
    void* create_ = nullptr;
    void* close_ = nullptr;
    void* add_ = nullptr;
    bool loadFailed_ = false;
};

// The process-wide marker that the UDP send hook consults. It lives for the whole process on purpose: the hook
// runs on library threads that can outlive any owner. Logging goes through the gateway's logger.
NetworkPriority& windowsNetworkPriority();
void setWindowsNetworkPriorityLogger(NetworkPriority::Logger logger);

} // namespace gateway::platform
