#pragma once

#include "platform/NetworkPriority.h"
#include "platform/StreamingProcessPolicy.h"

#include <memory>

#ifdef _WIN32
#include "platform/WindowsNetworkPriority.h"
#include "platform/WindowsProcessPolicy.h"
#endif

namespace gateway::platform {

// What the streaming code asks of the operating system, the same call on Windows and on Linux.

#ifndef _WIN32
// The process policy's operating-system surface (priority, power throttling, timer resolution).
std::unique_ptr<ProcessPolicyApi> makeProcessPolicyApi();

// The process-wide marker that the UDP send hook consults, and where its messages go.
NetworkPriority& streamNetworkPriority();
void setStreamNetworkPriorityLogger(NetworkPriority::Logger logger);
#else
inline std::unique_ptr<ProcessPolicyApi> makeProcessPolicyApi() { return std::make_unique<WindowsProcessPolicyApi>(); }
inline NetworkPriority& streamNetworkPriority() { return windowsNetworkPriority(); }
inline void setStreamNetworkPriorityLogger(NetworkPriority::Logger logger) { setWindowsNetworkPriorityLogger(std::move(logger)); }
#endif

} // namespace gateway::platform
