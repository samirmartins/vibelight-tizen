#include "gateway/ApplicationCatalog.h"
#include "gateway/ArtworkTransfer.h"
#include "moonlight/control/MoonlightSession.h"
#include "moonlight/control/SunshineHttpClient.h"

#include <algorithm>
#include <stdexcept>
#include <utility>

namespace gateway {
namespace {

moonlight::DetectedSunshine pairedHost(moonlight::MoonlightIdentity& identity,
                                       const std::optional<std::string>& host,
                                       const ApplicationCatalog::Log& log)
{
    auto detected = moonlight::MoonlightSession::detectSunshine(identity, host, log);
    if (!detected.pairedHost || detected.serverInfo.pairStatus != 1) {
        throw std::runtime_error("Moonlight WebRTC Gateway is not paired with Sunshine");
    }
    return detected;
}

moonlight::SunshineHttpClient catalogClient(moonlight::MoonlightIdentity& identity,
                                            const moonlight::DetectedSunshine& detected)
{
    moonlight::SunshineHttpClient client(identity, detected.address);
    client.setHttpsPort(detected.serverInfo.httpsPort);
    client.setPinnedServerCertificate(detected.pairedHost->serverCertificatePem);
    return client;
}

} // namespace

ApplicationCatalog::ApplicationCatalog(moonlight::MoonlightIdentity* identity, Log log)
    : identity_(identity), log_(std::move(log)) {}

ApplicationList ApplicationCatalog::load(const std::optional<std::string>& host)
{
    if (!identity_) return {{{"test", "Test Media"}}, "test-source"};

    const auto detected = pairedHost(*identity_, host, log_);
    auto client = catalogClient(*identity_, detected);
    const auto& info = detected.serverInfo;
    const auto running = std::to_string(moonlight::SunshineHttpClient::runningApplicationId(info));
    ApplicationList result{{}, info.uniqueId, info.serverCodecModeSupport};
    std::unordered_map<std::string, std::string> titles;
    for (const auto& app : client.getAppList()) {
        const auto cached = artworkCache_.find(info.uniqueId, app.id);
        result.apps.push_back({app.id, app.title, cached && cached->available, app.id == running});
        titles[info.uniqueId + '\n' + app.id] = app.title;
    }
    {
        const std::lock_guard lock(titleMutex_);
        titles_.insert(titles.begin(), titles.end());
    }
    return result;
}

std::optional<std::string> ApplicationCatalog::title(const std::string& sourceId,
                                                     const std::string& appId) const
{
    const std::lock_guard lock(titleMutex_);
    const auto it = titles_.find(sourceId + '\n' + appId);
    if (it == titles_.end()) return std::nullopt;
    return it->second;
}

void ApplicationCatalog::sendArtwork(const std::optional<std::string>& host,
                                     const protocol::GetAppArtworkRequest& request,
                                     const std::function<void(const nlohmann::json&)>& emit)
{
    if (!identity_) {
        sendApplicationArtwork(request, {}, emit);
        return;
    }

    std::string hostId;
    try {
        const auto detected = pairedHost(*identity_, host, log_);
        hostId = detected.serverInfo.uniqueId;
        if (request.sourceId && *request.sourceId != hostId) {
            sendApplicationArtwork(request, {}, emit);
            return; // Never cache another host's cover under a stale catalog.
        }

        auto client = catalogClient(*identity_, detected);
        auto applications = client.getAppList();
        const auto application = std::ranges::find_if(
            applications, [&request](const auto& candidate) {
                return candidate.id == request.appId;
            });
        if (application == applications.end()) {
            throw std::runtime_error("Sunshine /applist no longer contains the requested app ID");
        }

        const std::string target =
            gateway::moonlight::SunshineHttpClient::appArtworkRequestTarget(request.appId);
        log_("[Artwork] App: " + application->title);
        log_("[Artwork] Sunshine applist ID: " + application->id);
        log_("[Artwork] Requested appasset ID: " + request.appId);
        log_("[Artwork] URL: " + target);

        auto artwork = artworkCache_.find(hostId, request.appId);
        if (!artwork) {
            const auto sunshineArtwork = client.getAppArtwork(request.appId);
            artwork = gateway::ApplicationArtwork{
                true, sunshineArtwork.mimeType, sunshineArtwork.bytes};
            artworkCache_.store(hostId, request.appId, *artwork);
            log_("[Artwork] HTTP status: " + std::to_string(sunshineArtwork.httpStatus));
            log_("[Artwork] Content-Type: " + sunshineArtwork.mimeType);
            log_("[Artwork] Bytes received: "
                + std::to_string(sunshineArtwork.bytes.size()));
        } else {
            log_("[Artwork] Cache hit: " + request.appId);
            log_("[Artwork] Content-Type: " + artwork->mimeType);
            log_("[Artwork] Bytes received: " + std::to_string(artwork->bytes.size()));
        }

        sendApplicationArtwork(request, *artwork, emit);
    } catch (const std::exception& error) {
        log_("Sunshine artwork unavailable for application " + request.appId + ": " + error.what());
        if (!hostId.empty()) artworkCache_.store(hostId, request.appId, {});
        sendApplicationArtwork(request, {}, emit);
    }
}

} // namespace gateway
