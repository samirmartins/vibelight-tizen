#include "gateway/ArtworkTransfer.h"
#include <algorithm>
#include <stdexcept>
#include <openssl/evp.h>

namespace gateway {
namespace {
std::string encode(const std::uint8_t* bytes, std::size_t count, const char* failure) {
    if (!count) return {};
    std::string encoded(4 * ((count + 2) / 3), '\0');
    const int written = EVP_EncodeBlock(reinterpret_cast<unsigned char*>(encoded.data()), bytes,
                                        static_cast<int>(count));
    if (written <= 0) throw std::runtime_error(failure);
    encoded.resize(static_cast<std::size_t>(written));
    return encoded;
}
}

void sendApplicationArtwork(const protocol::GetAppArtworkRequest& request,
                            const ApplicationArtwork& artwork,
                            const std::function<void(const nlohmann::json&)>& emit) {
    if (request.requestId) {
        const std::vector<std::uint8_t> empty;
        sendArtworkChunks(request.appId, *request.requestId, artwork.mimeType,
                          artwork.available ? artwork.bytes : empty, emit);
    } else {
        emit(protocol::makeAppArtwork(request.appId, artwork.available, artwork.mimeType,
            artwork.available ? encode(artwork.bytes.data(), artwork.bytes.size(),
                "Unable to encode Sunshine application artwork") : ""));
    }
}

void sendArtworkChunks(std::string_view appId, std::uint32_t requestId, std::string_view mimeType,
                       const std::vector<std::uint8_t>& bytes,
                       const std::function<void(const nlohmann::json&)>& emit) {
    if (!requestId || appId.empty() || bytes.size() > MaxArtworkBytes || mimeType.size() > 128)
        throw std::invalid_argument("Invalid artwork transfer");
    std::size_t offset = 0;
    do {
        const auto count = std::min(ArtworkChunkBytes, bytes.size() - offset);
        const auto encoded = count ? encode(bytes.data() + offset, count, "Artwork encoding failed") : "";
        emit({{"version", 1}, {"type", "app-artwork"}, {"appId", appId}, {"requestId", requestId},
            {"available", !bytes.empty()}, {"mimeType", mimeType}, {"totalBytes", bytes.size()},
            {"offset", offset}, {"data", encoded}, {"last", offset + count == bytes.size()}});
        offset += count;
    } while (offset < bytes.size());
}
}
