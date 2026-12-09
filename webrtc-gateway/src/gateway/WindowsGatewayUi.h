#pragma once
#include "gateway/HostView.h"
#include <functional>
#include <cstdint>
#include <string>
#include <vector>
namespace gateway {
namespace hostui {
enum Control {Start=101,Stop,OpenTv,CloseTv,List,Revoke,Host,SaveHost,PairSunshine,TestSunshine,PairStatus,Devices,Status,Certificate,Pin,RecoverSetup,
    StartWithWindows,StartMinimized,SaveStartup,FinishSetup,Exit,Restore};
inline constexpr unsigned ShowWindowRequest=0x8003;
// The window's own controls (pages, steps, cards, TV rows) are numbered from 200 in WindowsGatewayUi.cpp.
enum Page {Overview=201,TvAccess,Settings};
}
struct HostUiOptions{HostView initial;std::wstring profileName;bool startSaved=false,startupLaunch=false;};
int runWindowsGatewayUi(HostOperation operation,const HostUiOptions& options);
}
