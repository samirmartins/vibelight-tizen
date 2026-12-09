#pragma once

#include <rtc/common.hpp>
#include <rtc/rtcpnackresponder.hpp>
#include <memory>

namespace gateway {
// Retain large video bursts; this history does not delay packet forwarding.
inline constexpr std::size_t VideoNackPacketCapacity = 4096;

inline std::shared_ptr<rtc::RtcpNackResponder> makeVideoNackResponder() {
    return std::make_shared<rtc::RtcpNackResponder>(VideoNackPacketCapacity);
}
} // namespace gateway
