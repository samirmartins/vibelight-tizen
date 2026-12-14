#include "H264AnnexBReader.h"
#include "OpusFileReader.h"
#include "gateway/ApplicationArtworkCache.h"
#include "gateway/ArtworkTransfer.h"
#include "gateway/GatewayLifecycle.h"
#include "gateway/GatewayProtocol.h"
#include "gateway/ClientAuthorization.h"
#include "gateway/LanSignaling.h"
#include "gateway/SignalingConfiguration.h"
#include "gateway/GatewayArguments.h"
#include "gateway/TvPairing.h"
#include "gateway/PlatformShell.h"
#include "platform/PlatformPolicy.h"
#include "gateway/HostIdentity.h"
#include "gateway/PrivateRuntimeFile.h"
#include "gateway/WindowsGatewayUi.h"
#ifdef _WIN32
#include "gateway/WindowsUiStyle.h"
#else
#include "gateway/LinuxGatewayUi.h"
#endif
#include "gateway/SessionLease.h"
#include "gateway/ManagementIpcProtocol.h"
#include "gateway/ServiceIpcProtocol.h"
#ifdef _WIN32
#include "gateway/ManagementIpcClient.h"
#include "gateway/ServiceIpcServer.h"
#endif
#include "gateway/HostText.h"
#include "gateway/HostViewModel.h"
#include "gateway/LogRedaction.h"
#include "gateway/ReleaseCheck.h"
#include "gateway/TvLabels.h"
#include "gateway/UiPreferences.h"
#ifdef _WIN32
#include "gateway/WindowsServiceHost.h"
#endif
#include "media/MediaSender.h"
#include "media/OpusLayout.h"
#include "moonlight/MoonlightMediaBridge.h"
#include "moonlight/MoonlightVideoProfile.h"
#include "moonlight/control/MoonlightIdentity.h"
#include "moonlight/control/MoonlightPairing.h"
#include "moonlight/control/MoonlightSession.h"
#include "moonlight/control/SunshineHttpClient.h"
#include "moonlight/input/MoonlightInputBridge.h"
#include "platform/StreamingProcessPolicy.h"
#include "session/StreamSettings.h"
#include "webrtc/SamsungSdp.h"
#include "webrtc/WebRtcMediaSender.h"
#include "webrtc/VideoRetransmission.h"

#include <atomic>
#include <chrono>
#include <charconv>
#include <csignal>
#include <condition_variable>
#include <ctime>
#include <cstdint>
#include <deque>
#include <filesystem>
#include <fstream>
#include <functional>
#include <iostream>
#include <iterator>
#include <memory>
#include <mutex>
#include <optional>
#include <limits>
#include <sstream>
#include <stdexcept>
#include <string>
#include <string_view>
#include <system_error>
#include <thread>
#include <unordered_map>
#include <utility>
#include <variant>
#include <vector>

#include <nlohmann/json.hpp>
#include <openssl/evp.h>
#include <rtc/rtc.hpp>
#ifdef _WIN32
#include <shlobj.h>
#else
#include <unistd.h>
#endif
#include <curl/curl.h>

namespace {

using Json = nlohmann::json;

// What differs between the operating systems for the code below.
#ifdef _WIN32
using ReadyCallback = gateway::WindowsServiceHost::ReadyCallback;
std::string computerName() {
    wchar_t name[256]{};DWORD count=256;
    return GetComputerNameExW(ComputerNameDnsHostname,name,&count)?gateway::winui::utf8(name):"VibeLight PC";
}
std::string pathText(const std::filesystem::path& path) { return gateway::winui::utf8(path.wstring()); }
#else
using ReadyCallback = std::function<void()>;
std::string computerName() {
    char name[256]{};
    return gethostname(name,sizeof name-1)==0&&name[0]?std::string(name):std::string("VibeLight PC");
}
std::string pathText(const std::filesystem::path& path) { return path.string(); }
#endif

// Whether Sunshine has reported this PC's network adapter (its MAC) over an authenticated request: -1 not known,
// 0 not reported, 1 reported. Shared by every gateway run in this process, so stopping and starting the gateway does
// not forget it, and a positive answer is never replaced by a later empty one (the TV may already have stored it).
std::atomic<int> g_hostMacReported{-1};
void noteHostMac(bool reported)
{
    if (reported) g_hostMacReported.store(1);
    else { int unknown = -1; g_hostMacReported.compare_exchange_strong(unknown, 0); }
}

// Wall-clock seconds for the labels and the stream card shown in the gateway window.
std::int64_t unixNow()
{
    return std::chrono::duration_cast<std::chrono::seconds>(std::chrono::system_clock::now().time_since_epoch()).count();
}

constexpr std::uint8_t VideoPayloadType = gateway::WebRtcVideoPayloadType;
constexpr std::uint8_t AudioPayloadType = gateway::WebRtcAudioPayloadType;
constexpr double VideoFrameRate = 60.0;
constexpr std::uint32_t VideoRtpClockRate = gateway::WebRtcVideoRtpClockRate;
constexpr auto VideoSamplePath = "samples/test-720p60.h264";
constexpr auto AudioSamplePath = "samples/test-tone-48k-stereo.opus";
// Artwork is capped at 8 MiB before Base64 and JSON framing expand it for WebSocket transport.
constexpr std::size_t MaxGatewayWebSocketMessageSize = 12 * 1024 * 1024;
volatile std::sig_atomic_t ConsoleShutdownRequested = 0;

std::string base64Encode(const std::vector<std::uint8_t>& bytes)
{
    if (bytes.empty()) {
        return {};
    }

    std::string encoded(4 * ((bytes.size() + 2) / 3), '\0');
    const int size = EVP_EncodeBlock(
        reinterpret_cast<unsigned char*>(encoded.data()), bytes.data(), static_cast<int>(bytes.size()));
    if (size <= 0) {
        throw std::runtime_error("Unable to encode Sunshine application artwork");
    }
    encoded.resize(static_cast<std::size_t>(size));
    return encoded;
}

int runningSunshineApplicationId(const gateway::moonlight::SunshineServerInfo& serverInfo)
{
    return gateway::moonlight::SunshineHttpClient::runningApplicationId(serverInfo);
}

void requestShutdown(int)
{
    ConsoleShutdownRequested = 1;
}

std::string_view videoMediaSection(std::string_view sdp)
{
    const auto videoPosition = sdp.find("m=video ");
    if (videoPosition == std::string_view::npos) {
        return {};
    }

    const auto nextMediaPosition = sdp.find("\r\nm=", videoPosition + 1);
    return sdp.substr(videoPosition,
                      nextMediaPosition == std::string_view::npos
                          ? std::string_view::npos
                          : nextMediaPosition - videoPosition);
}

bool hasDataChannelApplicationSection(std::string_view sdp)
{
    const auto application = sdp.find("m=application ");
    return application != std::string_view::npos
        && sdp.find("webrtc-datachannel", application) != std::string_view::npos
        && sdp.find("a=sctp-port:", application) != std::string_view::npos;
}

enum class MediaSourceMode {
    Test,
    Moonlight,
};

enum class ProgramHostMode {
    Console,
    Service,
};

struct ProgramOptions {
    std::optional<std::uint16_t> gatewayPort;
    bool managedUi = false;
    bool lanWebSocket = false;
    bool startupLaunch = false;
    std::string tlsPassword;
    MediaSourceMode sourceMode = MediaSourceMode::Test;
    std::optional<std::string> host;
    std::string application = "Desktop";
    bool pair = false;
    ProgramHostMode hostMode = ProgramHostMode::Console;
    std::optional<std::filesystem::path> dataDirectory;
    bool dataDirectoryExplicit = false;
    std::optional<std::filesystem::path> migrationSourceDirectory;
    std::filesystem::path tlsCertificate;
    std::filesystem::path tlsKey;
    std::filesystem::path clientTokenFile;
    std::filesystem::path tvTrustFile;
    bool pairTv = false;
    bool diagnostics = false;
};

ProgramOptions parseProgramOptions(int argc, char** argv)
{
    ProgramOptions options;
    if(gateway::managedGatewayInvocation(argc,argv)){
        options.managedUi=true;options.lanWebSocket=true;options.sourceMode=MediaSourceMode::Moonlight;
        for(int index=1;index<argc;++index){const std::string_view argument(argv[index]);
            if(argument=="--manage")continue;
            if(argument=="--startup"){options.startupLaunch=true;continue;}
            if(argument.starts_with("--port=")){options.gatewayPort=gateway::gatewayPort(argument.substr(7));continue;}
            if(argument.starts_with("--data-dir=")&&argument.size()>11){options.dataDirectory=std::filesystem::path(std::u8string(argument.begin()+11,argument.end()));continue;}
            throw std::invalid_argument("Managed mode accepts --manage, --startup, --port and an optional private --data-dir");}
        return options;
    }
    for (int index = 1; index < argc; ++index) {
        const std::string_view argument(argv[index]);
        if (argument.starts_with("--port=")) {
            options.gatewayPort=gateway::gatewayPort(argument.substr(7));
        } else if (argument == "--source=test") {
            options.sourceMode = MediaSourceMode::Test;
        } else if (argument == "--source=moonlight") {
            options.sourceMode = MediaSourceMode::Moonlight;
        } else if (argument.starts_with("--host=") && argument.size() > 7) {
            options.host = std::string(argument.substr(7));
        } else if (argument.starts_with("--app=") && argument.size() > 6) {
            options.application = std::string(argument.substr(6));
        } else if (argument == "--pair") {
            options.pair = true;
        } else if (argument == "--console") {
            options.hostMode = ProgramHostMode::Console;
        } else if (argument == "--service") {
            options.hostMode = ProgramHostMode::Service;
        } else if (argument.starts_with("--data-dir=") && argument.size() > 11) {
            options.dataDirectory = std::filesystem::path(argument.substr(11));
            options.dataDirectoryExplicit = true;
        } else if (argument.starts_with("--migrate-data-from=") && argument.size() > 20) {
            options.migrationSourceDirectory = std::filesystem::path(argument.substr(20));
        } else if (argument.starts_with("--tls-cert=")) {
            options.tlsCertificate = argument.substr(11);
        } else if (argument.starts_with("--tls-key=")) {
            options.tlsKey = argument.substr(10);
        } else if (argument.starts_with("--client-token-file=")) {
            options.clientTokenFile = argument.substr(20);
        } else if (argument.starts_with("--tv-trust-file=")) {
            options.tvTrustFile = argument.substr(16);
        } else if (argument == "--pair-tv") {
            options.pairTv = true;
        } else if (argument == "--diagnostics") {
            options.diagnostics = true;
        } else if (argument == "--lan-websocket") {
            options.lanWebSocket = true;
        } else {
            throw std::invalid_argument(
                "Usage: moonlight_webrtc [--source=test|--source=moonlight] "
                "[--host=<host>] [--app=<name>] [--pair] [--console|--service] "
                "[--data-dir=<path>] [--migrate-data-from=<path>] "
                "[--tls-cert=<path>] [--tls-key=<path>] [--client-token-file=<path>] "
                "[--tv-trust-file=<path>] [--pair-tv] [--diagnostics] [--lan-websocket] [--port=1..65535]");
        }
    }

    if (options.sourceMode != MediaSourceMode::Moonlight
        && (options.host || options.application != "Desktop" || options.pair || options.dataDirectory
            || options.migrationSourceDirectory)) {
        throw std::invalid_argument(
            "--host, --app, --pair, and --data-dir require --source=moonlight");
    }
    if (options.pairTv && (options.hostMode == ProgramHostMode::Service || options.pair || options.tvTrustFile.empty())) {
        throw std::invalid_argument("--pair-tv requires --tv-trust-file and a foreground console, without --pair");
    }
    if (options.pair && options.hostMode == ProgramHostMode::Service) {
        throw std::invalid_argument("--pair cannot run as a Windows service");
    }
    if (options.migrationSourceDirectory) {
        if (options.sourceMode != MediaSourceMode::Moonlight || !options.dataDirectory) {
            throw std::invalid_argument(
                "--migrate-data-from requires --source=moonlight and an explicit --data-dir");
        }
        if (options.hostMode == ProgramHostMode::Service || options.pair || options.host) {
            throw std::invalid_argument(
                "--migrate-data-from cannot be combined with --service, --pair, or --host");
        }
    }
    if (options.hostMode == ProgramHostMode::Service) {
        if (options.sourceMode != MediaSourceMode::Moonlight) {
            throw std::invalid_argument("--service requires --source=moonlight");
        }
        options.dataDirectory = gateway::moonlight::MoonlightIdentity::resolveStorageDirectory(
            options.dataDirectory, gateway::moonlight::MoonlightDataDirectoryMode::Service);
    }
    return options;
}

struct PendingCandidate {
    std::string candidate;
    std::string mid;
};

struct Session {
    std::string tvDeviceId; // Written/read under the server's client registry mutex.
    ~Session()
    {
        if (inputBridge) {
            inputBridge->shutdown();
        }
        stopStreaming();
    }

    void requestStreamingStop()
    {
        {
            const std::lock_guard lock(streamMutex);
            stopRequested = true;
        }
        streamCondition.notify_all();
    }

    void stopStreaming()
    {
        requestStreamingStop();
        if (streamingThread.joinable()) {
            streamingThread.join();
        }
    }

    std::shared_ptr<rtc::WebSocket> socket;
    std::uint64_t clientId = 0;
    std::atomic<bool> authorized = false;
    std::atomic<bool> pairingRequested = false;
    std::chrono::steady_clock::time_point authenticationDeadline =
        std::chrono::steady_clock::now() + std::chrono::seconds(10);
    std::shared_ptr<rtc::PeerConnection> peerConnection;
    std::shared_ptr<rtc::Track> videoTrack;
    std::shared_ptr<rtc::Track> audioTrack;
    std::shared_ptr<rtc::DataChannel> controlChannel;
    std::shared_ptr<rtc::DataChannel> gamepadChannel;
    std::shared_ptr<gateway::WebRtcMediaSender> mediaSender;
    std::shared_ptr<rtc::RtpPacketizationConfig> videoRtpConfiguration;
    std::shared_ptr<gateway::moonlight::MoonlightSession> moonlightSession;
    std::shared_ptr<gateway::moonlight::MoonlightInputBridge> inputBridge;
    std::uint32_t videoRtpStartTimestamp = 0;
    std::uint32_t audioRtpStartTimestamp = 0;
    std::uint64_t sessionId = 0;
    gateway::StreamSettings settings = gateway::defaultStreamSettings();
    std::optional<int> applicationId;
    std::string applicationTitle;      // Shown in the gateway window while streaming.
    std::int64_t streamStartedAt = 0;
    std::atomic<bool> streamingActive = false;

    std::mutex sendMutex;
    std::mutex candidateMutex;
    bool hasRemoteDescription = false;
    std::vector<PendingCandidate> pendingCandidates;

    std::mutex streamMutex;
    std::mutex teardownMutex;
    std::condition_variable streamCondition;
    std::deque<bool> pendingConnectionWarnings;
    // What the gateway learned about the media path, sent once to the TV for its diagnosis record.
    bool playoutDelayNegotiated = false;
    std::string networkPriority = "not-applied";
    bool mediaFactsPending = false;
    bool peerConnected = false;
    bool videoTrackOpen = false;
    bool audioTrackOpen = false;
    bool stopRequested = false;
    bool hostOperationActive = false;
    bool resumeOnly = false;
    std::atomic<bool> videoKeyframeRequested = false;
    std::atomic<std::uint64_t> keyframeRequestCount = 0;
    std::atomic<bool> malformedGamepadMessageReported = false;
    std::thread streamingThread;
};

using Logger = std::function<void(const std::string&)>;

class SignalingServer {
public:
    explicit SignalingServer(const ProgramOptions& options, Logger logger)
        : sourceMode_(options.sourceMode)
        , moonlightOptions_{options.host, options.application}
        , explicitMoonlightHost_(options.host.has_value())
        , identity_(sourceMode_ == MediaSourceMode::Moonlight
                        ? std::make_unique<gateway::moonlight::MoonlightIdentity>(
                            gateway::moonlight::MoonlightIdentity::resolveStorageDirectory(
                                options.dataDirectory,
                                options.hostMode == ProgramHostMode::Service
                                    ? gateway::moonlight::MoonlightDataDirectoryMode::Service
                                    : gateway::moonlight::MoonlightDataDirectoryMode::Console))
                        : nullptr)
        , logger_(std::move(logger))
        , diagnostics_(options.diagnostics)
        , authorization_(options.clientTokenFile.empty() ? std::nullopt :
            std::make_optional(gateway::ClientAuthorization::fromFile(options.clientTokenFile)))
        , tvPairing_(options.tvTrustFile.empty() ? nullptr : std::make_unique<gateway::TvPairing>(options.tvTrustFile))
        , tvLabels_(options.tvTrustFile.empty() ? nullptr : std::make_unique<gateway::TvLabels>(options.tvTrustFile.parent_path() / "tv-labels.private"))
        , tvApproval_(options.pairTv||options.managedUi||options.lanWebSocket ? std::make_unique<gateway::TvApproval>(options.tlsCertificate) : nullptr)
        , lanWebSocket_(options.lanWebSocket)
        , server_(makeServerConfiguration(options))
    {
        if (!authorization_ && !tvPairing_) throw std::invalid_argument("A private authorization store is required");
        if (options.pairTv) {
            openTvPairing();
            std::cout << "TV pairing is available for 15 minutes. Compare this certificate on the TV:\n"
                      << tvApproval_->fingerprint() << std::endl;
        }
        moonlightOptions_.allowUnavailableHostDisplayForHdr =
            options.hostMode == ProgramHostMode::Service;
        log("Moonlight WebRTC Gateway");
        server_.onClient([this](std::shared_ptr<rtc::WebSocket> socket) {
            acceptClient(std::move(socket));
        });

        if (sourceMode_ == MediaSourceMode::Test) {
            videoSource_ = std::make_unique<moonlight::H264AnnexBReader>(VideoSamplePath);
            audioSource_ = std::make_unique<moonlight::OpusFileReader>(AudioSamplePath);

            std::ostringstream message;
            message << "Loaded H.264 sample: " << videoSource_->accessUnits().size()
                    << " access units";
            log(message.str());
            message.str("");
            message.clear();
            message << "Loaded Opus sample: " << audioSource_->packets().size()
                    << " encoded packets";
            log(message.str());
        } else {
            if (!moonlightOptions_.host) {
                moonlightOptions_.host = identity_->configuredSunshineHost();
            }
            log("Moonlight source selected");
        }
        log(lanWebSocket_?"Authenticated LAN WebSocket signaling server started":"Authenticated TLS signaling server started");
        gateway::platform::setStreamNetworkPriorityLogger([this](const std::string& message) { log(message); });
    }

    ~SignalingServer()
    {
        gateway::platform::streamNetworkPriority().setDestination(std::nullopt);
        gateway::platform::setStreamNetworkPriorityLogger({});
        pairingCancel_.store(true);
        if (tvApproval_) tvApproval_->shutdown();
        server_.stop();
        if (pairingThread_.joinable()) {
            pairingThread_.join();
        }
        std::vector<std::shared_ptr<Session>> sessions;
        {
            const std::lock_guard lock(sessionMutex_);
            for (const auto& [id, session] : clients_) sessions.push_back(session);
            clients_.clear();
            activeSession_.reset();
        }
        for (const auto& session : sessions) {
            session->socket->resetCallbacks();
            stopActiveSession(session, false);
            session->socket->close();
        }
    }

    void wait(gateway::GatewayShutdownSignal& shutdown)
    {
        while (!shutdown.requested()) {
            expireAuthentication();
            if (ConsoleShutdownRequested) {
                shutdown.request();
                break;
            }
            shutdown.waitFor(std::chrono::milliseconds(200));
        }
    }

private:
    static rtc::WebSocketServer::Configuration makeServerConfiguration(const ProgramOptions& options)
    {
        return gateway::signalingConfiguration(options.gatewayPort.value_or(8000),options.lanWebSocket,
            options.tlsCertificate,options.tlsKey,options.tlsPassword,MaxGatewayWebSocketMessageSize);
    }

    void log(const std::string& message)
    {
        if (!diagnostics_) return;
        const std::lock_guard lock(logMutex_);
        logger_(message);
    }

    // Windows ignores the DSCP a socket asks for, so once the connection has chosen its media peer that peer is
    // reported to the network priority policy, which puts the media socket into an audio/video flow (one line in
    // the diagnostics log tells whether the system accepted it). The peer is forgotten when the connection ends.
    void markMediaPeer(const std::shared_ptr<Session>& session, rtc::PeerConnection::State state)
    {
        auto& priority = gateway::platform::streamNetworkPriority();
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
                        if (const auto destination = gateway::platform::parseFlowDestination(*address, *port)) {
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
                log("Network priority: the selected media peer is not an address literal; not marked");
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
            log(std::string("Network priority: not applied: ") + error.what());
        }
    }

    void acceptClient(std::shared_ptr<rtc::WebSocket> socket)
    {
        if(lanWebSocket_){
            const auto peer=socket->remoteAddress();
            if(!peer||!gateway::localSignalingPeer(*peer)){socket->close();return;}
        }
        auto session = std::make_shared<Session>();
        session->socket = std::move(socket);

        {
            const std::lock_guard lock(sessionMutex_);
            if (clients_.size() >= 16) {
                session->socket->close();
                return;
            }
            session->clientId = nextClientId_++;
            clients_.emplace(session->clientId, session);
        }

        const std::weak_ptr<Session> weakSession = session;

        session->socket->onOpen([this, weakSession] {
            if (const auto currentSession = weakSession.lock()) {
                log("WebSocket client connected");
                Json hello=lanWebSocket_?gateway::protocol::makeAuthenticationRequired(tvApproval_->fingerprint(),computerName())
                    :Json{{"version", 1}, {"type", "authentication-required"}};
                sendJson(currentSession,hello);
            }
        });

        session->socket->onClosed([this, weakSession] {
            if (const auto currentSession = weakSession.lock()) {
                log("WebSocket client disconnected");
                closeSession(currentSession);
            }
        });

        session->socket->onError([this](const std::string& error) {
            log("WebSocket error: " + error);
        });

        session->socket->onMessage(
            [this, weakSession](rtc::message_variant data) {
                if (!std::holds_alternative<std::string>(data)) {
                    return;
                }

                if (const auto currentSession = weakSession.lock()) {
                    handleMessage(currentSession, std::get<std::string>(std::move(data)));
                }
            });
    }

    void expireAuthentication()
    {
        std::vector<std::shared_ptr<Session>> expired;
        std::vector<std::shared_ptr<Session>> stopped;
        const auto now = std::chrono::steady_clock::now();
        {
            const std::lock_guard lock(sessionMutex_);
            for (const auto& [id, session] : clients_) {
                if (!session->authorized.load() && (session->pairingRequested.load()
                        ? !tvPairing_->active(session->clientId, now)
                        : now >= session->authenticationDeadline))
                    expired.push_back(session);
                const std::lock_guard streamLock(session->streamMutex);
                if (session->sessionId && session->stopRequested && !session->hostOperationActive)
                    stopped.push_back(session);
            }
        }
        for (const auto& session : expired) session->socket->close();
        for (const auto& session : stopped) stopActiveSession(session, false);
    }

    bool acquireSession(const std::shared_ptr<Session>& session)
    {
        if (!session->authorized.load() || !lease_.acquire(session->clientId)) {
            sendJson(session, gateway::protocol::makeError(
                "start-session", "gateway-busy", "Another client owns the active session"));
            return false;
        }
        const std::lock_guard lock(sessionMutex_);
        activeSession_ = session;
        return true;
    }

    bool isCurrentSession(const std::shared_ptr<Session>& session,
                          std::uint64_t sessionId)
    {
        const std::lock_guard lock(session->streamMutex);
        return session->authorized.load()&&session->sessionId == sessionId && sessionId != 0;
    }

    void createPeerConnection(const std::shared_ptr<Session>& session,
                              std::uint64_t sessionId,
                              const gateway::StreamSettings& settings)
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
                log(message.str());

                if (const auto currentSession = weakSession.lock();
                    currentSession && isCurrentSession(currentSession, sessionId)) {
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
            log(message.str());
        });

        peerConnection->onLocalDescription(
            [this, weakSession, sessionId, settings](rtc::Description description) {
                if (description.type() != rtc::Description::Type::Offer) {
                    return;
                }

                if (const auto currentSession = weakSession.lock();
                    currentSession && isCurrentSession(currentSession, sessionId)) {
                    const std::string sdp = std::string(description);
                    if (!gateway::hasValidSamsungGameModeImageAttribute(sdp, settings)
                        || (gateway::offersH264Fallback(settings)
                            && !gateway::hasValidSamsungGameModeImageAttribute(
                                sdp, settings, gateway::H264FallbackPayloadType))) {
                        log("Samsung Game Mode SDP imageattr validation failed");
                        sendSessionStatus(currentSession,
                                          "error",
                                          "Invalid Samsung Game Mode SDP imageattr");
                        currentSession->requestStreamingStop();
                        return;
                    }
                    if (!gateway::hasExpectedVideoCodec(
                            sdp, settings.codec, VideoPayloadType)) {
                        log("WebRTC SDP video codec validation failed");
                        sendSessionStatus(currentSession,
                                          "error",
                                          "WebRTC SDP does not contain the requested video codec");
                        currentSession->requestStreamingStop();
                        return;
                    }
                    if (!gateway::hasExpectedHevcFormatParameters(
                            sdp, settings, VideoPayloadType)) {
                        log("WebRTC SDP HEVC Main10 fmtp validation failed");
                        sendSessionStatus(currentSession,
                                          "error",
                                          "WebRTC SDP does not contain the requested HEVC Main10 profile");
                        currentSession->requestStreamingStop();
                        return;
                    }
                    if (!hasDataChannelApplicationSection(sdp)) {
                        log("WebRTC data-channel SDP validation failed");
                        sendSessionStatus(currentSession,
                                          "error",
                                          "Missing WebRTC data-channel SDP section");
                        currentSession->requestStreamingStop();
                        return;
                    }

                    log("Samsung Game Mode SDP imageattr enabled");
                    log("WebRTC data-channel application section enabled");
                    log("Outgoing SDP validated");
                    sendJson(currentSession,
                             gateway::protocol::makeOffer(sessionId, sdp));
                    log("Sent SDP offer");
                }
            });

        peerConnection->onLocalCandidate(
            [this, weakSession, sessionId](rtc::Candidate candidate) {
            if (const auto currentSession = weakSession.lock();
                currentSession && isCurrentSession(currentSession, sessionId)) {
                const std::string candidateText = candidate.candidate();
                sendJson(currentSession,
                         gateway::protocol::makeCandidate(
                             sessionId, candidateText, candidate.mid()));
                log("Sent ICE candidate");
            }
        });

        auto inputBridge = std::make_shared<gateway::moonlight::MoonlightInputBridge>(
            diagnostics_ ? Logger([this](const std::string& message) { log(message); }) : Logger{},
            [this, weakSession, sessionId](const std::string& message) {
                const auto currentSession = weakSession.lock();
                if (!currentSession || !isCurrentSession(currentSession, sessionId)) {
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
            peerConnection->createDataChannel("control", controlChannelOptions);
        log("Control DataChannel configured: ordered, reliable");

        session->controlChannel->onOpen([this] {
            log("Control DataChannel opened");
        });
        session->controlChannel->onClosed([this, weakSession, inputBridge, sessionId] {
            log("Control DataChannel closed");
            if (const auto currentSession = weakSession.lock();
                currentSession && isCurrentSession(currentSession, sessionId)) {
                inputBridge->onTransportClosed();
            }
        });
        session->controlChannel->onError(
            [this, weakSession, inputBridge, sessionId](const std::string& error) {
            log("Control DataChannel error: " + error);
            if (const auto currentSession = weakSession.lock();
                currentSession && isCurrentSession(currentSession, sessionId)) {
                inputBridge->onTransportClosed();
            }
        });
        session->controlChannel->onMessage(
            [this, weakSession, inputBridge, sessionId](rtc::message_variant data) {
            const auto currentSession = weakSession.lock();
            if (!currentSession || !isCurrentSession(currentSession, sessionId)
                || !std::holds_alternative<std::string>(data)) {
                return;
            }
            if (!inputBridge->handleControlMessage(
                    std::get<std::string>(std::move(data)))) {
                log("Rejected malformed gamepad control message");
            }
        });

        rtc::DataChannelInit gamepadChannelOptions;
        gamepadChannelOptions.reliability.unordered = true;
        gamepadChannelOptions.reliability.maxRetransmits = 0;
        session->gamepadChannel =
            peerConnection->createDataChannel("gamepad", gamepadChannelOptions);
        log("Gamepad DataChannel configured: unordered, maxRetransmits=0");

        session->gamepadChannel->onOpen([this] {
            log("Gamepad DataChannel opened");
        });
        session->gamepadChannel->onClosed([this, weakSession, inputBridge, sessionId] {
            log("Gamepad DataChannel closed");
            if (const auto currentSession = weakSession.lock();
                currentSession && isCurrentSession(currentSession, sessionId)) {
                inputBridge->onTransportClosed();
            }
        });
        session->gamepadChannel->onError(
            [this, weakSession, inputBridge, sessionId](const std::string& error) {
            log("Gamepad DataChannel error: " + error);
            if (const auto currentSession = weakSession.lock();
                currentSession && isCurrentSession(currentSession, sessionId)) {
                inputBridge->onTransportClosed();
            }
        });
        session->gamepadChannel->onMessage(
            [this, weakSession, inputBridge, sessionId](rtc::message_variant data) {
            const auto currentSession = weakSession.lock();
            if (!currentSession || !isCurrentSession(currentSession, sessionId)
                || !std::holds_alternative<std::string>(data)) {
                return;
            }
            if (!inputBridge->handleGamepadMessage(
                    std::get<std::string>(std::move(data)))
                && !currentSession->malformedGamepadMessageReported.exchange(true)) {
                log("Rejected malformed or stale gamepad state message");
            }
        });

        auto mediaTracks = gateway::addWebRtcMediaTracks(
            *peerConnection, settings,
            [this, weakSession, sessionId] {
            if (const auto currentSession = weakSession.lock();
                currentSession && isCurrentSession(currentSession, sessionId)) {
                if (diagnostics_) {
                    const auto requestNumber = currentSession->keyframeRequestCount.fetch_add(
                                                   1, std::memory_order_relaxed)
                        + 1;
                    log("RTCP PLI/FIR received: keyframe requested (#"
                        + std::to_string(requestNumber) + ")");
                }

                if (sourceMode_ == MediaSourceMode::Moonlight) {
                    std::shared_ptr<gateway::moonlight::MoonlightSession> moonlightSession;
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
                currentSession && isCurrentSession(currentSession, sessionId)) {
                {
                    const std::lock_guard lock(currentSession->streamMutex);
                    currentSession->videoTrackOpen = true;
                }
                log("Video track opened");
                currentSession->streamCondition.notify_all();
            }
        });

        session->videoTrack->onClosed([this, weakSession, sessionId] {
            if (const auto currentSession = weakSession.lock();
                currentSession && isCurrentSession(currentSession, sessionId)) {
                currentSession->requestStreamingStop();
            }
        });

        session->audioTrack->onOpen([this, weakSession, sessionId] {
            if (const auto currentSession = weakSession.lock();
                currentSession && isCurrentSession(currentSession, sessionId)) {
                {
                    const std::lock_guard lock(currentSession->streamMutex);
                    currentSession->audioTrackOpen = true;
                }
                log("Audio track opened");
                currentSession->streamCondition.notify_all();
            }
        });

        session->audioTrack->onClosed([this, weakSession, sessionId] {
            if (const auto currentSession = weakSession.lock();
                currentSession && isCurrentSession(currentSession, sessionId)) {
                currentSession->requestStreamingStop();
            }
        });

        session->mediaSender = std::make_shared<gateway::WebRtcMediaSender>(
            session->videoTrack, session->audioTrack, settings.codec);

        session->streamingThread = std::thread([this, weakSession, sessionId] {
            if (const auto currentSession = weakSession.lock();
                currentSession && isCurrentSession(currentSession, sessionId)) {
                if (sourceMode_ == MediaSourceMode::Moonlight) {
                    streamMoonlightMedia(currentSession);
                } else {
                    streamTestMedia(*currentSession);
                }
            }
        });

        peerConnection->setLocalDescription();
    }

    bool waitForMediaTracks(Session& session)
    {
        std::unique_lock lock(session.streamMutex);
        const bool ready = session.streamCondition.wait_for(lock, std::chrono::seconds(15), [&session] {
            return session.stopRequested
                || (session.peerConnected && session.videoTrackOpen && session.audioTrackOpen);
        });
        if (!ready) {
            session.stopRequested = true;
        }
        return ready && !session.stopRequested;
    }

    void streamMoonlightMedia(const std::shared_ptr<Session>& session)
    {
        if (!waitForMediaTracks(*session)) {
            sendSessionStatus(session, "error", "Media negotiation cancelled or timed out");
            return;
        }

        // For the whole Moonlight session, keep the gateway out of Windows background
        // power/timer throttling and above ordinary game priority; restored on exit.
        const auto processPolicy = streamingPolicy_.acquire();
        sendSessionStatus(session, "connecting-sunshine");
        auto options = configuredMoonlightOptions();
        options.applicationId = session->applicationId;
        options.settings = session->settings;
        options.resumeOnly = session->resumeOnly;

        auto moonlightSession = std::make_shared<gateway::moonlight::MoonlightSession>(
            *session->mediaSender,
            *identity_,
            std::move(options),
            diagnostics_ ? Logger([this](const std::string& message) { log(message); }) : Logger{},
            [weakSession = std::weak_ptr<Session>(session)] {
                if (const auto currentSession = weakSession.lock()) {
                    currentSession->requestStreamingStop();
                }
            },
            [weakInputBridge = std::weak_ptr<gateway::moonlight::MoonlightInputBridge>(
                 session->inputBridge)](std::uint16_t controllerNumber,
                                        std::uint16_t lowFrequencyMotor,
                                        std::uint16_t highFrequencyMotor) {
                if (const auto inputBridge = weakInputBridge.lock()) {
                    inputBridge->handleRumble(controllerNumber,
                                               lowFrequencyMotor,
                                               highFrequencyMotor);
                }
            },
            [weakInputBridge = std::weak_ptr<gateway::moonlight::MoonlightInputBridge>(
                 session->inputBridge)](std::uint16_t controllerNumber,
                                        std::uint16_t leftTriggerMotor,
                                        std::uint16_t rightTriggerMotor) {
                if (const auto inputBridge = weakInputBridge.lock()) {
                    inputBridge->handleTriggerRumble(controllerNumber,
                                                      leftTriggerMotor,
                                                      rightTriggerMotor);
                }
            });
        {
            const std::lock_guard lock(session->streamMutex);
            session->moonlightSession = moonlightSession;
        }
        // Forward Moonlight's own poor/okay transition to the TV banner. This is
        // the same status callback the 4.0.4 client uses; no diagnostic sampler
        // is involved and a closed socket must not break the receive thread.
        moonlightSession->setConnectionStatusHandler(
            [weakSession = std::weak_ptr<Session>(session)](bool poor) {
                const auto currentSession = weakSession.lock();
                if (!currentSession || !currentSession->streamingActive.load()) {
                    return;
                }
                // Queue only: the control-stream callback must never wait on the
                // TV socket or format a message. The streaming thread delivers FIFO.
                {
                    const std::lock_guard lock(currentSession->streamMutex);
                    if (currentSession->pendingConnectionWarnings.size() >= 4) {
                        currentSession->pendingConnectionWarnings.pop_front();
                    }
                    currentSession->pendingConnectionWarnings.push_back(poor);
                }
                currentSession->streamCondition.notify_one();
            });

        try {
            sendSessionStatus(session, "starting-moonlight");
            moonlightSession->start();
            session->inputBridge->setMoonlightSessionActive(true);
            {
                const std::lock_guard lock(session->streamMutex);
                session->streamingActive = true;
                session->streamStartedAt = unixNow();
            }
            sendSessionStatus(session, "streaming");
            std::unique_lock lock(session->streamMutex);
            // Every 2 s the PC's encode time per frame goes to the TV's diagnosis (0.1.2).
            constexpr auto hostStatsPeriod = std::chrono::seconds(2);
            auto nextHostStats = std::chrono::steady_clock::now() + hostStatsPeriod;
            while (!session->stopRequested) {
                const bool signalled = session->streamCondition.wait_until(lock, nextHostStats, [&session] {
                    return session->stopRequested
                        || !session->pendingConnectionWarnings.empty()
                        || session->mediaFactsPending;
                });
                if (session->stopRequested) {
                    break;
                }
                if (!signalled) {
                    nextHostStats = std::chrono::steady_clock::now() + hostStatsPeriod;
                    lock.unlock();
                    const auto window = moonlightSession->takeHostProcessing();
                    if (window.frames > 0) {
                        try {
                            sendJson(session, gateway::protocol::makeHostStats(
                                window.frames, window.meanMs, window.maxMs));
                        } catch (const std::exception& error) {
                            log("Host stats delivery failed: " + std::string(error.what()));
                        }
                    }
                    lock.lock();
                    continue;
                }
                if (session->mediaFactsPending) {
                    session->mediaFactsPending = false;
                    const bool negotiated = session->playoutDelayNegotiated;
                    const std::string priority = session->networkPriority;
                    lock.unlock();
                    try {
                        sendJson(session, gateway::protocol::makeMediaFacts(negotiated, priority));
                    } catch (const std::exception& error) {
                        log("Media facts delivery failed: " + std::string(error.what()));
                    }
                    lock.lock();
                    continue;
                }
                const bool poor = session->pendingConnectionWarnings.front();
                session->pendingConnectionWarnings.pop_front();
                lock.unlock();
                try {
                    sendJson(session,
                             gateway::protocol::makeConnectionStatus(poor));
                } catch (const std::exception& error) {
                    log("Connection warning delivery failed: "
                        + std::string(error.what()));
                }
                lock.lock();
            }
        } catch (const std::exception& error) {
            log("Moonlight streaming error: " + std::string(error.what()));
            sendSessionStatus(session, "error", error.what());
            session->requestStreamingStop();
        }

        session->inputBridge->setMoonlightSessionActive(false);
        moonlightSession->stop();
        {
            const std::lock_guard lock(session->streamMutex);
            session->streamingActive = false;
            session->moonlightSession.reset();
        }
        log("Moonlight streaming stopped");
    }

    void streamTestMedia(Session& session)
    {
        if (!waitForMediaTracks(session)) {
            return;
        }

        log("Video streaming started");
        log("Audio streaming started");

        using Clock = std::chrono::steady_clock;
        const auto streamStart = Clock::now();
        auto nextVideoReport = streamStart + std::chrono::seconds(1);
        auto nextAudioReport = streamStart + std::chrono::seconds(1);
        std::uint64_t videoFramesSent = 0;
        std::uint64_t videoBytesSent = 0;
        std::uint64_t audioPacketsSent = 0;
        std::uint64_t audioBytesSent = 0;
        std::size_t videoFrameIndex = 0;
        std::size_t audioPacketIndex = 0;
        std::uint64_t audioSamplesSent = 0;
        std::chrono::microseconds audioElapsed{0};

        while (true) {
            {
                const std::lock_guard lock(session.streamMutex);
                if (session.stopRequested || !session.peerConnected || !session.videoTrackOpen
                    || !session.audioTrackOpen) {
                    break;
                }
            }

            const std::chrono::duration<double> videoTimestamp(
                static_cast<double>(videoFramesSent) / VideoFrameRate);
            const std::chrono::duration<double> audioTimestamp = audioElapsed;
            const bool sendVideo = videoTimestamp <= audioTimestamp;
            const std::chrono::duration<double> mediaTimestamp =
                sendVideo ? videoTimestamp : audioTimestamp;
            const auto sendTime = streamStart
                + std::chrono::duration_cast<Clock::duration>(mediaTimestamp);

            {
                std::unique_lock lock(session.streamMutex);
                if (session.streamCondition.wait_until(lock, sendTime, [&session] {
                        return session.stopRequested || !session.peerConnected
                            || !session.videoTrackOpen || !session.audioTrackOpen;
                    })) {
                    break;
                }
            }

            try {
                if (sendVideo) {
                    const bool keyframeRequested = session.videoKeyframeRequested.exchange(
                        false, std::memory_order_relaxed);
                    bool idrScheduled = false;
                    if (keyframeRequested) {
                        const auto idrIndex = videoSource_->firstIdrAccessUnitIndex();
                        if (idrIndex) {
                            videoFrameIndex = *idrIndex;
                            idrScheduled = true;
                        }
                    }

                    const auto& accessUnit = videoSource_->accessUnits()[videoFrameIndex];
                    const auto rtpTimestamp = session.videoRtpStartTimestamp
                        + static_cast<std::uint32_t>(
                            (videoFramesSent * VideoRtpClockRate)
                            / static_cast<std::uint64_t>(VideoFrameRate));
                    const auto* frameBegin = reinterpret_cast<const std::byte*>(accessUnit.data());
                    session.mediaSender->sendVideoAccessUnit(gateway::VideoCodec::H264,
                        gateway::VideoAccessUnit(frameBegin, frameBegin + accessUnit.size()), rtpTimestamp);

                    ++videoFramesSent;
                    videoBytesSent += accessUnit.size();
                    ++videoFrameIndex;

                    if (idrScheduled) {
                        log("H.264 IDR sent in response to RTCP PLI/FIR");
                    } else if (keyframeRequested) {
                        log("RTCP PLI/FIR response unavailable: sample has no H.264 IDR");
                    }

                    if (videoFrameIndex == videoSource_->accessUnits().size()) {
                        videoFrameIndex = 0;
                        log("Video loop restarted");
                    }
                } else {
                    const auto& packet = audioSource_->packets()[audioPacketIndex];
                    const auto rtpTimestamp = session.audioRtpStartTimestamp
                        + static_cast<std::uint32_t>(audioSamplesSent);
                    session.mediaSender->sendOpusPacket(packet, rtpTimestamp);

                    ++audioPacketsSent;
                    audioBytesSent += packet.size();
                    const auto packetDuration = audioSource_->packetDuration(audioPacketIndex);
                    const auto packetSampleCount =
                        audioSource_->packetSampleCounts()[audioPacketIndex];
                    audioElapsed += packetDuration;
                    audioSamplesSent += packetSampleCount;
                    ++audioPacketIndex;

                    if (audioPacketIndex == audioSource_->packets().size()) {
                        audioPacketIndex = 0;
                        log("Audio loop restarted");
                    }
                }
            } catch (const std::exception& error) {
                log("Media streaming error: " + std::string(error.what()));
                session.requestStreamingStop();
                break;
            }

            const auto now = Clock::now();
            if (now >= nextVideoReport) {
                std::ostringstream message;
                message << "Video streaming: " << videoFramesSent << " frames sent, "
                        << videoBytesSent << " bytes";
                log(message.str());

                do {
                    nextVideoReport += std::chrono::seconds(1);
                } while (nextVideoReport <= now);
            }
            if (now >= nextAudioReport) {
                std::ostringstream message;
                message << "Audio streaming: " << audioPacketsSent << " packets sent, "
                        << audioBytesSent << " bytes";
                log(message.str());

                do {
                    nextAudioReport += std::chrono::seconds(1);
                } while (nextAudioReport <= now);
            }
        }

        log("Video streaming stopped");
        log("Audio streaming stopped");
    }

    gateway::protocol::GatewayStatus gatewayStatus(
        const std::shared_ptr<Session>& session)
    {
        gateway::protocol::GatewayStatus status;
        {
            const std::lock_guard lock(session->streamMutex);
            status.sessionActive = lease_.owner().has_value();
        }

        if (sourceMode_ == MediaSourceMode::Test) {
            return status;
        }

        try {
            const auto detected = gateway::moonlight::MoonlightSession::detectSunshine(
                *identity_, configuredMoonlightOptions().host, [this](const std::string& message) {
                    log(message);
                });
            status.sunshineDetected = true;
            status.sunshinePaired = detected.pairedHost.has_value()
                && detected.serverInfo.pairStatus == 1;
            if (!detected.serverInfo.hostname.empty()) {
                status.gatewayName = detected.serverInfo.hostname;
            }
            if (!detected.serverInfo.mac.empty()) status.hostMac = detected.serverInfo.mac;
            if (status.sunshinePaired) noteHostMac(!detected.serverInfo.mac.empty());
            const int runningAppId = runningSunshineApplicationId(detected.serverInfo);
            if (runningAppId != 0) {
                status.runningAppId = std::to_string(runningAppId);
            }
        } catch (const std::exception& error) {
            log("Sunshine status unavailable: " + std::string(error.what()));
        }
        return status;
    }

    std::vector<gateway::protocol::Application> loadApplications(std::string* sourceId = nullptr,
                                                                 int* serverCodecModeSupport = nullptr)
    {
        if (sourceMode_ == MediaSourceMode::Test) {
            if (sourceId) *sourceId = "test-source";
            return {{"test", "Test Media"}};
        }

        const auto detected = gateway::moonlight::MoonlightSession::detectSunshine(
            *identity_, configuredMoonlightOptions().host, [this](const std::string& message) {
                log(message);
            });
        if (!detected.pairedHost || detected.serverInfo.pairStatus != 1) {
            throw std::runtime_error("Moonlight WebRTC Gateway is not paired with Sunshine");
        }

        gateway::moonlight::SunshineHttpClient client(*identity_, detected.address);
        client.setHttpsPort(detected.serverInfo.httpsPort);
        client.setPinnedServerCertificate(
            detected.pairedHost->serverCertificatePem);

        const int runningAppId = runningSunshineApplicationId(detected.serverInfo);
        if (serverCodecModeSupport) *serverCodecModeSupport = detected.serverInfo.serverCodecModeSupport;
        const auto sunshineApplications = client.getAppList();
        if (sourceId) *sourceId = detected.serverInfo.uniqueId;
        std::vector<gateway::protocol::Application> result;
        std::unordered_map<std::string, std::string> titles;
        for (const auto& application : sunshineApplications) {
            const std::string& appId = application.id;
            const auto cached = artworkCache_.find(detected.serverInfo.uniqueId, appId);
            result.push_back({appId,
                              application.title,
                              cached && cached->available,
                              application.id == std::to_string(runningAppId)});
            titles[detected.serverInfo.uniqueId + '\n' + appId] = application.title;
        }
        {
            const std::lock_guard lock(applicationTitleMutex_);
            applicationTitles_.insert(titles.begin(), titles.end());
        }
        return result;
    }

    void sendArtwork(const std::shared_ptr<Session>& session,
                     const gateway::protocol::GetAppArtworkRequest& request,
                     bool available, std::string_view mimeType = {},
                     const std::vector<std::uint8_t>& bytes = {})
    {
        if (request.requestId) {
            const std::vector<std::uint8_t> empty;
            gateway::sendArtworkChunks(request.appId, *request.requestId, mimeType,
                available ? bytes : empty,
                [this, &session](const Json& message) { sendJson(session, message); });
        } else {
            sendJson(session, gateway::protocol::makeAppArtwork(request.appId, available,
                mimeType, available ? base64Encode(bytes) : ""));
        }
    }

    void sendApplicationArtwork(
        const std::shared_ptr<Session>& session,
        const gateway::protocol::GetAppArtworkRequest& request)
    {
        if (sourceMode_ == MediaSourceMode::Test) {
            sendArtwork(session, request, false);
            return;
        }

        std::string hostId;
        try {
            const auto detected = gateway::moonlight::MoonlightSession::detectSunshine(
                *identity_, configuredMoonlightOptions().host, [this](const std::string& message) {
                    log(message);
                });
            if (!detected.pairedHost || detected.serverInfo.pairStatus != 1) {
                throw std::runtime_error("Moonlight WebRTC Gateway is not paired with Sunshine");
            }
            hostId = detected.serverInfo.uniqueId;
            if (request.sourceId && *request.sourceId != hostId) {
                sendArtwork(session, request, false);
                return; // Never cache/display another Sunshine host's cover under a stale catalog.
            }

            gateway::moonlight::SunshineHttpClient client(*identity_, detected.address);
            client.setHttpsPort(detected.serverInfo.httpsPort);
            client.setPinnedServerCertificate(detected.pairedHost->serverCertificatePem);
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
            log("[Artwork] App: " + application->title);
            log("[Artwork] Sunshine applist ID: " + application->id);
            log("[Artwork] Requested appasset ID: " + request.appId);
            log("[Artwork] URL: " + target);

            auto artwork = artworkCache_.find(hostId, request.appId);
            if (!artwork) {
                const auto sunshineArtwork = client.getAppArtwork(request.appId);
                artwork = gateway::ApplicationArtwork{
                    true, sunshineArtwork.mimeType, sunshineArtwork.bytes};
                artworkCache_.store(hostId, request.appId, *artwork);
                log("[Artwork] HTTP status: " + std::to_string(sunshineArtwork.httpStatus));
                log("[Artwork] Content-Type: " + sunshineArtwork.mimeType);
                log("[Artwork] Bytes received: "
                    + std::to_string(sunshineArtwork.bytes.size()));
            } else {
                log("[Artwork] Cache hit: " + request.appId);
                log("[Artwork] Content-Type: " + artwork->mimeType);
                log("[Artwork] Bytes received: " + std::to_string(artwork->bytes.size()));
            }

            if (artwork->available) {
                sendArtwork(session, request, true, artwork->mimeType, artwork->bytes);
            } else {
                sendArtwork(session, request, false);
            }
        } catch (const std::exception& error) {
            log("Sunshine artwork unavailable for application " + request.appId + ": "
                + error.what());
            if (!hostId.empty()) {
                artworkCache_.store(hostId, request.appId, {});
            }
            sendArtwork(session, request, false);
        }
    }

public:
    std::vector<std::string> authorizedTvs()const{return tvPairing_?tvPairing_->devices():std::vector<std::string>{};}
    std::vector<gateway::TvInfo> tvInfos()const{
        std::vector<gateway::TvInfo> result;if(!tvLabels_)return result;
        for(const auto& [id,label]:tvLabels_->all())result.push_back({id,label.name,label.pairedAt,label.lastSeen});return result;}
    void renameTv(const std::string& id,const std::string& name){
        const auto devices=authorizedTvs();
        if(!tvLabels_||std::find(devices.begin(),devices.end(),id)==devices.end())throw std::invalid_argument("Select an authorized TV to rename");
        tvLabels_->rename(id,name);}
    // The stream being served, for the gateway window. Sessions are copied first: the registry lock is never held
    // while a stream lock is taken.
    std::optional<gateway::StreamInfo> streamSummary(){
        std::vector<std::shared_ptr<Session>> sessions;
        {const std::lock_guard lock(sessionMutex_);for(const auto& [client,session]:clients_)sessions.push_back(session);}
        for(const auto& session:sessions){
            const std::lock_guard lock(session->streamMutex);
            if(!session->streamingActive.load())continue;
            gateway::StreamInfo info;info.tvId=session->tvDeviceId;info.game=session->applicationTitle;
            info.codec=std::string(gateway::videoCodecName(session->settings.codec));info.width=session->settings.width;
            info.height=session->settings.height;info.fps=session->settings.fps;info.bitrateKbps=session->settings.bitrateKbps;
            info.hdr=session->settings.hdr;info.startedAt=session->streamStartedAt;return info;
        }
        return std::nullopt;}
    std::optional<bool> hostMacReported()const{const int value=g_hostMacReported.load();return value<0?std::nullopt:std::optional<bool>(value==1);}
    std::string configuredHostAddress()const{return configuredMoonlightOptions().host.value_or("localhost");}
    gateway::managementipc::Result localManagement(const gateway::managementipc::Command& command){
        if(command.type==gateway::managementipc::CommandType::PairStatus)return handleManagementCommand(command);
        {const std::lock_guard lock(pairingMutex_);if(pairingInProgress_)
            return {false,"pairing-in-progress","Finish Sunshine pairing before changing or checking the host"};}
        constexpr auto admin=std::numeric_limits<std::uint64_t>::max();
        if(!lease_.acquire(admin))return {false,"stream-active","Disconnect the active stream before changing or checking Sunshine"};
        try{auto result=handleManagementCommand(command);lease_.release(admin);return result;}
        catch(...){lease_.release(admin);throw;}
    }
    void openTvPairing(){
        if(!tvPairing_||!tvApproval_)throw std::runtime_error("TV pairing unavailable");
        tvPairing_->open(gateway::TvPairing::Clock::now());
    }
    void closeTvPairing(){if(tvPairing_)tvPairing_->close();}
    std::uint64_t tvPairingRemaining()const{return tvPairing_?static_cast<std::uint64_t>(tvPairing_->remaining(gateway::TvPairing::Clock::now()).count()):0;}
    void revokeTv(const std::string& id){
        std::vector<std::shared_ptr<Session>> revoked;
        {const std::lock_guard lock(sessionMutex_);tvPairing_->revoke(id);if(tvLabels_)try{tvLabels_->forget(id);}catch(...){}
            for(const auto& [client,session]:clients_)if(session->tvDeviceId==id){session->authorized.store(false);revoked.push_back(session);}}
        for(const auto& session:revoked){session->requestStreamingStop();stopActiveSession(session,false);session->socket->close();}
    }
    gateway::managementipc::Result handleManagementCommand(
        const gateway::managementipc::Command& command)
    {
        if (sourceMode_ != MediaSourceMode::Moonlight) {
            return {false, "unsupported-source", "Sunshine management requires the Moonlight source"};
        }
        if (command.type == gateway::managementipc::CommandType::SetHost) {
            if (!gateway::moonlight::MoonlightIdentity::isValidSunshineHost(command.host)) {
                return {false, "invalid-host", "Enter a hostname or IPv4 address without a URL or port"};
            }
            try {
                g_hostMacReported.store(-1); // Another host: ask it again.
                identity_->saveConfiguredSunshineHost(command.host);
                if (!explicitMoonlightHost_) {
                    std::lock_guard lock(moonlightOptionsMutex_);
                    moonlightOptions_.host = command.host;
                }
                return {true, "saved", explicitMoonlightHost_
                    ? "Host saved; the explicit --host value remains active until restart"
                    : "Sunshine host saved"};
            } catch (const std::exception&) {
                return {false, "persistence-failed", "Unable to save the Sunshine host"};
            }
        }

        if (command.type == gateway::managementipc::CommandType::PairStatus) {
            std::lock_guard lock(pairingMutex_);
            return pairingResult_;
        }

        if (command.type == gateway::managementipc::CommandType::Pair) {
            return startPairing();
        }

        if (command.type == gateway::managementipc::CommandType::Unpair) {
            return unpairConfiguredHost();
        }

        if (command.type != gateway::managementipc::CommandType::Test) {
            return {false, "unsupported-command", "Unsupported Sunshine management command"};
        }
        try {
            const auto detected = gateway::moonlight::MoonlightSession::detectSunshine(
                *identity_, configuredMoonlightOptions().host, [](const std::string&) {});
            if (!detected.pairedHost || detected.serverInfo.pairStatus != 1) {
                return {false, "not-paired", "Sunshine is reachable but this Gateway is not paired"};
            }
            noteHostMac(!detected.serverInfo.mac.empty());
            log(std::string("Sunshine host MAC for Wake-on-LAN: ") + (detected.serverInfo.mac.empty() ? "not reported" : "reported"));
            gateway::moonlight::SunshineHttpClient client(*identity_, detected.address);
            client.setHttpsPort(detected.serverInfo.httpsPort);
            client.setPinnedServerCertificate(detected.pairedHost->serverCertificatePem);
            (void)client.getServerInfo(true, std::chrono::seconds(5));
            return {true, "reachable", "Sunshine is reachable and its pinned TLS connection succeeded"};
        } catch (const std::exception& error) {
            const std::string detail = error.what();
            const bool tls = detail.find("certificate") != std::string::npos
                || detail.find("SSL") != std::string::npos || detail.find("TLS") != std::string::npos;
            const bool protocol = detail.find("XML") != std::string::npos
                || detail.find("status") != std::string::npos;
            return {false, tls ? "tls-pinning-failed" : protocol ? "protocol-failed" : "unreachable",
                    tls ? "Sunshine TLS or certificate pinning failed" : protocol
                        ? "Sunshine responded with an invalid protocol response"
                        : "Sunshine is unreachable"};
        }
    }

    gateway::serviceipc::StatusSnapshot localServiceStatus()
    {
        gateway::serviceipc::StatusSnapshot snapshot;
        std::shared_ptr<Session> session;
        {
            const std::lock_guard lock(sessionMutex_);
            session = activeSession_;
        }
        if (session) {
            const std::lock_guard lock(session->streamMutex);
            snapshot.sessionActive = session->sessionId != 0;
            snapshot.connectedTvClients = session->socket && session->socket->isOpen() ? 1U : 0U;
        } else {
            snapshot.sessionActive = false;
            snapshot.connectedTvClients = 0;
        }

        if (sourceMode_ == MediaSourceMode::Test) {
            return snapshot;
        }

        const auto moonlightOptions = configuredMoonlightOptions();
        if (moonlightOptions.host) {
            snapshot.sunshineHost = *moonlightOptions.host;
        }

        try {
            const auto detected = gateway::moonlight::MoonlightSession::detectSunshine(
                *identity_, moonlightOptions.host, [](const std::string&) {});
            snapshot.sunshineConnected = true;
            snapshot.sunshinePaired = detected.pairedHost.has_value()
                && detected.serverInfo.pairStatus == 1;
            if (!detected.serverInfo.hostname.empty()) {
                snapshot.sunshineHost = detected.serverInfo.hostname;
            }
            const int runningAppId = runningSunshineApplicationId(detected.serverInfo);
            if (runningAppId != 0) {
                snapshot.runningApplicationId = std::to_string(runningAppId);
                const std::string cacheKey = detected.serverInfo.uniqueId + '\n' + *snapshot.runningApplicationId;
                {
                    const std::lock_guard lock(applicationTitleMutex_);
                    if (const auto cached = applicationTitles_.find(cacheKey); cached != applicationTitles_.end()) {
                        snapshot.runningApplicationName = cached->second;
                    }
                }
            }
        } catch (const std::exception&) {
            snapshot.sunshineConnected = false;
        }
        return snapshot;
    }

private:
    gateway::managementipc::Result startPairing()
    {
        bool joinFinishedPairing = false;
        {
            std::lock_guard lock(pairingMutex_);
            if (pairingInProgress_) {
                return {false, "pairing-in-progress", "Pairing is already in progress"};
            }
            joinFinishedPairing = pairingThread_.joinable();
        }
        if (joinFinishedPairing) pairingThread_.join();

        try {
            const auto detected = gateway::moonlight::MoonlightSession::detectSunshine(
                *identity_, configuredMoonlightOptions().host, [](const std::string&) {});
            if (detected.pairedHost && detected.serverInfo.pairStatus == 1) {
                return {false, "already-paired", "This Gateway is already paired with Sunshine"};
            }
            if (detected.serverInfo.pairStatus == 1) {
                return {false, "pairing-state-unknown", "Sunshine reports pairing but local trust is unavailable; pairing was not replaced"};
            }

            const std::string pin = gateway::moonlight::MoonlightPairing::generatePin();
            {
                std::lock_guard lock(pairingMutex_);
                pairingInProgress_ = true;
                pairingResult_ = {false, "pairing-in-progress", "Pairing is in progress"};
            }
            pairingThread_ = std::thread([this, detected, pin] {
                gateway::managementipc::Result result;
                try {
                    gateway::moonlight::SunshineHttpClient client(*identity_, detected.address);
                    client.setCancellationFlag(&pairingCancel_);
                    client.setHttpsPort(detected.serverInfo.httpsPort);
                    gateway::moonlight::MoonlightPairing pairing(*identity_, client);
                    const auto outcome = pairing.pair(detected.serverInfo.appVersion, pin);
                    if (outcome.result == gateway::moonlight::MoonlightPairing::Result::IncorrectPin) {
                        result = {false, "incorrect-pin", "Sunshine rejected the pairing PIN"};
                    } else if (outcome.result == gateway::moonlight::MoonlightPairing::Result::AlreadyInProgress) {
                        result = {false, "pairing-busy", "Sunshine is already handling another pairing request"};
                    } else if (outcome.result != gateway::moonlight::MoonlightPairing::Result::Paired) {
                        result = {false, "pairing-failed", "Sunshine pairing did not complete"};
                    } else {
                        gateway::moonlight::PairedSunshineHost host{
                            detected.serverInfo.uniqueId, detected.serverInfo.hostname, detected.address,
                            detected.serverInfo.httpsPort, outcome.serverCertificatePem};
                        identity_->savePairedHost(host);
                        client.setPinnedServerCertificate(outcome.serverCertificatePem);
                        const auto verified = client.getServerInfo(true, std::chrono::seconds(5));
                        result = verified.pairStatus == 1
                            ? gateway::managementipc::Result{true, "paired", "Sunshine pairing completed"}
                            : gateway::managementipc::Result{false, "pairing-unverified", "Sunshine did not confirm the new pairing"};
                    }
                } catch (const std::exception&) {
                    result = {false, "pairing-failed", "Sunshine pairing failed"};
                }
                {
                    std::lock_guard lock(pairingMutex_);
                    pairingResult_ = std::move(result);
                    pairingInProgress_ = false;
                }
            });
            return {true, "pairing-started", "Enter this PIN in Sunshine to continue pairing", pin};
        } catch (const std::exception&) {
            return {false, "unreachable", "Sunshine is unreachable"};
        }
    }

    gateway::managementipc::Result unpairConfiguredHost()
    {
        {
            const std::lock_guard lock(sessionMutex_);
            if (activeSession_) {
                const std::lock_guard streamLock(activeSession_->streamMutex);
                if (activeSession_->sessionId != 0) {
                    return {false, "active-session", "Disconnect or stop the active stream before unpairing"};
                }
            }
        }
        try {
            const auto detected = gateway::moonlight::MoonlightSession::detectSunshine(
                *identity_, configuredMoonlightOptions().host, [](const std::string&) {});
            if (!detected.pairedHost || detected.serverInfo.pairStatus != 1) {
                return {false, "not-paired", "This Gateway is not paired with Sunshine"};
            }
            gateway::moonlight::SunshineHttpClient client(*identity_, detected.address);
            client.setHttpsPort(detected.serverInfo.httpsPort);
            client.setPinnedServerCertificate(detected.pairedHost->serverCertificatePem);
            if (!identity_->removePairedHost(detected.serverInfo.uniqueId)) {
                return {false, "local-trust-missing", "Local Sunshine trust was already unavailable"};
            }
            return {true, "local-unpaired", "Local Sunshine trust was removed; Sunshine has no remote unpair endpoint"};
        } catch (const std::exception& error) {
            log("Local Sunshine trust removal failed: " + std::string(error.what()));
            return {false, "unpair-failed", "Local Sunshine trust was preserved"};
        }
    }

    gateway::moonlight::MoonlightSessionOptions configuredMoonlightOptions() const
    {
        const std::lock_guard lock(moonlightOptionsMutex_);
        return moonlightOptions_;
    }

    void sendInitialState(const std::shared_ptr<Session>& session)
    {
        sendJson(session, gateway::protocol::makeGatewayStatus(gatewayStatus(session)));
        auto capabilities=gateway::protocol::makeCapabilities();
        if(sourceMode_!=MediaSourceMode::Moonlight)capabilities.erase("sessionRecovery");
        sendJson(session,capabilities);
        sendJson(session, gateway::protocol::makeSessionStatus("idle"));
    }

    void sendApplications(const std::shared_ptr<Session>& session)
    {
        try {
            std::string sourceId;
            const auto applications = loadApplications(&sourceId);
            sendJson(session, gateway::protocol::makeApps(applications, sourceId));
            log("Sent " + std::to_string(applications.size())
                + " Sunshine applications");
        } catch (const std::exception& error) {
            sendJson(session,
                     gateway::protocol::makeError(
                         "get-apps", "sunshine-unavailable", error.what()));
        }
    }

    void sendSessionStatus(const std::shared_ptr<Session>& session,
                           std::string_view state,
                           std::string_view detail = {})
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

    void sendHostSessionStatus(const std::shared_ptr<Session>& session,
                               std::string_view state,
                               std::optional<std::string> runningAppId = std::nullopt,
                               std::optional<std::string> targetAppId = std::nullopt,
                               std::string_view detail = {})
    {
        sendJson(session,
                 gateway::protocol::makeHostSessionStatus(
                     state,
                     std::move(runningAppId),
                     std::move(targetAppId),
                     detail.empty()
                         ? std::nullopt
                         : std::optional<std::string>(detail)));
    }

    void startSession(
        const std::shared_ptr<Session>& session,
        const gateway::protocol::StartSessionRequest& request,bool resumeOnly=false)
    {
        if(resumeOnly&&sourceMode_!=MediaSourceMode::Moonlight){
            sendJson(session,gateway::protocol::makeError("resume-session","unsupported-test-source","Resume requires a running Moonlight application"));return;
        }
        if (sourceMode_ == MediaSourceMode::Test
            && (request.settings.codec != gateway::VideoCodec::H264 || request.settings.audioChannels != 2)) {
            sendJson(session,
                     gateway::protocol::makeError(
                         "start-session",
                         "unsupported-test-source",
                         "The built-in test source contains H.264 and stereo audio only"));
            return;
        }
        {
            const std::lock_guard lock(session->streamMutex);
            if (session->hostOperationActive) {
                sendJson(session,
                         gateway::protocol::makeError(
                             "start-session",
                             "host-operation-active",
                             "Wait for the current Sunshine operation to complete"));
                return;
            }
            if (session->sessionId != 0 || session->peerConnection) {
                sendJson(session,
                         gateway::protocol::makeError(
                             "start-session",
                             "session-active",
                             "Stop the active session before starting another"));
                return;
            }
        }

        if (!acquireSession(session)) return;

        std::optional<int> numericApplicationId;
        std::string applicationTitle;
        auto settings = request.settings;
        try {
            int serverCodecModeSupport = 0;
            const auto applications = loadApplications(nullptr, &serverCodecModeSupport);
            if (sourceMode_ == MediaSourceMode::Moonlight) {
                settings = gateway::moonlight::settingsForHostCodecs(settings, serverCodecModeSupport);
                if (settings.codec != request.settings.codec)
                    log("Sunshine does not advertise HEVC; starting in H.264");
            }
            const auto application = std::ranges::find_if(
                applications, [&request](const auto& candidate) {
                    return candidate.id == request.appId;
                });
            if (application == applications.end()) {
                throw std::runtime_error("Selected Sunshine application no longer exists");
            }
            applicationTitle = application->title;

            if (sourceMode_ == MediaSourceMode::Moonlight) {
                int value = 0;
                const auto result = std::from_chars(
                    request.appId.data(),
                    request.appId.data() + request.appId.size(),
                    value);
                if (result.ec != std::errc()
                    || result.ptr != request.appId.data() + request.appId.size()
                    || value < 0) {
                    throw std::runtime_error("Invalid Sunshine application ID");
                }
                numericApplicationId = value;
            }
        } catch (const std::exception& error) {
            lease_.release(session->clientId);
            sendJson(session,
                     gateway::protocol::makeError(
                         "start-session", "invalid-application", error.what()));
            return;
        }

        const auto sessionId = nextSessionId_.fetch_add(1, std::memory_order_relaxed);
        log("Validated session settings: app=" + applicationTitle + ", video="
            + std::to_string(settings.width) + "x"
            + std::to_string(settings.height) + "@"
            + std::to_string(settings.fps) + ", codec="
            + std::string(gateway::videoCodecName(settings.codec))
            + ", bitrate=" + std::to_string(settings.bitrateKbps)
            + " kbps, HDR=" + (settings.hdr ? "ON" : "OFF")
            + ", audio=stereo 48000 Hz");
        {
            const std::lock_guard lock(session->streamMutex);
            session->sessionId = sessionId;
            session->settings = settings;
            session->applicationId = numericApplicationId;
            session->applicationTitle = applicationTitle;
            session->resumeOnly = resumeOnly;
            session->peerConnected = false;
            session->videoTrackOpen = false;
            session->audioTrackOpen = false;
            session->stopRequested = false;
            session->streamingActive = false;
        }
        {
            const std::lock_guard lock(session->candidateMutex);
            session->hasRemoteDescription = false;
            session->pendingCandidates.clear();
        }
        session->videoKeyframeRequested.store(false);
        session->keyframeRequestCount.store(0);
        session->malformedGamepadMessageReported.store(false);

        sendSessionStatus(session, "starting");
        sendSessionStatus(session, "starting-webrtc");
        try {
            createPeerConnection(session, sessionId, settings);
        } catch (const std::exception& error) {
            log("Session startup failed: " + std::string(error.what()));
            sendSessionStatus(session, "error", error.what());
            stopActiveSession(session, true);
        }
    }

    void stopActiveSession(const std::shared_ptr<Session>& session,
                           bool notifyClient)
    {
        const std::lock_guard teardownLock(session->teardownMutex);
        std::uint64_t sessionId = 0;
        std::shared_ptr<gateway::moonlight::MoonlightInputBridge> inputBridge;
        std::shared_ptr<rtc::PeerConnection> peerConnection;
        {
            const std::lock_guard lock(session->streamMutex);
            sessionId = session->sessionId;
            inputBridge = session->inputBridge;
            peerConnection = session->peerConnection;
        }

        if (sessionId == 0) {
            if (notifyClient) {
                sendJson(session, gateway::protocol::makeSessionStatus("idle"));
            }
            return;
        }

        if (notifyClient) {
            sendSessionStatus(session, "stopping");
        }
        if (inputBridge) {
            inputBridge->onTransportClosed();
        }
        session->stopStreaming();
        if (peerConnection) {
            peerConnection->close();
        }

        // Destroying a track waits for the RTC thread, which may be inside its onClosed callback,
        // and that callback takes streamMutex (isCurrentSession). The objects are therefore moved
        // out under the lock and destroyed only after it is released.
        std::shared_ptr<rtc::PeerConnection> releasedPeer;
        std::shared_ptr<rtc::Track> releasedVideo, releasedAudio;
        std::shared_ptr<rtc::DataChannel> releasedControl, releasedGamepad;
        std::shared_ptr<gateway::WebRtcMediaSender> releasedSender;
        std::shared_ptr<gateway::moonlight::MoonlightSession> releasedMoonlight;
        {
            const std::lock_guard lock(session->streamMutex);
            session->sessionId = 0;
            releasedPeer = std::move(session->peerConnection);
            releasedVideo = std::move(session->videoTrack);
            releasedAudio = std::move(session->audioTrack);
            releasedControl = std::move(session->controlChannel);
            releasedGamepad = std::move(session->gamepadChannel);
            releasedSender = std::move(session->mediaSender);
            releasedMoonlight = std::move(session->moonlightSession);
            session->inputBridge.reset();
            session->applicationId.reset();
            session->peerConnected = false;
            session->videoTrackOpen = false;
            session->audioTrackOpen = false;
            session->streamingActive = false;
        }
        releasedSender.reset();
        releasedVideo.reset();
        releasedAudio.reset();
        releasedControl.reset();
        releasedGamepad.reset();
        releasedPeer.reset();
        releasedMoonlight.reset();
        peerConnection.reset();
        inputBridge.reset();
        {
            const std::lock_guard lock(session->candidateMutex);
            session->hasRemoteDescription = false;
            session->pendingCandidates.clear();
        }

        log("Session " + std::to_string(sessionId) + " stopped; Gateway remains idle");
        {
            const std::lock_guard lock(session->streamMutex);
            if (!session->hostOperationActive) lease_.release(session->clientId);
        }
        if (notifyClient) {
            sendJson(session, gateway::protocol::makeSessionStatus("idle"));
            sendJson(session,
                     gateway::protocol::makeGatewayStatus(gatewayStatus(session)));
        }
    }

    bool beginHostOperation(const std::shared_ptr<Session>& session,
                            std::string_view requestType)
    {
        if (!acquireSession(session)) return false;
        const std::lock_guard lock(session->streamMutex);
        if (session->hostOperationActive) {
            sendJson(session,
                     gateway::protocol::makeError(
                         requestType,
                         "host-operation-active",
                         "A Sunshine session operation is already in progress"));
            return false;
        }
        session->hostOperationActive = true;
        return true;
    }

    void finishHostOperation(const std::shared_ptr<Session>& session, bool releaseLease = true)
    {
        const std::lock_guard lock(session->streamMutex);
        session->hostOperationActive = false;
        if (releaseLease && session->sessionId == 0) lease_.release(session->clientId);
    }

    bool waitForSunshineIdle(gateway::moonlight::SunshineHttpClient& client)
    {
        constexpr auto PollInterval = std::chrono::milliseconds(500);
        constexpr int PollAttempts = 20;
        for (int attempt = 0; attempt < PollAttempts; ++attempt) {
            const auto serverInfo = client.getServerInfo(true, std::chrono::seconds(5));
            if (runningSunshineApplicationId(serverInfo) == 0) {
                return true;
            }
            if (attempt + 1 < PollAttempts) {
                std::this_thread::sleep_for(PollInterval);
            }
        }
        return false;
    }

    void reconcileApplications(const std::shared_ptr<Session>& session)
    {
        sendApplications(session);
        sendJson(session, gateway::protocol::makeGatewayStatus(gatewayStatus(session)));
    }

    void stopOrSwitchHostSession(
        const std::shared_ptr<Session>& session,
        std::optional<gateway::protocol::StartSessionRequest> switchTarget)
    {
        const std::string requestType = switchTarget ? "switch-session" : "stop-host-session";
        if (sourceMode_ != MediaSourceMode::Moonlight) {
            sendJson(session,
                     gateway::protocol::makeError(
                         requestType,
                         "unsupported-test-source",
                         "Host session management requires the Moonlight source"));
            return;
        }
        if (!beginHostOperation(session, requestType)) {
            return;
        }

        try {
            const auto detected = gateway::moonlight::MoonlightSession::detectSunshine(
                *identity_, configuredMoonlightOptions().host, [this](const std::string& message) {
                    log(message);
                });
            if (!detected.pairedHost || detected.serverInfo.pairStatus != 1) {
                throw std::runtime_error("Moonlight WebRTC Gateway is not paired with Sunshine");
            }

            gateway::moonlight::SunshineHttpClient client(*identity_, detected.address);
            client.setHttpsPort(detected.serverInfo.httpsPort);
            client.setPinnedServerCertificate(detected.pairedHost->serverCertificatePem);

            const auto currentInfo = client.getServerInfo(true, std::chrono::seconds(5));
            const int runningAppId = runningSunshineApplicationId(currentInfo);
            const auto runningId = runningAppId == 0
                ? std::optional<std::string>{}
                : std::optional<std::string>(std::to_string(runningAppId));

            if (switchTarget) {
                const auto applications = client.getAppList();
                const auto target = std::ranges::find_if(
                    applications, [&switchTarget](const auto& application) {
                        return application.id == switchTarget->appId;
                    });
                if (target == applications.end()) {
                    throw std::runtime_error("Selected Sunshine application no longer exists");
                }
                if (runningId && *runningId == switchTarget->appId) {
                    sendHostSessionStatus(session,
                                          "resuming",
                                          runningId,
                                          switchTarget->appId);
                    finishHostOperation(session, false);
                    startSession(session, *switchTarget);
                    return;
                }
            }

            if (!runningId) {
                if (switchTarget) {
                    sendHostSessionStatus(session, "starting", std::nullopt, switchTarget->appId);
                    finishHostOperation(session, false);
                    startSession(session, *switchTarget);
                } else {
                    reconcileApplications(session);
                    sendHostSessionStatus(session, "stopped");
                    finishHostOperation(session);
                }
                return;
            }

            sendHostSessionStatus(session,
                                  switchTarget ? "switching" : "stopping",
                                  runningId,
                                  switchTarget
                                      ? std::optional<std::string>(switchTarget->appId)
                                      : std::nullopt);

            // A local WebRTC disconnect remains distinct from /cancel. Here it is only
            // performed because the explicit host-stop operation is about to cancel Sunshine.
            stopActiveSession(session, false);
            client.cancelRunningApplication();
            if (!waitForSunshineIdle(client)) {
                throw std::runtime_error(
                    "Sunshine still reports a running application after cancellation");
            }

            reconcileApplications(session);
            if (switchTarget) {
                sendHostSessionStatus(session, "starting", std::nullopt, switchTarget->appId);
                // Retain ownership across the explicit stop/start handoff.
                finishHostOperation(session, false);
                startSession(session, *switchTarget);
            } else {
                sendHostSessionStatus(session, "stopped");
                finishHostOperation(session);
            }
        } catch (const std::exception& error) {
            log("Sunshine host session operation failed: " + std::string(error.what()));
            reconcileApplications(session);
            sendHostSessionStatus(session, "failed", std::nullopt, std::nullopt, error.what());
            finishHostOperation(session);
        }
    }

    void refuseTvPairing(const std::shared_ptr<Session>& session,const std::string& nonce,
                        const char* code,const std::string& requestId={})
    {
        if(tvPairing_)tvPairing_->cancel(session->clientId);
        try{
            Json reply={{"version",1},{"type","pairing-error"},{"nonce",nonce},{"code",code}};
            if(!requestId.empty())reply["requestId"]=requestId;
            sendJson(session,reply);
        }catch(...){/* A failed transport cannot deliver an error, but must still close. */}
        session->socket->close();
    }

    bool handleTvPairing(const std::shared_ptr<Session>& session, const Json& message)
    {
        const auto type = message.value("type", "");
        if (type == "pairing-received" && session->pairingRequested.load()) {
            // This only releases the onboarding connection; it never authenticates it.
            session->socket->close();
            return true;
        }
        if (type != "pair-tv") return false;
        const auto now = gateway::TvPairing::Clock::now();
        if (session->pairingRequested.load() ||
            now >= session->authenticationDeadline || message.size() != 3 ||
            !message.contains("nonce") || !message["nonce"].is_string()) {
            session->socket->close(); return true;
        }
        const auto nonce=message["nonce"].get<std::string>();
        if(nonce.size()!=32||nonce.find_first_not_of("0123456789abcdef")!=std::string::npos){session->socket->close();return true;}
        if(!tvPairing_||!tvApproval_){refuseTvPairing(session,nonce,"pairing-unavailable");return true;}
        const auto request = tvPairing_->begin(session->clientId, nonce, now);
        if (!request) {
            refuseTvPairing(session,nonce,"pairing-unavailable");return true;
        }
        session->pairingRequested.store(true);
        const Json pendingMessage = {{"version", 1}, {"type", "pairing-pending"}, {"requestId", request->id},
            {"nonce", request->nonce}, {"code", request->code},
            {"expiresInMs", std::chrono::duration_cast<std::chrono::milliseconds>(request->deadline - now).count()}};
        const std::weak_ptr<Session> weakSession = session;
        const auto valid = [this, weakSession, request = *request] {
            const auto current = weakSession.lock();
            return current && current->socket->isOpen() &&
                tvPairing_->waiting(request.client, request.id, gateway::TvPairing::Clock::now());
        };
        const bool displayed = tvApproval_->show(request->code, valid, [this] { return tvPairingRemaining(); },
            [this, weakSession, pendingMessage] {
                const auto current = weakSession.lock();
                if (!current || !current->socket->isOpen()) throw std::runtime_error("Pairing cancelled");
                sendJson(current, pendingMessage);
            },
            [this, weakSession, request = *request](bool allowed) {
                const auto current = weakSession.lock();
                if (!current) { tvPairing_->cancel(request.client); return; }
                const char* failure=!allowed&&tvPairing_->waiting(request.client,request.id,gateway::TvPairing::Clock::now())?"pairing-denied":"pairing-closed";
                if (allowed && current->socket->isOpen()) {
                    std::optional<gateway::TvPairing::Credential> credential;
                    try{credential=tvPairing_->approve(request.client,request.id,gateway::TvPairing::Clock::now());}
                    catch(...){failure="pairing-pc-storage";}
                    if(credential){
                        if(tvLabels_)try{tvLabels_->paired(credential->deviceId,unixNow());}catch(...){}
                        try{
                            sendJson(current, {{"version", 1}, {"type", "pairing-approved"},
                                {"requestId", request.id}, {"nonce", request.nonce},
                                {"deviceId", credential->deviceId}, {"token", credential->token}});
                            return;
                        }catch(...){failure="pairing-closed";}
                    }
                }
                refuseTvPairing(current,request.nonce,failure,request.id);
            });
        if (!displayed) {
            refuseTvPairing(session,request->nonce,"pairing-pc-dialog");
        }
        return true;
    }

    void handleMessage(const std::shared_ptr<Session>& session, const std::string& text)
    {
        if (!session->authorized.load()) {
            bool accepted = false;
            try {
                if (text.size() <= 512) {
                    const auto message = Json::parse(text);
                    if (message.value("version", 0) == 1 && handleTvPairing(session, message)) return;
                    const std::lock_guard registryLock(sessionMutex_); // Serialize authentication with local revocation.
                    accepted = message.value("version", 0) == 1
                        && !session->pairingRequested.load()
                        && std::chrono::steady_clock::now() < session->authenticationDeadline
                        && message.value("type", "") == "authenticate"
                        && message.contains("token") && message["token"].is_string()
                        && (message.contains("deviceId")
                            ? (message["deviceId"].is_string() && tvPairing_ &&
                                tvPairing_->accepts(message["deviceId"].get_ref<const std::string&>(),
                                                   message["token"].get_ref<const std::string&>()))
                            : (authorization_ && authorization_->accepts(message["token"].get_ref<const std::string&>())));
                    if(accepted){session->tvDeviceId=message.value("deviceId",std::string{});session->authorized.store(true);
                        if(tvLabels_&&!session->tvDeviceId.empty())try{tvLabels_->seen(session->tvDeviceId,unixNow());}catch(...){}}
                }
            } catch (...) { accepted = false; }
            if (!accepted) {
                session->socket->close();
                return;
            }
            if(!session->authorized.load()){session->socket->close();return;}
            sendInitialState(session);
            return;
        }
        try {
            const auto message = gateway::protocol::parseClientMessage(text);
            if (std::holds_alternative<gateway::protocol::GetAppsRequest>(
                    message.payload)) {
                sendApplications(session);
            } else if (const auto* artwork =
                           std::get_if<gateway::protocol::GetAppArtworkRequest>(
                               &message.payload)) {
                sendApplicationArtwork(session, *artwork);
            } else if (const auto* start =
                           std::get_if<gateway::protocol::StartSessionRequest>(
                               &message.payload)) {
                startSession(session, *start);
            } else if(const auto* resume=std::get_if<gateway::protocol::ResumeSessionRequest>(&message.payload)){
                startSession(session,{resume->appId,resume->settings},true);
            } else if (std::holds_alternative<gateway::protocol::StopSessionRequest>(
                           message.payload)) {
                stopActiveSession(session, true);
            } else if (std::holds_alternative<gateway::protocol::StopHostSessionRequest>(
                           message.payload)) {
                stopOrSwitchHostSession(session, std::nullopt);
            } else if (const auto* switchRequest =
                           std::get_if<gateway::protocol::SwitchSessionRequest>(
                               &message.payload)) {
                stopOrSwitchHostSession(
                    session,
                    gateway::protocol::StartSessionRequest{
                        switchRequest->appId, switchRequest->settings});
            } else if (const auto* answer =
                           std::get_if<gateway::protocol::AnswerMessage>(
                               &message.payload)) {
                handleAnswer(session, answer->sessionId, answer->sdp);
            } else if (const auto* candidate =
                           std::get_if<gateway::protocol::CandidateMessage>(
                               &message.payload)) {
                handleCandidate(session,
                                candidate->sessionId,
                                candidate->candidate,
                                candidate->mid);
            }
        } catch (const gateway::protocol::ProtocolError& error) {
            log("Gateway protocol error: " + std::string(error.what()));
            sendJson(session,
                     gateway::protocol::makeError(
                         "unknown", error.code(), error.what()));
        } catch (const std::exception& error) {
            log("Gateway control error: " + std::string(error.what()));
            sendJson(session,
                     gateway::protocol::makeError(
                         "unknown", "internal-error", error.what()));
        }
    }

    void handleAnswer(const std::shared_ptr<Session>& session,
                      std::uint64_t sessionId,
                      const std::string& sdp)
    {
        if (!isCurrentSession(session, sessionId)) {
            log("Ignored SDP answer for inactive session " + std::to_string(sessionId));
            return;
        }
        const auto peerConnection = session->peerConnection;
        if (!peerConnection) {
            return;
        }

        log("Received SDP answer");
        const bool videoCodecAnswered = gateway::hasExpectedVideoCodec(sdp, session->settings.codec, VideoPayloadType)
            || (gateway::offersH264Fallback(session->settings)
                && gateway::hasExpectedVideoCodec(sdp, gateway::VideoCodec::H264, gateway::H264FallbackPayloadType));
        if (!videoCodecAnswered
            || !gateway::hasExpectedAudioLayout(sdp, session->settings, AudioPayloadType)) {
            sendSessionStatus(session, "error", "TV did not accept the selected video/audio format");
            session->requestStreamingStop();
            return;
        }
        // H.264 below 4K: High on 96 when the TV took it, else the Constrained Baseline fallback on 97.
        const auto videoPayloadType = gateway::negotiatedVideoPayloadType(sdp, session->settings);
        if (!videoPayloadType) {
            log("Tizen rejected the requested video SDP profile");
            sendSessionStatus(session,
                              "error",
                              session->settings.codec == gateway::VideoCodec::H264
                                  ? "Tizen did not negotiate the H.264 profile" : "Tizen did not negotiate HEVC Main10");
            session->requestStreamingStop();
            return;
        }
        if (*videoPayloadType != VideoPayloadType) {
            session->videoRtpConfiguration->payloadType = static_cast<std::uint8_t>(*videoPayloadType);
            log("Tizen refused H.264 High; sending Constrained Baseline on payload type "
                + std::to_string(*videoPayloadType));
        }
        if (session->settings.hdr) {
            if (session->settings.codec == gateway::VideoCodec::HEVC) {
            if (const auto levelId = gateway::hevcLevelId(sdp, VideoPayloadType)) {
                log("Tizen HEVC Main10 answer level-id=" + std::to_string(*levelId));
                const int offeredLevel = session->settings.width == 3840 ? 153 : 123;
                if (*levelId < offeredLevel) {
                    log("Tizen lowered the HEVC level-id from "
                        + std::to_string(offeredLevel) + " to "
                        + std::to_string(*levelId)
                        + "; continuing with physical decoder validation");
                }
            } else {
                log("Tizen HEVC Main10 answer level-id: unavailable");
            }
            }
            const auto colorSpaceId = gateway::videoExtensionId(
                sdp, gateway::WebRtcColorSpaceExtensionUri);
            if (colorSpaceId) {
                gateway::disableRtpColorSpace(session->videoRtpConfiguration);
                log("WebRTC RTP HDR color-space extension: NEGOTIATED BUT DISABLED for Tizen decoder compatibility, id="
                    + std::to_string(*colorSpaceId)
                    + "; relying on HEVC VUI/SEI metadata");
            } else {
                gateway::disableRtpColorSpace(session->videoRtpConfiguration);
                log("WebRTC RTP HDR color-space extension: NOT NEGOTIATED");
            }
        } else {
            gateway::disableRtpColorSpace(session->videoRtpConfiguration);
        }
        if (gateway::configureVideoPlayoutDelay(session->videoRtpConfiguration, sdp)) {
            {
                const std::lock_guard lock(session->streamMutex);
                session->playoutDelayNegotiated = true;
            }
            log("WebRTC RTP playout-delay extension: negotiated; immediate rendering requested");
        }
        peerConnection->setRemoteDescription(rtc::Description(sdp, "answer"));

        std::vector<PendingCandidate> pendingCandidates;
        {
            const std::lock_guard lock(session->candidateMutex);
            session->hasRemoteDescription = true;
            pendingCandidates.swap(session->pendingCandidates);
        }

        log("Received SDP answer");

        for (const auto& candidate : pendingCandidates) {
            peerConnection->addRemoteCandidate(
                rtc::Candidate(candidate.candidate, candidate.mid));
        }
    }

    void handleCandidate(const std::shared_ptr<Session>& session,
                         std::uint64_t sessionId,
                         std::string candidate,
                         std::string mid)
    {
        if (!isCurrentSession(session, sessionId)) {
            log("Ignored ICE candidate for inactive session "
                + std::to_string(sessionId));
            return;
        }
        const auto peerConnection = session->peerConnection;
        if (!peerConnection) {
            return;
        }

        log("Received ICE candidate");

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

    void sendJson(const std::shared_ptr<Session>& session, const Json& message)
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

    void closeSession(const std::shared_ptr<Session>& session)
    {
        if (tvPairing_) tvPairing_->cancel(session->clientId);
        stopActiveSession(session, false);

        const std::lock_guard lock(sessionMutex_);
        clients_.erase(session->clientId);
        lease_.release(session->clientId);
        if (activeSession_ == session) {
            activeSession_.reset();
        }
    }

    MediaSourceMode sourceMode_;
    gateway::moonlight::MoonlightSessionOptions moonlightOptions_;
    bool explicitMoonlightHost_ = false;
    mutable std::mutex moonlightOptionsMutex_;
    std::unique_ptr<gateway::moonlight::MoonlightIdentity> identity_;
    gateway::ApplicationArtworkCache artworkCache_;
    std::mutex applicationTitleMutex_;
    std::unordered_map<std::string, std::string> applicationTitles_;
    std::unique_ptr<moonlight::H264AnnexBReader> videoSource_;
    std::unique_ptr<moonlight::OpusFileReader> audioSource_;
    Logger logger_;
    std::mutex logMutex_;
    std::mutex sessionMutex_;
    std::shared_ptr<Session> activeSession_;
    std::unordered_map<std::uint64_t, std::shared_ptr<Session>> clients_;
    std::uint64_t nextClientId_ = 1;
    gateway::SessionLease lease_;
    bool diagnostics_ = false;
    std::optional<gateway::ClientAuthorization> authorization_;
    std::unique_ptr<gateway::TvPairing> tvPairing_;
    std::unique_ptr<gateway::TvLabels> tvLabels_; // Names and times only; never an authorization.
    std::unique_ptr<gateway::TvApproval> tvApproval_;
    bool lanWebSocket_ = false;
    std::mutex pairingMutex_;
    std::thread pairingThread_;
    bool pairingInProgress_ = false;
    std::atomic<bool> pairingCancel_{false};
    gateway::managementipc::Result pairingResult_{false, "not-started", "No pairing operation is active"};
    std::atomic<std::uint64_t> nextSessionId_ = 1;
    std::unique_ptr<gateway::platform::ProcessPolicyApi> processPolicyApi_ = gateway::platform::makeProcessPolicyApi();
    gateway::platform::StreamingProcessPolicy streamingPolicy_{
        *processPolicyApi_, [this](const std::string& message) { log(message); }};
    rtc::WebSocketServer server_;

};

int runMoonlightPairing(const ProgramOptions& options)
{
    gateway::moonlight::MoonlightIdentity identity(
        gateway::moonlight::MoonlightIdentity::resolveStorageDirectory(
            options.dataDirectory,
            options.hostMode == ProgramHostMode::Service
                ? gateway::moonlight::MoonlightDataDirectoryMode::Service
                : gateway::moonlight::MoonlightDataDirectoryMode::Console));
    const auto logger = [](const std::string& message) {
        std::cout << message << std::endl;
    };
    logger("Moonlight identity path: " + identity.storageDirectory().string());

    auto detected = gateway::moonlight::MoonlightSession::detectSunshine(
        identity, options.host, logger);
    auto httpClient = std::make_unique<gateway::moonlight::SunshineHttpClient>(
        identity, detected.address);
    httpClient->setHttpsPort(detected.serverInfo.httpsPort);
    if (detected.pairedHost) {
        httpClient->setPinnedServerCertificate(
            detected.pairedHost->serverCertificatePem);
    }

    if (detected.pairedHost && detected.serverInfo.pairStatus == 1) {
        logger("Moonlight client already paired");
    } else {
        const std::string pin = gateway::moonlight::MoonlightPairing::generatePin();
        std::cout << "====================================\n"
                  << "MOONLIGHT PAIRING PIN: " << pin << '\n'
                  << "Enter this PIN in Sunshine.\n"
                  << "====================================" << std::endl;

        gateway::moonlight::MoonlightPairing pairing(identity, *httpClient);
        const auto outcome = pairing.pair(detected.serverInfo.appVersion, pin);
        if (outcome.result
            == gateway::moonlight::MoonlightPairing::Result::IncorrectPin) {
            throw std::runtime_error("Sunshine rejected the Moonlight pairing PIN");
        }
        if (outcome.result
            == gateway::moonlight::MoonlightPairing::Result::AlreadyInProgress) {
            throw std::runtime_error("Sunshine is already handling another pairing request");
        }
        if (outcome.result != gateway::moonlight::MoonlightPairing::Result::Paired) {
            throw std::runtime_error("Sunshine pairing failed");
        }

        gateway::moonlight::PairedSunshineHost host{
            detected.serverInfo.uniqueId,
            detected.serverInfo.hostname,
            detected.address,
            detected.serverInfo.httpsPort,
            outcome.serverCertificatePem,
        };
        identity.savePairedHost(host);
        detected.pairedHost = host;
        httpClient->setPinnedServerCertificate(outcome.serverCertificatePem);

        const auto pairedServerInfo = httpClient->getServerInfo(true, std::chrono::seconds(5));
        if (pairedServerInfo.pairStatus != 1) {
            throw std::runtime_error(
                "Sunshine pairing completed but /serverinfo does not report paired");
        }
        detected.serverInfo = pairedServerInfo;
        logger("Moonlight pairing completed");
        logger("Sunshine certificate pinned");
    }

    auto applications = httpClient->getAppList();
    for (const auto& application : applications) {
        logger("Sunshine application: " + application.title + " (ID "
               + application.id + ")");
    }
    const auto* selectedApplication =
        gateway::moonlight::SunshineHttpClient::findApplication(
            applications, options.application);
    if (!selectedApplication) {
        throw std::runtime_error(
            "Requested Sunshine application was not found: " + options.application);
    }
    logger("Selected Sunshine application: " + selectedApplication->title + " (ID "
           + selectedApplication->id + ")");
    return 0;
}

class RuntimeLogger {
public:
    explicit RuntimeLogger(const ProgramOptions& options)
        : console_(options.hostMode == ProgramHostMode::Console)
        , enabled_(options.diagnostics)
    {
        if (!enabled_) return;
        if (options.hostMode == ProgramHostMode::Service) {
            const auto logPath = *options.dataDirectory / "gateway-service.log";
            const bool writeUtf8Bom = ensureUtf8LogEncoding(logPath);
            file_.open(logPath, std::ios::binary | std::ios::out | std::ios::app);
            if (!file_) {
                throw std::runtime_error("Unable to open service log: " + logPath.string());
            }
            if (writeUtf8Bom) {
                file_.write("\xEF\xBB\xBF", 3);
                file_.flush();
            }
        }
    }

    void operator()(const std::string& message)
    {
        if (!enabled_) return;
        std::lock_guard lock(mutex_);
        if (console_) {
            std::cout << message << std::endl;
        }
        if (file_) {
            file_ << message << '\n';
            file_.flush();
        }
    }

private:
    static bool ensureUtf8LogEncoding(const std::filesystem::path& path)
    {
        std::error_code error;
        if (!std::filesystem::exists(path, error)) {
            if (error) {
                throw std::runtime_error("Unable to inspect service log: " + path.string());
            }
            return true;
        }

        const auto size = std::filesystem::file_size(path, error);
        if (error) {
            throw std::runtime_error("Unable to inspect service log: " + path.string());
        }
        if (size == 0) {
            return true;
        }

        std::ifstream input(path, std::ios::binary);
        if (!input) {
            throw std::runtime_error("Unable to read service log: " + path.string());
        }
        const std::string contents(std::istreambuf_iterator<char>(input), {});
        if (contents.starts_with("\xEF\xBB\xBF")) {
            return false;
        }

        std::ofstream output(path, std::ios::binary | std::ios::trunc);
        if (!output) {
            throw std::runtime_error("Unable to update service log encoding: " + path.string());
        }
        output.write("\xEF\xBB\xBF", 3);
        output.write(contents.data(), static_cast<std::streamsize>(contents.size()));
        if (!output) {
            throw std::runtime_error("Unable to update service log encoding: " + path.string());
        }
        return false;
    }

    bool console_ = false;
    bool enabled_ = false;
    std::ofstream file_;
    std::mutex mutex_;
};

int runGatewayRuntime(const ProgramOptions& options,
                      gateway::GatewayShutdownSignal& shutdown,
                      RuntimeLogger& logger,
                      const ReadyCallback& ready)
{
    SignalingServer server(options, std::ref(logger));
#ifdef _WIN32
    std::unique_ptr<gateway::serviceipc::ServiceIpcServer> serviceIpc;
    std::unique_ptr<gateway::managementipc::ManagementIpcClient> managementIpc;
    if (options.hostMode == ProgramHostMode::Service) {
        serviceIpc = std::make_unique<gateway::serviceipc::ServiceIpcServer>(
            [&server] { return server.localServiceStatus(); });
        serviceIpc->start();
        logger("Local service IPC listening on \\\\.\\pipe\\MoonlightWebRTCGateway");
        managementIpc = std::make_unique<gateway::managementipc::ManagementIpcClient>(
            [&server](const gateway::managementipc::Command& command) {
                return server.handleManagementCommand(command);
            }, [&logger](const std::string& message) { logger(message); });
        managementIpc->start();
        logger("Management IPC client reconnecting to the interactive tray");
    }
#endif
    ready();
    server.wait(shutdown);
#ifdef _WIN32
    if (serviceIpc) {
        serviceIpc->stop();
    }
    if (managementIpc) {
        managementIpc->stop();
    }
#endif
    logger("Gateway runtime stopped");
    return 0;
}

struct ManagedRuntime {
    std::unique_ptr<SignalingServer> server;
    std::unique_ptr<gateway::GatewayShutdownSignal> shutdown;
    std::thread monitor;
    void start(const ProgramOptions& options,Logger logger){
        auto next=std::make_unique<SignalingServer>(options,std::move(logger));
        auto signal=std::make_unique<gateway::GatewayShutdownSignal>();
        auto thread=std::thread([owner=next.get(),stop=signal.get()]{owner->wait(*stop);});
        server=std::move(next);shutdown=std::move(signal);monitor=std::move(thread);
    }
    void stop(){if(shutdown)shutdown->request();if(monitor.joinable())monitor.join();server.reset();shutdown.reset();}
    ~ManagedRuntime(){stop();}
};

// The managed gateway's log on disk: one redacted line per entry (no address, MAC, token or fingerprint), bounded
// to about 1 MiB by starting over. Only its folder path is ever shown, so the user can attach it to a report.
class ManagedLog {
public:
    explicit ManagedLog(std::filesystem::path path):path_(std::move(path)){}
    void write(const std::string& line){
        const std::lock_guard lock(mutex_);
        try{
            if(!file_.is_open()||written_>1024*1024){file_.close();file_.open(path_,std::ios::binary|std::ios::trunc);written_=0;}
            const auto time=std::time(nullptr);char stamp[32]{};
            if(const auto* local=std::localtime(&time))std::strftime(stamp,sizeof stamp,"%Y-%m-%d %H:%M:%S ",local);
            const auto text=std::string(stamp)+gateway::redactLogLine(line.substr(0,2000))+"\n";
            file_<<text;file_.flush();written_+=text.size();
        }catch(...){}
    }
private:
    std::filesystem::path path_;std::mutex mutex_;std::ofstream file_;std::size_t written_=0;
};

// The desktop's display language, for the automatic choice.
std::string windowsLanguageTag(){
#ifdef _WIN32
    wchar_t name[LOCALE_NAME_MAX_LENGTH]{};
    return GetUserDefaultUILanguage()&&GetUserDefaultLocaleName(name,LOCALE_NAME_MAX_LENGTH)>0?gateway::winui::utf8(name):std::string("en-US");
#else
    for(const char* variable:{"LC_ALL","LC_MESSAGES","LANG"}){
        const char* value=std::getenv(variable);if(!value||!*value)continue;
        std::string tag(value);tag=tag.substr(0,tag.find_first_of(".@"));
        for(char& character:tag)if(character=='_')character='-';
        return tag;
    }
    return "en-US";
#endif
}

// Where the managed gateway keeps its private files when no folder was given.
std::filesystem::path defaultDataRoot(){
#ifdef _WIN32
    PWSTR folder=nullptr;if(FAILED(SHGetKnownFolderPath(FOLDERID_LocalAppData,0,nullptr,&folder))||!folder)
        throw std::runtime_error("Unable to find private application storage");
    const auto root=std::filesystem::path(folder)/"VibeLightWebRTC";CoTaskMemFree(folder);return root;
#else
    const char* config=std::getenv("XDG_CONFIG_HOME");const char* home=std::getenv("HOME");
    if(config&&*config)return std::filesystem::path(config)/"vibelight-gateway";
    if(!home||!*home)throw std::runtime_error("Unable to find private application storage");
    return std::filesystem::path(home)/".config"/"vibelight-gateway";
#endif
}

#ifndef VIBELIGHT_VERSION
#define VIBELIGHT_VERSION "0.0.0"
#endif
#ifndef VIBELIGHT_RELEASE_REPOSITORY
#define VIBELIGHT_RELEASE_REPOSITORY ""
#endif
#ifndef VIBELIGHT_CANDIDATE_LABEL
#define VIBELIGHT_CANDIDATE_LABEL ""
#endif

std::size_t appendReleaseBody(char* data,std::size_t size,std::size_t count,void* target){
    auto& body=*static_cast<std::string*>(target);const auto bytes=size*count;
    if(body.size()+bytes>262144)return 0; // Public release metadata only; anything larger is refused.
    body.append(data,bytes);return bytes;
}
// The release check (on by default, the user can turn it off): one HTTPS GET of public release metadata with the system's certificates, verified.
std::optional<std::string> fetchNewerRelease(){
    const gateway::ReleaseIdentity identity{VIBELIGHT_VERSION,VIBELIGHT_RELEASE_REPOSITORY,VIBELIGHT_CANDIDATE_LABEL};
    std::unique_ptr<CURL,decltype(&curl_easy_cleanup)> handle(curl_easy_init(),curl_easy_cleanup);
    if(!handle)throw std::runtime_error("Release check unavailable");
    std::string body;const auto url=gateway::releaseEndpoint(identity);
    curl_slist* headers=curl_slist_append(nullptr,"Accept: application/vnd.github+json");
    curl_easy_setopt(handle.get(),CURLOPT_URL,url.c_str());
    curl_easy_setopt(handle.get(),CURLOPT_HTTPHEADER,headers);
    curl_easy_setopt(handle.get(),CURLOPT_USERAGENT,"VibeLight-WebRTC-Gateway");
#if LIBCURL_VERSION_NUM >= 0x075500
    curl_easy_setopt(handle.get(),CURLOPT_PROTOCOLS_STR,"https");
#else
    curl_easy_setopt(handle.get(),CURLOPT_PROTOCOLS,static_cast<long>(CURLPROTO_HTTPS));
#endif
    curl_easy_setopt(handle.get(),CURLOPT_FOLLOWLOCATION,0L);
    curl_easy_setopt(handle.get(),CURLOPT_SSL_VERIFYPEER,1L);
    curl_easy_setopt(handle.get(),CURLOPT_SSL_VERIFYHOST,2L);
    curl_easy_setopt(handle.get(),CURLOPT_SSL_OPTIONS,static_cast<long>(CURLSSLOPT_NATIVE_CA));
    curl_easy_setopt(handle.get(),CURLOPT_TIMEOUT,10L);
    curl_easy_setopt(handle.get(),CURLOPT_WRITEFUNCTION,appendReleaseBody);
    curl_easy_setopt(handle.get(),CURLOPT_WRITEDATA,&body);
    const auto result=curl_easy_perform(handle.get());curl_slist_free_all(headers);
    long status=0;curl_easy_getinfo(handle.get(),CURLINFO_RESPONSE_CODE,&status);
    if(result!=CURLE_OK||status!=200)throw std::runtime_error("Release check failed");
    return gateway::newerRelease(identity,Json::parse(body));
}

int runManagedGateway(const ProgramOptions& initial){
    std::filesystem::path root;
    if(initial.dataDirectory)root=std::filesystem::absolute(*initial.dataDirectory);
    else root=defaultDataRoot();
    // Only the gateway's own folder: one chosen with --data-dir keeps the permissions its owner gave it.
    if(!initial.dataDirectory)gateway::repairPrivateRuntimeDirectory(root);
    gateway::ensurePrivateRuntimeDirectory(root);
    std::unique_ptr<gateway::PrivateRuntimeLock> lock;
    try{lock=std::make_unique<gateway::PrivateRuntimeLock>(root/"gateway.lock");}
    catch(...){if(gateway::StartupSettings::showExisting(root,!initial.startupLaunch))return 0;throw;}
    gateway::StartupSettings startup(root,gateway::currentExecutablePath());
    gateway::WindowsStartupPreferences preferences;bool startupEditable=true;std::string startupWarning;
    try{preferences=startup.load();}catch(...){
        preferences={false,false,false};startupEditable=false;
        startupWarning="Saved Windows options could not be read. Files and Windows startup were left unchanged.";
    }
    if(initial.gatewayPort){
        if(!startupEditable)throw std::runtime_error("Saved Windows options require recovery before changing the port");
        auto next=preferences;next.gatewayPort=*initial.gatewayPort;startup.save(next);preferences=next;
    }
    if(initial.startupLaunch&&startupEditable&&!preferences.startWithWindows)return 0;
    if(!initial.startupLaunch&&startupEditable){try{startup.save(preferences);}catch(...){
        startupWarning="Windows startup could not be saved. Open Settings and try again.";}}
    ManagedLog managedLog(root/"gateway.log");
    const auto preferencesFile=root/"ui-preferences.private";
    std::mutex preferencesMutex;auto uiPreferences=gateway::loadUiPreferences(preferencesFile);
    const auto systemLanguage=windowsLanguageTag();
    gateway::hosttext::setActiveLanguage(gateway::hosttext::resolveLanguage(uiPreferences.language,systemLanguage));
    std::thread updater;std::atomic<bool> updating=false;
    // Started from the window's refresh at most once a day, only while the user keeps the check on.
    const auto checkForUpdate=[&]{
        {const std::lock_guard lock(preferencesMutex);
            if(updating.load()||!gateway::hostview::updateDue(uiPreferences,unixNow()))return;}
        if(updater.joinable())updater.join();
        updating=true;
        updater=std::thread([&]{
            std::optional<std::string> found;bool finished=false;
            try{found=fetchNewerRelease();finished=true;}catch(...){managedLog.write("Release check failed");}
            {const std::lock_guard lock(preferencesMutex);
                // A failed check waits an hour before the next try; a finished one waits a day.
                uiPreferences.lastUpdateCheck=finished?unixNow():unixNow()-86400+3600;
                if(finished)uiPreferences.latestVersion=found.value_or("");
                try{gateway::saveUiPreferences(preferencesFile,uiPreferences);}catch(...){}}
            updating=false;
        });
    };
    struct UpdaterJoin{std::thread& thread;~UpdaterJoin(){if(thread.joinable())thread.join();}} updaterJoin{updater};
    const auto startupView=[&](gateway::HostView& view){
        view.startWithWindows=preferences.startWithWindows;view.startMinimized=preferences.startMinimized;
        view.setupComplete=preferences.setupComplete;view.startupEditable=startupEditable;view.startupWarning=startupWarning;
        view.gatewayPort=preferences.gatewayPort;
    };
    ManagedRuntime runtime;auto& server=runtime.server;std::string fingerprint,currentPin,sunshineState="Not checked";
    const auto operation=[&](gateway::HostAction action,const std::string& argument){
        gateway::HostView view;
        if(action==gateway::HostAction::Poll){checkForUpdate();}
        else if(action==gateway::HostAction::SaveWindowPreferences){
            const auto value=Json::parse(argument);
            if(!value.is_object()||!value.contains("language")||!value.contains("checkUpdates")||
                !value.at("language").is_string()||!value.at("checkUpdates").is_boolean()||
                !gateway::validUiLanguage(value.at("language").get<std::string>()))throw std::invalid_argument("Invalid window preferences");
            const std::lock_guard lock(preferencesMutex);
            auto next=uiPreferences;next.language=value.at("language").get<std::string>();next.checkUpdates=value.at("checkUpdates").get<bool>();
            bool themeChanged=false,portChanged=false;
            if(value.contains("theme")){
                if(!value.at("theme").is_string()||!gateway::validUiTheme(value.at("theme").get<std::string>()))
                    throw std::invalid_argument("Invalid theme");
                themeChanged=value.at("theme").get<std::string>()!=uiPreferences.theme;
                next.theme=value.at("theme").get<std::string>();
            }
            if(value.contains("gatewayPort")){
                if(!value.at("gatewayPort").is_number_integer()||!gateway::validGatewayPort(value.at("gatewayPort").get<std::int64_t>()))
                    throw std::invalid_argument("Invalid gateway port");
                const auto p=static_cast<std::uint16_t>(value.at("gatewayPort").get<std::int64_t>());
                portChanged=p!=uiPreferences.gatewayPort;
                next.gatewayPort=p;
            }
            const bool languageChanged=next.language!=uiPreferences.language;
            gateway::saveUiPreferences(preferencesFile,next);uiPreferences=next;
            gateway::hosttext::setActiveLanguage(gateway::hosttext::resolveLanguage(next.language,systemLanguage));
            view.status=themeChanged?"Theme saved.":portChanged?"Signaling port saved (restart gateway to apply).":languageChanged?"Language saved.":"Update check saved.";
        }else if(action==gateway::HostAction::RenameTv){
            if(!server)throw std::runtime_error("Start gateway first");
            const auto value=Json::parse(argument);
            if(!value.is_object()||value.size()!=2||!value.at("id").is_string()||!value.at("name").is_string())throw std::invalid_argument("Invalid TV name");
            server->renameTv(value.at("id").get<std::string>(),value.at("name").get<std::string>());view.status="TV renamed.";
        }else if(action==gateway::HostAction::SaveStartup){
            if(!startupEditable)throw std::runtime_error("Saved Windows options require recovery");
            const auto value=Json::parse(argument);
            if(!value.is_object()||value.size()!=2||!value.at("startWithWindows").is_boolean()||!value.at("startMinimized").is_boolean())
                throw std::invalid_argument("Invalid Windows preferences");
            auto next=preferences;next.startWithWindows=value.at("startWithWindows").get<bool>();
            next.startMinimized=value.at("startMinimized").get<bool>();startup.save(next);preferences=next;
            startupWarning.clear();view.status="Windows startup options saved.";
        }else if(action==gateway::HostAction::FinishSetup){
            if(!startupEditable||!server){
                view.status="Start the gateway before finishing setup.";
            }else{
                auto next=preferences;next.setupComplete=true;startup.save(next);preferences=next;startupWarning.clear();
                view.status="Setup complete. Use the tray icon to open VibeLight.";
            }
        }else if(action==gateway::HostAction::Start||action==gateway::HostAction::StartSaved){
            if(server)throw std::runtime_error("Gateway already running");
            if(action==gateway::HostAction::StartSaved){
                // A TV registry does not exist until the first explicit approval.
                // Existing registries are validated by TvPairing, never recreated here.
                for(const auto* file:{"tls/identity.pem","tls/password.private","sunshine/client-certificate.pem",
                    "sunshine/client-private-key.pem","sunshine/client-unique-id.txt"})
                    if(!std::filesystem::is_regular_file(root/file))throw std::runtime_error("Saved identity is incomplete; automatic recreation is not allowed");
            }
            const auto identity=gateway::HostIdentity::loadOrCreate(root);gateway::ensurePrivateRuntimeDirectory(root/"sunshine");
            ProgramOptions options;options.managedUi=true;options.lanWebSocket=true;options.sourceMode=MediaSourceMode::Moonlight;
            options.gatewayPort=preferences.gatewayPort;
            options.dataDirectory=root/"sunshine";options.tlsCertificate=options.tlsKey=identity.bundle;
            options.tlsPassword=identity.password;options.tvTrustFile=root/"tvs.private";
            runtime.start(options,[&managedLog](const std::string& line){managedLog.write(line);});fingerprint=identity.fingerprint;sunshineState="Not checked";
            view.status="Gateway ready on port "+std::to_string(preferences.gatewayPort)+". Pair with Sunshine, then choose Pair a TV.";
        }else if(action==gateway::HostAction::Stop){runtime.stop();currentPin.clear();view.status="Gateway stopped. Games remain open on the PC.";}
        else if(action==gateway::HostAction::RecoverSetup){
            if(server)throw std::runtime_error("Stop gateway before recovering setup");
            const auto result=gateway::HostIdentity::recoverInterruptedSetup(root);
            view.status=result==gateway::IdentityRecovery::Completed?"Interrupted setup completed with the same identity. Press Start gateway.":
                result==gateway::IdentityRecovery::PreservedIncomplete?"Incomplete first-time setup preserved privately. Press Start gateway to try again.":
                "No first-time recovery needed. Existing identity and pairings were preserved.";
        }
        else{
            if(!server)throw std::runtime_error("Start gateway first");
            switch(action){
            case gateway::HostAction::OpenTv:server->openTvPairing();view.status=
                "TV pairing open for up to 15 minutes. On the TV, choose Add PC and select this PC.";break;
            case gateway::HostAction::CloseTv:server->closeTvPairing();view.status="TV pairing closed. Existing authorizations were preserved.";break;
            case gateway::HostAction::Revoke:server->revokeTv(argument);view.status="TV access revoked. Its open connections were closed.";break;
            case gateway::HostAction::List:view.status="Authorized TVs refreshed. No Sunshine query was sent.";break;
            default:{using Command=gateway::managementipc::CommandType;Command command;
                switch(action){case gateway::HostAction::SaveHost:command=Command::SetHost;break;case gateway::HostAction::PairSunshine:command=Command::Pair;break;
                    case gateway::HostAction::TestSunshine:command=Command::Test;break;case gateway::HostAction::PairStatus:command=Command::PairStatus;break;
                    default:throw std::invalid_argument("Unsupported local action");}
                const auto result=server->localManagement({command,argument});view.status=result.message;
                if(result.code=="paired"||result.code=="already-paired"||result.code=="reachable")sunshineState="Paired (last check)";
                else if(result.code=="not-paired")sunshineState="Pairing needed";
                else if(result.code=="unreachable"||result.code=="tls-pinning-failed"||result.code=="protocol-failed")sunshineState="Check connection";
                else if(result.code=="pairing-started"||result.code=="pairing-in-progress")sunshineState="Pairing in progress";
                else if(action==gateway::HostAction::SaveHost&&result.ok)sunshineState="Not checked";
                if(result.pin)currentPin=*result.pin;
                else if((action==gateway::HostAction::PairStatus||action==gateway::HostAction::PairSunshine)&&result.code!="pairing-in-progress")currentPin.clear();break;}
            }
        }
        view.running=!!server;view.fingerprint=fingerprint;view.pin=currentPin;view.sunshineState=sunshineState;
        startupView(view);view.version=VIBELIGHT_VERSION;view.logFolder=pathText(root);
        {const std::lock_guard lock(preferencesMutex);view.preferences=uiPreferences;}
        if(server){view.tvs=server->tvInfos();view.stream=server->streamSummary();view.hostMacReported=server->hostMacReported();}
        if(server){view.devices=server->authorizedTvs();view.host=server->configuredHostAddress();view.pairingRemainingMs=server->tvPairingRemaining();}return view;
    };
    gateway::HostUiOptions ui;startupView(ui.initial);ui.initial.version=VIBELIGHT_VERSION;ui.initial.preferences=uiPreferences;
    ui.initial.logFolder=pathText(root);ui.profileName=startup.valueName();ui.startupLaunch=initial.startupLaunch;
    // Saved host identity, not TV enrollment, decides automatic startup. Partial
    // setups take the guarded StartSaved path and fail visibly without regeneration.
    ui.startSaved=startupEditable&&(preferences.setupComplete||std::filesystem::exists(root/"tls")||
        std::filesystem::exists(root/"tls-initializing")||std::filesystem::exists(root/"sunshine")||
        std::filesystem::exists(root/"tvs.private"));
    ui.initial.status="Start the gateway, then pair Sunshine and your TV. Startup does not require a paired TV.";
#ifdef _WIN32
    return gateway::runWindowsGatewayUi(operation,ui);
#else
    return gateway::runLinuxGatewayUi(operation,ui);
#endif
}

} // namespace

int vibelightGatewayMain(int argc, char** argv)
{
    try {
        const auto options = parseProgramOptions(argc, argv);
        if(options.managedUi)return runManagedGateway(options);
        if (options.migrationSourceDirectory) {
            const auto result = gateway::moonlight::MoonlightIdentity::migrateStorageDirectory(
                *options.migrationSourceDirectory, *options.dataDirectory);
            std::cout << (result == gateway::moonlight::MoonlightIdentityMigrationResult::Migrated
                              ? "Gateway data migration completed"
                              : "Gateway data destination is already authoritative")
                      << std::endl;
            return 0;
        }
        if (options.pair) {
            return runMoonlightPairing(options);
        }

        RuntimeLogger logger(options);
        if (options.hostMode == ProgramHostMode::Service) {
            logger((options.dataDirectoryExplicit
                        ? "Service data root selected from explicit --data-dir: "
                        : "Service data root selected from ProgramData default: ")
                   + options.dataDirectory->string());
        }
        gateway::GatewayShutdownSignal shutdown;
        const auto runtime = [&options, &shutdown, &logger](
                                 const ReadyCallback& ready) {
            return runGatewayRuntime(options, shutdown, logger, ready);
        };

        if (options.hostMode == ProgramHostMode::Service) {
#ifdef _WIN32
            return gateway::WindowsServiceHost::run(
                L"MoonlightWebRTCGateway", shutdown, runtime);
#else
            throw std::runtime_error("Service mode is only available on Windows");
#endif
        }

        std::signal(SIGINT, requestShutdown);
        std::signal(SIGTERM, requestShutdown);
        return runtime([] {});
    } catch (const std::exception& error) {
        std::cerr << "Fatal error: " << error.what() << '\n';
#ifndef _WIN32
        // Started from a launcher there is no terminal: without a window the gateway would just not open.
        if(gateway::managedGatewayInvocation(argc,argv))gateway::showLinuxStartupError(gateway::hosttext::text(
            gateway::hosttext::resolveLanguage("auto",windowsLanguageTag()),"VibeLight Gateway could not start."),error.what());
#endif
        return 1;
    }
}
