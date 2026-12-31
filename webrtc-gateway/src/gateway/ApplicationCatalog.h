#pragma once

#include "gateway/ApplicationArtworkCache.h"
#include "gateway/GatewayProtocol.h"
#include <functional>
#include <mutex>
#include <optional>
#include <string>
#include <unordered_map>
#include <vector>

namespace gateway {
namespace moonlight { class MoonlightIdentity; }

struct ApplicationList {
    std::vector<protocol::Application> apps;
    std::string sourceId;
    int serverCodecModeSupport = 0;
};

// One catalog per gateway. Read the current host on each request, and key
// saved titles and artwork by the identity reported by that host.
class ApplicationCatalog {
public:
    using Log = std::function<void(const std::string&)>;

    // The built-in sample source has no Moonlight identity.
    ApplicationCatalog(moonlight::MoonlightIdentity* identity, Log log);
    ApplicationList load(const std::optional<std::string>& host);
    std::optional<std::string> title(const std::string& sourceId, const std::string& appId) const;
    void sendArtwork(const std::optional<std::string>& host,
                     const protocol::GetAppArtworkRequest& request,
                     const std::function<void(const nlohmann::json&)>& emit);

private:
    moonlight::MoonlightIdentity* const identity_;
    const Log log_;
    ApplicationArtworkCache artworkCache_;
    mutable std::mutex titleMutex_;
    std::unordered_map<std::string, std::string> titles_;
};

} // namespace gateway
