#include "gateway/SessionMessages.h"
#include "gateway/GatewayProtocol.h"
#include "gateway/GatewaySession.h"

#include <utility>

namespace gateway {

SessionMessages::SessionMessages(Logger logger, bool diagnostics)
    : logger_(std::move(logger)), diagnostics_(diagnostics) {}

SessionMessages::Logger SessionMessages::diagnosticLogger()
{
    if (!diagnostics_) return {};
    return [this](const std::string& message) { log(message); };
}

void SessionMessages::log(const std::string& message)
{
    if (!diagnostics_) return;
    const std::lock_guard lock(logMutex_);
    logger_(message);
}

void SessionMessages::sendJson(const std::shared_ptr<Session>& session, const nlohmann::json& message)
{
    const std::string payload = message.dump();
    const std::lock_guard lock(session->sendMutex);
    if (session->socket && session->socket->isOpen()) {
        if (payload.size() > MaxGatewayWebSocketMessageSize) {
            throw std::runtime_error("Gateway WebSocket message exceeds its configured limit");
        }
        session->socket->send(payload);
    }
}

void SessionMessages::sendSessionStatus(const std::shared_ptr<Session>& session,
                                        std::string_view state,
                                        std::string_view detail)
{
    std::optional<std::uint64_t> sessionId;
    std::optional<gateway::StreamSettings> settings;
    {
        const std::lock_guard lock(session->streamMutex);
        if (session->sessionId != 0) {
            sessionId = session->sessionId;
            settings = session->settings;
        }
    }
    sendJson(session,
             gateway::protocol::makeSessionStatus(
                 state,
                 sessionId,
                 settings,
                 detail.empty()
                     ? std::nullopt
                     : std::optional<std::string>(detail)));
    log("Session status: " + std::string(state));
}

} // namespace gateway
