#pragma once

#include "session/StreamSettings.h"

#include <string>
#include <string_view>
#include <optional>

namespace gateway {

std::string samsungGameModeImageAttribute(const StreamSettings& settings,
                                          int payloadType = 96);
std::string samsungGameModeSdpLine(const StreamSettings& settings,
                                   int payloadType = 96);
bool hasValidSamsungGameModeImageAttribute(std::string_view sdp,
                                           const StreamSettings& settings,
                                           int payloadType = 96);
bool hasExpectedVideoCodec(std::string_view sdp,
                           VideoCodec codec,
                           int payloadType = 96);
bool hasExpectedAudioLayout(std::string_view sdp, const StreamSettings& settings,
                            int payloadType = 111);
// H.264 below 4K is offered as High at the level of the resolution (payload type 96), with the Constrained Baseline 3.1
// that earlier versions offered as a fallback on payload type 97, in case the TV refuses High.
inline constexpr int H264FallbackPayloadType = 97;
bool offersH264Fallback(const StreamSettings& settings);
// The payload type the TV accepted for video, or nothing when the answer has no usable video codec.
std::optional<int> negotiatedVideoPayloadType(std::string_view answer, const StreamSettings& settings);
std::optional<std::string> h264FormatParameters(const StreamSettings& settings);
std::optional<std::string_view> h264SdpProfileLevelId(std::string_view sdp, int payloadType);
bool hasExpectedH264FormatParameters(std::string_view sdp, const StreamSettings& settings, int payloadType = 96);
std::optional<std::string> hevcFormatParameters(const StreamSettings& settings);
bool hasExpectedHevcFormatParameters(std::string_view sdp,
                                     const StreamSettings& settings,
                                     int payloadType = 96);
std::optional<int> hevcLevelId(std::string_view sdp, int payloadType = 96);
std::optional<int> videoExtensionId(std::string_view sdp, std::string_view uri);

} // namespace gateway
