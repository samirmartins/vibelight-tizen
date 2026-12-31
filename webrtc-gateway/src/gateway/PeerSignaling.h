#pragma once

#include "gateway/GatewaySession.h"

namespace gateway {

class SessionMessages;

// Negotiation owns the RTC callbacks, not the media worker or the client lease.
class PeerSignaling {
public:
    PeerSignaling(SessionMessages& messages, bool moonlightSource)
        : messages_(messages), moonlightSource_(moonlightSource) {}

    std::shared_ptr<rtc::PeerConnection> prepare(const std::shared_ptr<Session>& session,
                                                 std::uint64_t sessionId,
                                                 const StreamSettings& settings);
    void handleAnswer(const std::shared_ptr<Session>& session,
                      std::uint64_t sessionId, const std::string& sdp);
    void handleCandidate(const std::shared_ptr<Session>& session,
                         std::uint64_t sessionId, std::string candidate, std::string mid);

private:
    void markMediaPeer(const std::shared_ptr<Session>& session, rtc::PeerConnection::State state);
    void configureChannels(rtc::PeerConnection& peer, const std::shared_ptr<Session>& session,
                           std::uint64_t sessionId);
    void configureTracks(rtc::PeerConnection& peer, const std::shared_ptr<Session>& session,
                         std::uint64_t sessionId, const StreamSettings& settings);

    SessionMessages& messages_;
    const bool moonlightSource_;
};

} // namespace gateway
