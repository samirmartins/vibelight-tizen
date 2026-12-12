#pragma once

#include "session/StreamSettings.h"

#include <optional>
#include <cstdint>
#include <stdexcept>
#include <string>
#include <variant>
#include <vector>

#include <nlohmann/json.hpp>

namespace gateway::protocol {

inline constexpr int Version = 1;

class ProtocolError : public std::runtime_error {
public:
    ProtocolError(std::string code, std::string message);

    const std::string& code() const noexcept;

private:
    std::string code_;
};

struct GetAppsRequest {};
struct GetAppArtworkRequest {
    std::string appId;
    std::optional<std::uint32_t> requestId;
    std::optional<std::string> sourceId;
};
struct StopSessionRequest {};
struct StopHostSessionRequest {};

struct StartSessionRequest {
    std::string appId;
    StreamSettings settings;
};

struct SwitchSessionRequest {
    std::string appId;
    StreamSettings settings;
};
struct ResumeSessionRequest {
    std::string appId;
    StreamSettings settings;
};

struct AnswerMessage {
    std::uint64_t sessionId = 0;
    std::string sdp;
};

struct CandidateMessage {
    std::uint64_t sessionId = 0;
    std::string candidate;
    std::string mid;
};

using ClientPayload = std::variant<GetAppsRequest,
                                   GetAppArtworkRequest,
                                   StartSessionRequest,
                                   StopSessionRequest,
                                   StopHostSessionRequest,
                                   SwitchSessionRequest,
                                   ResumeSessionRequest,
                                   AnswerMessage,
                                   CandidateMessage>;

struct ClientMessage {
    std::string type;
    ClientPayload payload;
};

struct GatewayStatus {
    std::string gatewayName = "Moonlight WebRTC Gateway";
    bool sunshineDetected = false;
    bool sunshinePaired = false;
    bool sessionActive = false;
    std::optional<std::string> runningAppId;
    std::optional<std::string> hostMac;
};

struct Application {
    std::string id;
    std::string title;
    bool artworkAvailable = false;
    bool running = false;
};

ClientMessage parseClientMessage(std::string_view text);
nlohmann::json makeGatewayStatus(const GatewayStatus& status);
nlohmann::json makeCapabilities();
nlohmann::json makeApps(const std::vector<Application>& applications, std::string_view sourceId = {});
nlohmann::json makeAppArtwork(std::string_view appId,
                              bool available,
                              std::string_view mimeType = {},
                              std::string_view base64Data = {});
nlohmann::json makeSessionStatus(std::string_view state,
                                 std::optional<std::uint64_t> sessionId = std::nullopt,
                                 std::optional<StreamSettings> settings = std::nullopt,
                                 std::optional<std::string> message = std::nullopt);
nlohmann::json makeHostSessionStatus(std::string_view state,
                                     std::optional<std::string> runningAppId = std::nullopt,
                                     std::optional<std::string> targetAppId = std::nullopt,
                                     std::optional<std::string> message = std::nullopt);
nlohmann::json makeConnectionStatus(bool poor);
// What the gateway learned about the media path, for the TV's diagnosis record: whether the RTP playout-delay
// extension was negotiated and how the system treated the media socket (marked, refused or not-applied).
nlohmann::json makeMediaFacts(bool playoutDelayNegotiated, std::string_view networkPriority);
// The PC's per-frame encode time over a window, in ms rounded to 0.1, for the TV's diagnosis (0.1.2).
nlohmann::json makeHostStats(std::uint32_t frames, double processingMeanMs, double processingMaxMs);
// The first message on every socket: the identity to pin, the kind of host and, when it can be shown, its name.
nlohmann::json makeAuthenticationRequired(std::string_view fingerprint, std::string_view hostName);
nlohmann::json makeError(std::string_view requestType,
                         std::string_view code,
                         std::string_view message);
nlohmann::json makeOffer(std::uint64_t sessionId, std::string_view sdp);
nlohmann::json makeCandidate(std::uint64_t sessionId,
                             std::string_view candidate,
                             std::string_view mid);

} // namespace gateway::protocol
