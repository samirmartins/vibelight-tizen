#pragma once

#include "session/StreamSettings.h"

#include <string_view>

namespace gateway::moonlight {

struct MoonlightVideoProfile {
    int videoFormat;
    int colorSpace;
    int colorRange;
    int bitDepth;
    bool hdr;
    std::string_view name;
};

MoonlightVideoProfile moonlightVideoProfile(const StreamSettings& settings);

// HEVC is the TV's default since 0.1.2. When Sunshine's codec list (ServerCodecModeSupport) is known and lacks HEVC, an
// SDR HEVC request starts in H.264 with every other setting unchanged; HDR keeps its own Main10 check.
StreamSettings settingsForHostCodecs(StreamSettings settings, int serverCodecModeSupport);

} // namespace gateway::moonlight
