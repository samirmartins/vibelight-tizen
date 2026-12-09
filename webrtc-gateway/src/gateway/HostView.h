#pragma once

#include "gateway/UiPreferences.h"

#include <cstdint>
#include <functional>
#include <optional>
#include <string>
#include <vector>

namespace gateway {

enum class HostAction{Start,Stop,OpenTv,CloseTv,List,Revoke,SaveHost,PairSunshine,TestSunshine,PairStatus,RecoverSetup,SaveStartup,FinishSetup,StartSaved,
    RenameTv,SaveWindowPreferences,Poll};

// The stream the gateway is serving right now.
struct StreamInfo {
    std::string tvId, game, codec;
    int width = 0, height = 0, fps = 0, bitrateKbps = 0;
    bool hdr = false;
    std::int64_t startedAt = 0; // Unix seconds
    bool operator==(const StreamInfo&) const = default;
};

// An authorized TV with the label the user gave it.
struct TvInfo {
    std::string id, name;
    std::int64_t pairedAt = 0, lastSeen = 0;
    bool operator==(const TvInfo&) const = default;
};

// Everything the gateway window shows; produced by the gateway, read by the window.
struct HostView{
    std::uint16_t gatewayPort=8000;
    bool running=false,startWithWindows=true,startMinimized=false,setupComplete=false,startupEditable=true;
    std::string status,fingerprint,pin,host,sunshineState,startupWarning;
    std::vector<std::string> devices;std::uint64_t pairingRemainingMs=0;
    std::string version;
    std::optional<bool> hostMacReported;
    std::optional<StreamInfo> stream;
    std::vector<TvInfo> tvs;
    UiPreferences preferences;
    std::string logFolder;
};

using HostOperation=std::function<HostView(HostAction,const std::string&)>;

} // namespace gateway
