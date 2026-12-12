#pragma once

// The pieces of the gateway that belong to the operating system's desktop, under one name for the code that uses them:
// the window that asks whether to authorize a TV, the discovery responder of an open pairing, the startup settings
// and the program's own path.
#ifdef _WIN32
#include "gateway/WindowsGatewayDiscovery.h"
#include "gateway/WindowsStartupSettings.h"
#include "gateway/WindowsTvApproval.h"
namespace gateway {
using TvApproval = WindowsTvApproval;
using GatewayDiscovery = WindowsGatewayDiscovery;
using StartupSettings = WindowsStartupSettings;
inline std::filesystem::path currentExecutablePath() { return currentWindowsExecutable(); }
}
#else
#include "gateway/LinuxGatewayDiscovery.h"
#include "gateway/LinuxStartupSettings.h"
#include "gateway/LinuxTvApproval.h"
namespace gateway {
using TvApproval = LinuxTvApproval;
using GatewayDiscovery = LinuxGatewayDiscovery;
using StartupSettings = LinuxStartupSettings;
inline std::filesystem::path currentExecutablePath() { return currentExecutable(); }
}
#endif
