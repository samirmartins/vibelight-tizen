#pragma once
#include "gateway/ApplicationArtworkCache.h"
#include "gateway/GatewayProtocol.h"
#include <cstdint>
#include <functional>
#include <string_view>
#include <vector>
#include <nlohmann/json.hpp>

namespace gateway {
// Small control messages keep the TV's fixed network heap bounded; image bytes are unchanged.
inline constexpr std::size_t MaxArtworkBytes = 8 * 1024 * 1024;
inline constexpr std::size_t ArtworkChunkBytes = 48 * 1024;
void sendApplicationArtwork(const protocol::GetAppArtworkRequest& request,
                            const ApplicationArtwork& artwork,
                            const std::function<void(const nlohmann::json&)>& emit);
void sendArtworkChunks(std::string_view appId, std::uint32_t requestId, std::string_view mimeType,
                       const std::vector<std::uint8_t>& bytes,
                       const std::function<void(const nlohmann::json&)>& emit);
}
