#include "media/Av1SequenceHeader.h"
#include <dav1d/dav1d.h>

namespace gateway {
std::optional<Av1SequenceHeader> parseAv1SequenceHeader(std::span<const std::uint8_t> bytes) {
    if (bytes.empty()) return std::nullopt;
    Dav1dSequenceHeader header{};
    if (dav1d_parse_sequence_header(&header, bytes.data(), bytes.size()) < 0) return std::nullopt;
    return Av1SequenceHeader{header.profile, 8 + 2 * header.hbd,
        header.layout == DAV1D_PIXEL_LAYOUT_I420 ? 1 : header.layout == DAV1D_PIXEL_LAYOUT_I422 ? 2
        : header.layout == DAV1D_PIXEL_LAYOUT_I444 ? 3 : 0,
        header.color_description_present != 0, static_cast<int>(header.pri),
        static_cast<int>(header.trc), static_cast<int>(header.mtrx), header.color_range != 0};
}
}
