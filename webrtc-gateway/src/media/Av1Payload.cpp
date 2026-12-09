#include "media/Av1Payload.h"
#include <algorithm>
#include <stdexcept>

namespace gateway {
std::vector<std::vector<std::byte>> av1RtpPayloads(
    std::span<const std::uint8_t> data, std::size_t maxPayload) {
    if (data.empty() || data.size() > 16 * 1024 * 1024 || maxPayload < 4 || maxPayload > 1400)
        throw std::invalid_argument("Invalid AV1 temporal unit or RTP payload limit");
    struct Obu { std::size_t start, header, payload, size; int type; };
    std::vector<Obu> obus;
    std::size_t index = 0;
    // Validate the entire access unit before constructing any RTP output.
    while (index < data.size()) {
        const auto start = index;
        const auto header = data[index++];
        const int type = (header >> 3) & 15;
        if ((header & 0x81) || !(header & 2) || type == 0 || (type >= 9 && type <= 14))
            throw std::invalid_argument("Invalid AV1 OBU header");
        if (header & 4) {
            if (index == data.size() || (data[index] & 7))
                throw std::invalid_argument("Invalid AV1 extension header");
            ++index;
        }
        const auto headerSize = index - start;
        std::uint64_t size = 0;
        bool complete = false;
        for (unsigned byte = 0; byte < 8; ++byte) {
            if (index == data.size()) break;
            const auto value = data[index++];
            size |= std::uint64_t(value & 127) << (7 * byte);
            if (!(value & 128)) { complete = true; break; }
        }
        if (!complete || size > data.size() - index || size > 0xffffffffu)
            throw std::invalid_argument("Truncated or oversized AV1 OBU");
        if (type != 2 && type != 8) obus.push_back({start, headerSize, index, std::size_t(size), type});
        if (obus.size() > 4096) throw std::invalid_argument("Too many AV1 OBUs");
        index += std::size_t(size);
    }
    if (obus.empty()) throw std::invalid_argument("AV1 access unit contains no transferable OBU");
    const bool newSequence = std::any_of(obus.begin(), obus.end(), [](const auto& obu) { return obu.type == 1; });
    std::vector<std::vector<std::byte>> result;
    auto lebBytes = [](std::size_t count) { unsigned n = 1; while (count >= 128) { ++n; count >>= 7; } return n; };
    std::size_t indexObu = 0, offset = 0;
    while (indexObu < obus.size()) {
        std::vector<std::byte> payload;
        payload.reserve(maxPayload);
        payload.push_back(static_cast<std::byte>((offset ? 0x80 : 0) | (result.empty() && newSequence ? 0x08 : 0)));
        while (indexObu < obus.size()) {
            const auto& obu = obus[indexObu];
            const auto remaining = obu.header + obu.size - offset;
            const auto space = maxPayload - payload.size();
            if (space < 2) break;
            auto count = std::min(remaining, space - 1);
            while (count && count + lebBytes(count) > space) --count;
            if (!count) break;
            // Keep sequence metadata together with the beginning of the frame.
            // Chromium treats OBU-aligned standalone packets as separate frames.
            if (obu.type == 1 && indexObu + 1 < obus.size() && count == remaining
                && count > 1 && space - count - lebBytes(count) < 2) --count;
            for (auto value = count;; value >>= 7) {
                payload.push_back(static_cast<std::byte>((value & 127) | (value >= 128 ? 128 : 0)));
                if (value < 128) break;
            }
            for (std::size_t i = offset; i < offset + count; ++i) {
                auto value = i < obu.header ? data[obu.start + i] : data[obu.payload + i - obu.header];
                if (i == 0) value &= ~2;
                payload.push_back(static_cast<std::byte>(value));
            }
            offset += count;
            if (offset < obu.header + obu.size) { payload[0] |= std::byte{0x40}; break; }
            ++indexObu;offset = 0;
        }
        result.push_back(std::move(payload));
        if (result.size() > 32768) throw std::invalid_argument("Too many AV1 RTP fragments");
    }
    return result;
}
}
