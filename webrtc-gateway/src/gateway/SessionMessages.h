#pragma once

#include <nlohmann/json.hpp>
#include <cstddef>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <string_view>

namespace gateway {

struct Session;

// Artwork is capped at 8 MiB before Base64 and JSON framing expand it for WebSocket transport.
constexpr std::size_t MaxGatewayWebSocketMessageSize = 12 * 1024 * 1024;

// All gateway workers share one diagnostic sink. Writes to the TV are
// serialized per socket, independently of the stream state lock.
class SessionMessages {
public:
    using Logger = std::function<void(const std::string&)>;

    SessionMessages(Logger logger, bool diagnostics);
    bool diagnosticsEnabled() const { return diagnostics_; }
    Logger diagnosticLogger();
    void log(const std::string& message);
    void sendJson(const std::shared_ptr<Session>& session, const nlohmann::json& message);
    void sendSessionStatus(const std::shared_ptr<Session>& session,
                           std::string_view state, std::string_view detail = {});

private:
    Logger logger_;
    std::mutex logMutex_;
    bool diagnostics_;
};

} // namespace gateway
