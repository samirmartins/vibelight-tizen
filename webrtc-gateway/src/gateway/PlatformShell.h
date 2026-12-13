#pragma once

// The pieces of the gateway that belong to the operating system's desktop, under one name for the code that uses them:
// the window that asks whether to authorize a TV, the startup settings and the program's own path.
#ifdef _WIN32
#include "gateway/WindowsStartupSettings.h"
#include "gateway/WindowsTvApproval.h"
namespace gateway {
using TvApproval = WindowsTvApproval;
using StartupSettings = WindowsStartupSettings;
inline std::filesystem::path currentExecutablePath() { return currentWindowsExecutable(); }
}
#else
#include "gateway/LinuxStartupSettings.h"
#include "gateway/LinuxTvApproval.h"
namespace gateway {
using TvApproval = LinuxTvApproval;
using StartupSettings = LinuxStartupSettings;
inline std::filesystem::path currentExecutablePath() { return currentExecutable(); }
}
#endif
