#include "moonlight/MoonlightVideoProfile.h"

#include <Limelight.h>

#include <stdexcept>

namespace gateway::moonlight {

MoonlightVideoProfile moonlightVideoProfile(const StreamSettings& settings)
{
    if (const auto error = validateStreamSettings(settings)) {
        throw std::invalid_argument(*error);
    }
    const int range = settings.fullRange ? COLOR_RANGE_FULL : COLOR_RANGE_LIMITED;

    if (settings.codec == VideoCodec::H264) {
        return {
            VIDEO_FORMAT_H264,
            COLORSPACE_REC_709,
            range,
            8,
            false,
            "H.264 High 8-bit",
        };
    }
    if (settings.codec == VideoCodec::AV1) {
        return {settings.hdr ? VIDEO_FORMAT_AV1_MAIN10 : VIDEO_FORMAT_AV1_MAIN8,
                settings.hdr ? COLORSPACE_REC_2020 : COLORSPACE_REC_709, range,
                settings.hdr ? 10 : 8, settings.hdr, settings.hdr ? "AV1 Main10" : "AV1 Main 8-bit"};
    }
    if (settings.hdr) {
        return {
            VIDEO_FORMAT_H265_MAIN10,
            COLORSPACE_REC_2020,
            range,
            10,
            true,
            "HEVC Main10",
        };
    }
    return {
        VIDEO_FORMAT_H265,
        COLORSPACE_REC_709,
        range,
        8,
        false,
        "HEVC Main 8-bit",
    };
}

StreamSettings settingsForHostCodecs(StreamSettings settings, int serverCodecModeSupport)
{
    if (settings.codec == VideoCodec::HEVC && !settings.hdr && serverCodecModeSupport != 0
        && (serverCodecModeSupport & SCM_HEVC) == 0) {
        settings.codec = VideoCodec::H264;
    }
    return settings;
}

} // namespace gateway::moonlight
