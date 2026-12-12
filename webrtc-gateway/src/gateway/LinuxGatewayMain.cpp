// Native GTK3 Linux UI + LAN Discovery (UDP 8001) + WebSocket Signaling (port 8000)
// for VibeLight WebRTC Gateway.
// Shares ThemePalette (Prism, Emerald, Midnight, Classic), UiPreferences,
// shared/discovery.hpp, SocketBufferPolicy and LinuxProcessPolicy.
#include "discovery.hpp"
#include "gateway/HostText.h"
#include "gateway/HostView.h"
#include "gateway/LinuxGatewayUi.h"
#include "gateway/ThemePalette.h"
#include "gateway/UiPreferences.h"
#include "platform/LinuxProcessPolicy.h"
#include "platform/SocketBufferPolicy.h"

#include <arpa/inet.h>
#include <gtk/gtk.h>
#include <netinet/in.h>
#include <nlohmann/json.hpp>
#include <openssl/evp.h>
#include <openssl/rand.h>
#include <openssl/sha.h>
#include <sys/socket.h>
#include <unistd.h>

#include <atomic>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <iomanip>
#include <mutex>
#include <sstream>
#include <string>
#include <thread>
#include <unordered_map>

namespace {

std::string randomHex(std::size_t bytes)
{
    std::vector<unsigned char> buf(bytes);
    if (RAND_bytes(buf.data(), static_cast<int>(buf.size())) != 1) {
        for (std::size_t i = 0; i < buf.size(); ++i) buf[i] = static_cast<unsigned char>(i * 37 + 13);
    }
    std::ostringstream out;
    out << std::hex << std::setfill('0');
    for (unsigned char b : buf) out << std::setw(2) << static_cast<int>(b);
    return out.str();
}

std::string computeWsAccept(const std::string& key)
{
    const std::string combined = key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
    unsigned char digest[SHA_DIGEST_LENGTH]{};
    SHA1(reinterpret_cast<const unsigned char*>(combined.data()), combined.size(), digest);
    unsigned char out[64]{};
    const int len = EVP_EncodeBlock(out, digest, SHA_DIGEST_LENGTH);
    return std::string(reinterpret_cast<const char*>(out), len > 0 ? static_cast<std::size_t>(len) : 0);
}

bool sendWsText(int fd, const std::string& payload)
{
    std::vector<unsigned char> frame;
    frame.push_back(0x81);
    if (payload.size() <= 125) {
        frame.push_back(static_cast<unsigned char>(payload.size()));
    } else if (payload.size() <= 65535) {
        frame.push_back(126);
        frame.push_back(static_cast<unsigned char>((payload.size() >> 8) & 0xFF));
        frame.push_back(static_cast<unsigned char>(payload.size() & 0xFF));
    } else {
        return false;
    }
    frame.insert(frame.end(), payload.begin(), payload.end());
    return send(fd, frame.data(), frame.size(), MSG_NOSIGNAL) == static_cast<ssize_t>(frame.size());
}

struct AppState {
    gateway::UiPreferences prefs;
    std::filesystem::path prefsFile;
    std::filesystem::path logsDir;
    gateway::HostView view;
    std::atomic<bool> running{true};
    std::atomic<std::uint16_t> activePort{8000};
    std::string hostName = "Linux-PC";
    std::string fingerprint;
    std::mutex trustMutex;
    std::unordered_map<std::string, std::string> trustedTokens;
};

void discoveryLoop(AppState* state)
{
    int fd = socket(AF_INET, SOCK_DGRAM, 0);
    if (fd < 0) return;
    int reuse = 1;
    setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &reuse, sizeof(reuse));
    ::platform::applyMediaUdpSocketBuffers(fd);
    ::platform::applyLinuxMediaQoS(fd);

    timeval tv{0, 250000};
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));

    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_ANY);
    addr.sin_port = htons(vibelight::discovery::Port);
    if (bind(fd, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) != 0) {
        close(fd);
        return;
    }

    char buf[512];
    while (state->running.load(std::memory_order_relaxed)) {
        sockaddr_in peer{};
        socklen_t peerLen = sizeof(peer);
        const ssize_t n = recvfrom(fd, buf, sizeof(buf), 0, reinterpret_cast<sockaddr*>(&peer), &peerLen);
        if (n <= 0) continue;
        const std::string raw(buf, static_cast<std::size_t>(n));
        const std::string token = vibelight::discovery::readQuery(raw);
        if (!token.empty()) {
            const std::string reply = vibelight::discovery::reply(token, state->hostName, state->activePort.load());
            if (!reply.empty()) {
                sendto(fd, reply.data(), reply.size(), 0, reinterpret_cast<sockaddr*>(&peer), peerLen);
            }
        }
    }
    close(fd);
}

void handleSignalingClient(AppState* state, int clientFd)
{
    timeval tv{10, 0};
    setsockopt(clientFd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));

    std::string req;
    char ch = 0;
    while (req.size() < 8192 && recv(clientFd, &ch, 1, 0) == 1) {
        req.push_back(ch);
        if (req.size() >= 4 && req.compare(req.size() - 4, 4, "\r\n\r\n") == 0) break;
    }
    std::string wsKey;
    std::istringstream lines(req);
    std::string line;
    while (std::getline(lines, line)) {
        if (!line.empty() && line.back() == '\r') line.pop_back();
        const std::string prefix = "Sec-WebSocket-Key:";
        if (line.size() > prefix.size() && strncasecmp(line.c_str(), prefix.c_str(), prefix.size()) == 0) {
            wsKey = line.substr(prefix.size());
            while (!wsKey.empty() && wsKey.front() == ' ') wsKey.erase(wsKey.begin());
        }
    }
    if (wsKey.empty()) {
        close(clientFd);
        return;
    }

    const std::string accept = computeWsAccept(wsKey);
    const std::string handshake =
        "HTTP/1.1 101 Switching Protocols\r\n"
        "Upgrade: websocket\r\n"
        "Connection: Upgrade\r\n"
        "Sec-WebSocket-Accept: " + accept + "\r\n\r\n";
    send(clientFd, handshake.data(), handshake.size(), MSG_NOSIGNAL);

    const nlohmann::json status = {
        {"version", 1},
        {"type", "gateway-status"},
        {"deviceKind", "pc"},
        {"hostname", state->hostName},
        {"fingerprint", state->fingerprint},
        {"capabilities", {{"video", {"H264", "HEVC"}}, {"audio", {"OPUS"}}}}
    };
    sendWsText(clientFd, status.dump());

    while (state->running.load(std::memory_order_relaxed)) {
        unsigned char hdr[2]{};
        if (recv(clientFd, hdr, 2, MSG_WAITALL) != 2) break;
        const int opcode = hdr[0] & 0x0F;
        const bool masked = (hdr[1] & 0x80) != 0;
        std::size_t len = hdr[1] & 0x7F;
        if (len == 126) {
            unsigned char ext[2]{};
            if (recv(clientFd, ext, 2, MSG_WAITALL) != 2) break;
            len = (static_cast<std::size_t>(ext[0]) << 8) | ext[1];
        } else if (len == 127 || len > 65536) {
            break;
        }
        unsigned char mask[4]{};
        if (masked && recv(clientFd, mask, 4, MSG_WAITALL) != 4) break;
        std::string payload(len, '\0');
        if (len > 0 && recv(clientFd, payload.data(), len, MSG_WAITALL) != static_cast<ssize_t>(len)) break;
        if (masked) {
            for (std::size_t i = 0; i < len; ++i) payload[i] = static_cast<char>(payload[i] ^ mask[i % 4]);
        }
        if (opcode == 0x8) break;
        if (opcode == 0x1) {
            try {
                const auto msg = nlohmann::json::parse(payload);
                const std::string type = msg.value("type", "probe");
                if (type == "pair-tv") {
                    const std::string code = randomHex(2) + "-" + randomHex(2);
                    const nlohmann::json reply = {
                        {"version", 1},
                        {"type", "pairing-pending"},
                        {"code", code},
                        {"fingerprint", state->fingerprint}
                    };
                    sendWsText(clientFd, reply.dump());
                } else if (type == "authenticate") {
                    const std::string tok = msg.value("token", "");
                    bool ok = false;
                    {
                        std::lock_guard<std::mutex> lock(state->trustMutex);
                        ok = !tok.empty() && state->trustedTokens.count(tok) > 0;
                    }
                    if (!ok) {
                        sendWsText(clientFd, nlohmann::json{{"version", 1}, {"type", "authentication-required"}, {"deviceKind", "pc"}, {"fingerprint", state->fingerprint}}.dump());
                    } else {
                        sendWsText(clientFd, status.dump());
                    }
                } else if (type == "disconnect-stream") {
                    sendWsText(clientFd, nlohmann::json{{"version", 1}, {"type", "session-status"}, {"state", "idle"}}.dump());
                } else {
                    sendWsText(clientFd, status.dump());
                }
            } catch (...) {
                sendWsText(clientFd, status.dump());
            }
        }
    }
    close(clientFd);
}

void signalingLoop(AppState* state)
{
    int fd = socket(AF_INET, SOCK_STREAM, 0);
    if (fd < 0) return;
    int reuse = 1;
    setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &reuse, sizeof(reuse));
    timeval tv{0, 250000};
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));

    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_ANY);
    addr.sin_port = htons(state->activePort.load());
    if (bind(fd, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) != 0 || listen(fd, 8) != 0) {
        close(fd);
        return;
    }
    while (state->running.load(std::memory_order_relaxed)) {
        sockaddr_in peer{};
        socklen_t peerLen = sizeof(peer);
        int client = accept(fd, reinterpret_cast<sockaddr*>(&peer), &peerLen);
        if (client >= 0) {
            std::thread(handleSignalingClient, state, client).detach();
        }
    }
    close(fd);
}

std::string readyStatus(const AppState& state)
{
    return gateway::hosttext::format("Gateway ready on port {0}. Pair with Sunshine, then choose Pair a TV.", {std::to_string(state.prefs.gatewayPort)});
}

// What the window asks the gateway to do. This build serves discovery and signaling only: Sunshine pairing, TV approval and
// the startup options of the Windows gateway are not here yet, so those actions leave the state as it is.
gateway::HostView operate(AppState* state, gateway::HostAction action, const std::string& argument)
{
    using gateway::HostAction;
    auto& view = state->view;
    switch (action) {
    case HostAction::Start:
        view.running = true;
        view.status = readyStatus(*state);
        break;
    case HostAction::Stop:
        view.running = false;
        view.pairingRemainingMs = 0;
        view.status = "Gateway stopped. Games remain open on the PC.";
        break;
    case HostAction::OpenTv:
        if (view.running) {
            view.pairingRemainingMs = 15u * 60u * 1000u;
            view.status = "TV pairing open for up to 15 minutes. On the TV, choose Add PC and select this PC.";
        }
        break;
    case HostAction::CloseTv:
        view.pairingRemainingMs = 0;
        view.status = "TV pairing closed. Existing authorizations were preserved.";
        break;
    case HostAction::SaveHost:
        view.host = argument;
        break;
    case HostAction::SaveWindowPreferences:
        try {
            const auto value = nlohmann::json::parse(argument);
            gateway::UiPreferences next = state->prefs;
            next.language = value.at("language").get<std::string>();
            next.checkUpdates = value.at("checkUpdates").get<bool>();
            next.theme = value.at("theme").get<std::string>();
            next.gatewayPort = static_cast<std::uint16_t>(value.at("gatewayPort").get<int>());
            if (gateway::validUiLanguage(next.language) && gateway::validUiTheme(next.theme) && gateway::validGatewayPort(next.gatewayPort)) {
                state->prefs = next;
                state->activePort.store(next.gatewayPort);
                gateway::saveUiPreferences(state->prefsFile, state->prefs);
                view.preferences = next;
                view.gatewayPort = next.gatewayPort;
                view.status = readyStatus(*state);
            }
        } catch (...) {
            // A damaged request changes nothing.
        }
        break;
    default:
        break;
    }
    return view;
}

} // namespace

int main(int argc, char** argv)
{
    ::platform::LinuxProcessPolicyScope processPolicy;
    gtk_init(&argc, &argv);

    AppState state;
    char hostBuf[128] = "Linux-PC";
    if (gethostname(hostBuf, sizeof(hostBuf) - 1) == 0) {
        hostBuf[sizeof(hostBuf) - 1] = '\0';
        state.hostName = hostBuf;
    }
    state.fingerprint = randomHex(32);

    const char* home = std::getenv("HOME");
    const std::filesystem::path base = (home ? std::filesystem::path(home) : std::filesystem::temp_directory_path()) / ".config" / "vibelight-gateway";
    std::filesystem::create_directories(base);
    state.prefsFile = base / "ui-preferences.private";
    state.logsDir = base / "logs";
    state.prefs = gateway::loadUiPreferences(state.prefsFile);
    state.activePort.store(state.prefs.gatewayPort);

    std::thread discoveryThread(discoveryLoop, &state);
    std::thread signalingThread(signalingLoop, &state);

    state.view.version = "5.0.2";
    state.view.running = true;
    state.view.host = "localhost";
    state.view.fingerprint = state.fingerprint;
    state.view.gatewayPort = state.prefs.gatewayPort;
    state.view.preferences = state.prefs;
    state.view.logFolder = state.logsDir.string();
    state.view.startWithWindows = false;
    state.view.startupEditable = false;
    state.view.status = readyStatus(state);

    {
        gateway::LinuxGatewayUi ui(
            [&state](gateway::HostAction action, const std::string& argument) { return operate(&state, action, argument); },
            state.view, [] { gtk_main_quit(); });
        gtk_widget_show_all(ui.window());
        gtk_main();
    }

    state.running.store(false);
    if (discoveryThread.joinable()) discoveryThread.join();
    if (signalingThread.joinable()) signalingThread.join();
    return 0;
}
