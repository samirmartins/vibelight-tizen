#pragma once
#include "session/StreamSettings.h"
#include <array>
#include <string>

namespace gateway {
// Sunshine and Chromium's PCM channel layout use Windows/SMPTE speaker order.
// multiopus passes the explicit mapping to the decoder: do not insert an Ogg/
// Vorbis permutation into this RTP path. Encoded streams stay untouched.
struct OpusLayout {
    int channels;
    int streams;
    int coupled;
    std::array<unsigned char, 8> windowsMapping;
    std::string sdpMapping;
};
inline OpusLayout opusLayout(const StreamSettings& settings) {
    const int n = settings.audioChannels;
    if (n == 2) return {2, 1, 1, {0,1}, "0,1"};
    // This is the pinned moonlight-common-c high-quality selection threshold.
    // Actual RTSP parameters are checked in setupAudio before forwarding packets.
    const bool high = settings.bitrateKbps >= 15000;
    return {n, high ? n : n == 6 ? 4 : 5, high ? 0 : n == 6 ? 2 : 3,
            {0,1,2,3,4,5,6,7}, n == 6 ? "0,1,2,3,4,5" : "0,1,2,3,4,5,6,7"};
}
inline int opusPacketTimeMs(const StreamSettings& settings) {
    // The reference requests 10 ms stereo through CAPABILITY_SLOW_OPUS_DECODER.
    // Surround uses the host's negotiated duration; do not claim a fixed value.
    return settings.audioChannels == 2 ? 10 : 20;
}
inline std::string opusFormatParameters(const StreamSettings& settings) {
    if (settings.audioChannels == 2)
        return "maxaveragebitrate=128000;stereo=1;sprop-stereo=1;useinbandfec=0";
    const auto layout = opusLayout(settings);
    return "num_streams=" + std::to_string(layout.streams) + ";coupled_streams="
        + std::to_string(layout.coupled) + ";channel_mapping=" + layout.sdpMapping
        + ";useinbandfec=0";
}
} // namespace gateway
