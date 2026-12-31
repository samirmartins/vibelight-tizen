#include "gateway/PeerSignaling.h"
#include "gateway/GatewayProtocol.h"
#include "gateway/SessionMessages.h"
#include "media/OpusLayout.h"
#include "moonlight/control/MoonlightSession.h"
#include "moonlight/input/MoonlightInputBridge.h"
#include "platform/PlatformPolicy.h"
#include "webrtc/SamsungSdp.h"
#include "webrtc/WebRtcMediaSender.h"
#include "webrtc/VideoRetransmission.h"

#include <sstream>
#include <stdexcept>
#include <string_view>
#include <utility>
#include <variant>

namespace gateway {
namespace {

constexpr std::uint8_t VideoPayloadType = WebRtcVideoPayloadType;
constexpr std::uint8_t AudioPayloadType = WebRtcAudioPayloadType;

bool hasDataChannelApplicationSection(std::string_view sdp)
{
    const auto application = sdp.find("m=application ");
    return application != std::string_view::npos
        && sdp.find("webrtc-datachannel", application) != std::string_view::npos
        && sdp.find("a=sctp-port:", application) != std::string_view::npos;
}

} // namespace

// Windows ignores the DSCP a socket asks for, so once the connection has chosen its media peer that peer is
// reported to the network priority policy, which puts the media socket into an audio/video flow (one line in
// the diagnostics log tells whether the system accepted it). The peer is forgotten when the connection ends.
void PeerSignaling::markMediaPeer(const std::shared_ptr<Session>& session, rtc::PeerConnection::State state)
{
    auto& priority = platform::streamNetworkPriority();
    try {
        if (state == rtc::PeerConnection::State::Connected) {
            std::shared_ptr<rtc::PeerConnection> peerConnection;
            {
                const std::lock_guard lock(session->streamMutex);
                peerConnection = session->peerConnection;
            }
            rtc::Candidate local;
            rtc::Candidate remote;
            if (peerConnection && peerConnection->getSelectedCandidatePair(&local, &remote)) {
                const auto address = remote.address();
                const auto port = remote.port();
                if (address && port) {
                    if (const auto destination = platform::parseFlowDestination(*address, *port)) {
                        // The first result of the flow request is queued for the TV's diagnosis record. The
                        // handler only records and signals: it runs on a library thread under the policy's lock.
                        priority.setOutcomeHandler([weak = std::weak_ptr<Session>(session)](bool marked) {
                            if (const auto current = weak.lock()) {
                                {
                                    const std::lock_guard lock(current->streamMutex);
                                    current->networkPriority = marked ? "marked" : "refused";
                                    current->mediaFactsPending = true;
                                }
                                current->streamCondition.notify_one();
                            }
                        });
                        priority.setDestination(*destination);
                        return;
                    }
                }
            }
            messages_.log("Network priority: the selected media peer is not an address literal; not marked");
            {
                const std::lock_guard lock(session->streamMutex);
                session->mediaFactsPending = true;
            }
            session->streamCondition.notify_one();
        } else if (state == rtc::PeerConnection::State::Disconnected
                   || state == rtc::PeerConnection::State::Failed
                   || state == rtc::PeerConnection::State::Closed) {
            priority.setDestination(std::nullopt);
            priority.setOutcomeHandler({});
        }
    } catch (const std::exception& error) {
        messages_.log(std::string("Network priority: not applied: ") + error.what());
    }
}

std::shared_ptr<rtc::PeerConnection> PeerSignaling::prepare(
    const std::shared_ptr<Session>& session, std::uint64_t sessionId, const StreamSettings& settings)
{
    if (session->peerConnection) {
        throw std::runtime_error("A WebRTC session is already active");
    }

    rtc::Configuration configuration;
    configuration.disableAutoNegotiation = true;
    auto peerConnection = std::make_shared<rtc::PeerConnection>(configuration);
    session->peerConnection = peerConnection;

    const std::weak_ptr<Session> weakSession = session;

    peerConnection->onStateChange(
        [this, weakSession, sessionId](rtc::PeerConnection::State state) {
            std::ostringstream message;
            message << "PeerConnection state: " << state;
            messages_.log(message.str());

            if (const auto currentSession = weakSession.lock();
                currentSession && currentSession->isCurrent(sessionId)) {
                {
                    const std::lock_guard lock(currentSession->streamMutex);
                    currentSession->peerConnected =
                        state == rtc::PeerConnection::State::Connected;

                    if (state == rtc::PeerConnection::State::Disconnected
                        || state == rtc::PeerConnection::State::Failed
                        || state == rtc::PeerConnection::State::Closed) {
                        if (currentSession->inputBridge) {
                            currentSession->inputBridge->onTransportClosed();
                        }
                        currentSession->stopRequested = true;
                    }
                }
                markMediaPeer(currentSession, state);
                currentSession->streamCondition.notify_all();
            }
        });

    peerConnection->onIceStateChange([this](rtc::PeerConnection::IceState state) {
        std::ostringstream message;
        message << "ICE state: " << state;
        messages_.log(message.str());
    });

    peerConnection->onLocalDescription(
        [this, weakSession, sessionId, settings](rtc::Description description) {
            if (description.type() != rtc::Description::Type::Offer) {
                return;
            }

            if (const auto currentSession = weakSession.lock();
                currentSession && currentSession->isCurrent(sessionId)) {
                const std::string sdp = std::string(description);
                if (!hasValidSamsungGameModeImageAttribute(sdp, settings)
                    || (offersH264Fallback(settings)
                        && !hasValidSamsungGameModeImageAttribute(
                            sdp, settings, H264FallbackPayloadType))) {
                    messages_.log("Samsung Game Mode SDP imageattr validation failed");
                    messages_.sendSessionStatus(currentSession,
                                      "error",
                                      "Invalid Samsung Game Mode SDP imageattr");
                    currentSession->requestStreamingStop();
                    return;
                }
                if (!hasExpectedVideoCodec(
                        sdp, settings.codec, VideoPayloadType)) {
                    messages_.log("WebRTC SDP video codec validation failed");
                    messages_.sendSessionStatus(currentSession,
                                      "error",
                                      "WebRTC SDP does not contain the requested video codec");
                    currentSession->requestStreamingStop();
                    return;
                }
                if (!hasExpectedHevcFormatParameters(
                        sdp, settings, VideoPayloadType)) {
                    messages_.log("WebRTC SDP HEVC Main10 fmtp validation failed");
                    messages_.sendSessionStatus(currentSession,
                                      "error",
                                      "WebRTC SDP does not contain the requested HEVC Main10 profile");
                    currentSession->requestStreamingStop();
                    return;
                }
                if (!hasDataChannelApplicationSection(sdp)) {
                    messages_.log("WebRTC data-channel SDP validation failed");
                    messages_.sendSessionStatus(currentSession,
                                      "error",
                                      "Missing WebRTC data-channel SDP section");
                    currentSession->requestStreamingStop();
                    return;
                }

                messages_.log("Samsung Game Mode SDP imageattr enabled");
                messages_.log("WebRTC data-channel application section enabled");
                messages_.log("Outgoing SDP validated");
                messages_.sendJson(currentSession,
                         protocol::makeOffer(sessionId, sdp));
                messages_.log("Sent SDP offer");
            }
        });

    peerConnection->onLocalCandidate(
        [this, weakSession, sessionId](rtc::Candidate candidate) {
        if (const auto currentSession = weakSession.lock();
            currentSession && currentSession->isCurrent(sessionId)) {
            const std::string candidateText = candidate.candidate();
            messages_.sendJson(currentSession,
                     protocol::makeCandidate(
                         sessionId, candidateText, candidate.mid()));
            messages_.log("Sent ICE candidate");
        }
    });

    configureChannels(*peerConnection, session, sessionId);
    configureTracks(*peerConnection, session, sessionId, settings);
    return peerConnection;
}

void PeerSignaling::configureChannels(rtc::PeerConnection& peer, const std::shared_ptr<Session>& session,
                                      std::uint64_t sessionId)
{
    const std::weak_ptr<Session> weakSession = session;
    auto inputBridge = std::make_shared<moonlight::MoonlightInputBridge>(
        messages_.diagnosticLogger(),
        [this, weakSession, sessionId](const std::string& message) {
            const auto currentSession = weakSession.lock();
            if (!currentSession || !currentSession->isCurrent(sessionId)) {
                return;
            }
            const auto controlChannel = currentSession->controlChannel;
            if (!controlChannel || !controlChannel->isOpen()) {
                return;
            }
            try {
                controlChannel->send(message);
            } catch (const std::exception&) {
                // The peer can close while a queued haptic message is dispatched.
            }
        });
    session->inputBridge = inputBridge;

    rtc::DataChannelInit controlChannelOptions;
    controlChannelOptions.reliability.unordered = false;
    session->controlChannel =
        peer.createDataChannel("control", controlChannelOptions);
    messages_.log("Control DataChannel configured: ordered, reliable");

    session->controlChannel->onOpen([this] {
        messages_.log("Control DataChannel opened");
    });
    session->controlChannel->onClosed([this, weakSession, inputBridge, sessionId] {
        messages_.log("Control DataChannel closed");
        if (const auto currentSession = weakSession.lock();
            currentSession && currentSession->isCurrent(sessionId)) {
            inputBridge->onTransportClosed();
        }
    });
    session->controlChannel->onError(
        [this, weakSession, inputBridge, sessionId](const std::string& error) {
        messages_.log("Control DataChannel error: " + error);
        if (const auto currentSession = weakSession.lock();
            currentSession && currentSession->isCurrent(sessionId)) {
            inputBridge->onTransportClosed();
        }
    });
    session->controlChannel->onMessage(
        [this, weakSession, inputBridge, sessionId](rtc::message_variant data) {
        const auto currentSession = weakSession.lock();
        if (!currentSession || !currentSession->isCurrent(sessionId)
            || !std::holds_alternative<std::string>(data)) {
            return;
        }
        if (!inputBridge->handleControlMessage(
                std::get<std::string>(std::move(data)))) {
            messages_.log("Rejected malformed gamepad control message");
        }
    });

    rtc::DataChannelInit gamepadChannelOptions;
    gamepadChannelOptions.reliability.unordered = true;
    gamepadChannelOptions.reliability.maxRetransmits = 0;
    session->gamepadChannel =
        peer.createDataChannel("gamepad", gamepadChannelOptions);
    messages_.log("Gamepad DataChannel configured: unordered, maxRetransmits=0");

    session->gamepadChannel->onOpen([this] {
        messages_.log("Gamepad DataChannel opened");
    });
    session->gamepadChannel->onClosed([this, weakSession, inputBridge, sessionId] {
        messages_.log("Gamepad DataChannel closed");
        if (const auto currentSession = weakSession.lock();
            currentSession && currentSession->isCurrent(sessionId)) {
            inputBridge->onTransportClosed();
        }
    });
    session->gamepadChannel->onError(
        [this, weakSession, inputBridge, sessionId](const std::string& error) {
        messages_.log("Gamepad DataChannel error: " + error);
        if (const auto currentSession = weakSession.lock();
            currentSession && currentSession->isCurrent(sessionId)) {
            inputBridge->onTransportClosed();
        }
    });
    session->gamepadChannel->onMessage(
        [this, weakSession, inputBridge, sessionId](rtc::message_variant data) {
        const auto currentSession = weakSession.lock();
        if (!currentSession || !currentSession->isCurrent(sessionId)
            || !std::holds_alternative<std::string>(data)) {
            return;
        }
        if (!inputBridge->handleGamepadMessage(
                std::get<std::string>(std::move(data)))
            && !currentSession->malformedGamepadMessageReported.exchange(true)) {
            messages_.log("Rejected malformed or stale gamepad state message");
        }
    });
}

void PeerSignaling::configureTracks(rtc::PeerConnection& peer, const std::shared_ptr<Session>& session,
                                    std::uint64_t sessionId, const StreamSettings& settings)
{
    const std::weak_ptr<Session> weakSession = session;
    auto mediaTracks = addWebRtcMediaTracks(
        peer, settings,
        [this, weakSession, sessionId] {
        if (const auto currentSession = weakSession.lock();
            currentSession && currentSession->isCurrent(sessionId)) {
            if (messages_.diagnosticsEnabled()) {
                const auto requestNumber = currentSession->keyframeRequestCount.fetch_add(
                                               1, std::memory_order_relaxed)
                    + 1;
                messages_.log("RTCP PLI/FIR received: keyframe requested (#"
                    + std::to_string(requestNumber) + ")");
            }

            if (moonlightSource_) {
                std::shared_ptr<moonlight::MoonlightSession> moonlightSession;
                {
                    const std::lock_guard lock(currentSession->streamMutex);
                    moonlightSession = currentSession->moonlightSession;
                }
                if (moonlightSession) {
                    moonlightSession->onWebRtcKeyframeRequest();
                }
            } else {
                currentSession->videoKeyframeRequested.store(
                    true, std::memory_order_relaxed);
            }
        }
    });
    session->videoTrack = mediaTracks.video;
    session->videoRtpConfiguration = mediaTracks.videoRtp;
    session->videoRtpStartTimestamp = mediaTracks.videoRtp->startTimestamp;
    session->audioTrack = mediaTracks.audio;
    session->audioRtpStartTimestamp = mediaTracks.audioRtp->startTimestamp;

    session->videoTrack->onOpen([this, weakSession, sessionId] {
        if (const auto currentSession = weakSession.lock();
            currentSession && currentSession->isCurrent(sessionId)) {
            {
                const std::lock_guard lock(currentSession->streamMutex);
                currentSession->videoTrackOpen = true;
            }
            messages_.log("Video track opened");
            currentSession->streamCondition.notify_all();
        }
    });

    session->videoTrack->onClosed([this, weakSession, sessionId] {
        if (const auto currentSession = weakSession.lock();
            currentSession && currentSession->isCurrent(sessionId)) {
            currentSession->requestStreamingStop();
        }
    });

    session->audioTrack->onOpen([this, weakSession, sessionId] {
        if (const auto currentSession = weakSession.lock();
            currentSession && currentSession->isCurrent(sessionId)) {
            {
                const std::lock_guard lock(currentSession->streamMutex);
                currentSession->audioTrackOpen = true;
            }
            messages_.log("Audio track opened");
            currentSession->streamCondition.notify_all();
        }
    });

    session->audioTrack->onClosed([this, weakSession, sessionId] {
        if (const auto currentSession = weakSession.lock();
            currentSession && currentSession->isCurrent(sessionId)) {
            currentSession->requestStreamingStop();
        }
    });

    session->mediaSender = std::make_shared<WebRtcMediaSender>(
        session->videoTrack, session->audioTrack, settings.codec);
}

void PeerSignaling::handleAnswer(const std::shared_ptr<Session>& session,
                                  std::uint64_t sessionId,
                                  const std::string& sdp)
{
    if (!session->isCurrent(sessionId)) {
        messages_.log("Ignored SDP answer for inactive session " + std::to_string(sessionId));
        return;
    }
    const auto peerConnection = session->peerConnection;
    if (!peerConnection) {
        return;
    }

    messages_.log("Received SDP answer");
    const bool videoCodecAnswered = hasExpectedVideoCodec(sdp, session->settings.codec, VideoPayloadType)
        || (offersH264Fallback(session->settings)
            && hasExpectedVideoCodec(sdp, VideoCodec::H264, H264FallbackPayloadType));
    if (!videoCodecAnswered
        || !hasExpectedAudioLayout(sdp, session->settings, AudioPayloadType)) {
        messages_.sendSessionStatus(session, "error", "TV did not accept the selected video/audio format");
        session->requestStreamingStop();
        return;
    }
    // H.264 below 4K: High on 96 when the TV took it, else the Constrained Baseline fallback on 97.
    const auto videoPayloadType = negotiatedVideoPayloadType(sdp, session->settings);
    if (!videoPayloadType) {
        messages_.log("Tizen rejected the requested video SDP profile");
        messages_.sendSessionStatus(session,
                          "error",
                          session->settings.codec == VideoCodec::H264
                              ? "Tizen did not negotiate the H.264 profile" : "Tizen did not negotiate HEVC Main10");
        session->requestStreamingStop();
        return;
    }
    if (*videoPayloadType != VideoPayloadType) {
        session->videoRtpConfiguration->payloadType = static_cast<std::uint8_t>(*videoPayloadType);
        messages_.log("Tizen refused H.264 High; sending Constrained Baseline on payload type "
            + std::to_string(*videoPayloadType));
    }
    if (session->settings.hdr) {
        if (session->settings.codec == VideoCodec::HEVC) {
        if (const auto levelId = hevcLevelId(sdp, VideoPayloadType)) {
            messages_.log("Tizen HEVC Main10 answer level-id=" + std::to_string(*levelId));
            const int offeredLevel = session->settings.width == 3840 ? 153 : 123;
            if (*levelId < offeredLevel) {
                messages_.log("Tizen lowered the HEVC level-id from "
                    + std::to_string(offeredLevel) + " to "
                    + std::to_string(*levelId)
                    + "; continuing with physical decoder validation");
            }
        } else {
            messages_.log("Tizen HEVC Main10 answer level-id: unavailable");
        }
        }
        const auto colorSpaceId = videoExtensionId(
            sdp, WebRtcColorSpaceExtensionUri);
        if (colorSpaceId) {
            disableRtpColorSpace(session->videoRtpConfiguration);
            messages_.log("WebRTC RTP HDR color-space extension: NEGOTIATED BUT DISABLED for Tizen decoder compatibility, id="
                + std::to_string(*colorSpaceId)
                + "; relying on HEVC VUI/SEI metadata");
        } else {
            disableRtpColorSpace(session->videoRtpConfiguration);
            messages_.log("WebRTC RTP HDR color-space extension: NOT NEGOTIATED");
        }
    } else {
        disableRtpColorSpace(session->videoRtpConfiguration);
    }
    if (configureVideoPlayoutDelay(session->videoRtpConfiguration, sdp)) {
        {
            const std::lock_guard lock(session->streamMutex);
            session->playoutDelayNegotiated = true;
        }
        messages_.log("WebRTC RTP playout-delay extension: negotiated; immediate rendering requested");
    }
    peerConnection->setRemoteDescription(rtc::Description(sdp, "answer"));

    std::vector<PendingCandidate> pendingCandidates;
    {
        const std::lock_guard lock(session->candidateMutex);
        session->hasRemoteDescription = true;
        pendingCandidates.swap(session->pendingCandidates);
    }

    messages_.log("Received SDP answer");

    for (const auto& candidate : pendingCandidates) {
        peerConnection->addRemoteCandidate(
            rtc::Candidate(candidate.candidate, candidate.mid));
    }
}

void PeerSignaling::handleCandidate(const std::shared_ptr<Session>& session,
                                     std::uint64_t sessionId,
                                     std::string candidate,
                                     std::string mid)
{
    if (!session->isCurrent(sessionId)) {
        messages_.log("Ignored ICE candidate for inactive session "
            + std::to_string(sessionId));
        return;
    }
    const auto peerConnection = session->peerConnection;
    if (!peerConnection) {
        return;
    }

    messages_.log("Received ICE candidate");

    {
        const std::lock_guard lock(session->candidateMutex);
        if (!session->hasRemoteDescription) {
            session->pendingCandidates.push_back(
                {std::move(candidate), std::move(mid)});
            return;
        }
    }

    peerConnection->addRemoteCandidate(rtc::Candidate(std::move(candidate), std::move(mid)));
}

} // namespace gateway
