#pragma once
#include <optional>
#include <span>
#include <cstdint>

namespace gateway {
struct Av1SequenceHeader {
    int profile;
    int bitDepth;
    int chromaFormatIdc;
    bool colorDescriptionPresent = false;
    int colorPrimaries = 2;
    int transferCharacteristics = 2;
    int matrixCoefficients = 2;
    bool fullRange = false;
    std::optional<bool> hdr10ColorMatches(bool expectedFullRange) const {
        if (!colorDescriptionPresent || colorPrimaries == 2 || transferCharacteristics == 2 || matrixCoefficients == 2)
            return std::nullopt;
        return colorPrimaries == 9 && transferCharacteristics == 16 && matrixCoefficients == 9 && fullRange == expectedFullRange;
    }
    bool isMain10_420() const { return profile == 0 && bitDepth == 10 && chromaFormatIdc == 1; }
};
// Public dav1d parser only; no decoder context, frames, threads or pixel buffers.
std::optional<Av1SequenceHeader> parseAv1SequenceHeader(std::span<const std::uint8_t> bytes);
}
