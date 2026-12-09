#include "gateway/ArtworkTransfer.h"
#include <algorithm>
#include <stdexcept>
#include <openssl/evp.h>

namespace gateway {
void sendArtworkChunks(std::string_view appId, std::uint32_t requestId, std::string_view mimeType,
                       const std::vector<std::uint8_t>& bytes,
                       const std::function<void(const nlohmann::json&)>& emit) {
    if (!requestId || appId.empty() || bytes.size() > MaxArtworkBytes || mimeType.size() > 128)
        throw std::invalid_argument("Invalid artwork transfer");
    std::size_t offset = 0;
    do {
        const auto count = std::min(ArtworkChunkBytes, bytes.size() - offset);
        std::string encoded(4 * ((count + 2) / 3), '\0');
        if (count) {
            const auto written = EVP_EncodeBlock(reinterpret_cast<unsigned char*>(encoded.data()), bytes.data() + offset, count);
            if (written <= 0) throw std::runtime_error("Artwork encoding failed");
            encoded.resize(written);
        }
        emit({{"version", 1}, {"type", "app-artwork"}, {"appId", appId}, {"requestId", requestId},
            {"available", !bytes.empty()}, {"mimeType", mimeType}, {"totalBytes", bytes.size()},
            {"offset", offset}, {"data", encoded}, {"last", offset + count == bytes.size()}});
        offset += count;
    } while (offset < bytes.size());
}
}
