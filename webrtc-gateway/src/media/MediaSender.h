#pragma once

#include "session/StreamSettings.h"

#include <cstddef>
#include <cstdint>
#include <span>
#include <vector>

namespace gateway {

// Transfer ownership so encoded bytes outlive the source buffer chain.
using VideoAccessUnit = std::vector<std::byte>;

class MediaSender {
public:
    virtual ~MediaSender() = default;

    virtual void sendVideoAccessUnit(VideoCodec codec,
                                     VideoAccessUnit accessUnit,
                                     std::uint32_t rtpTimestamp) = 0;
    virtual void sendOpusPacket(std::span<const std::uint8_t> packet,
                                std::uint32_t rtpTimestamp) = 0;
};

} // namespace gateway
