// Native GTK3 Linux UI + LAN Discovery (UDP 8001) + WebSocket Signaling (port 8000)
// for VibeLight WebRTC Gateway.
// Shares ThemePalette (Prism, Emerald, Midnight, Classic), UiPreferences,
// shared/discovery.hpp, SocketBufferPolicy and LinuxProcessPolicy.
#include "discovery.hpp"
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
    GtkCssProvider* cssProvider = nullptr;
    GtkWidget* statusLabel = nullptr;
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

void applyTheme(AppState* state, const std::string& themeId)
{
    state->prefs.theme = gateway::validUiTheme(themeId) ? themeId : "prism";
    const auto css = gateway::gtkCssForTheme(state->prefs.theme);
    gtk_css_provider_load_from_data(state->cssProvider, css.c_str(), static_cast<gssize>(css.size()), nullptr);
    gateway::saveUiPreferences(state->prefsFile, state->prefs);
}

void onThemeChanged(GtkComboBoxText* combo, gpointer userData)
{
    auto* state = static_cast<AppState*>(userData);
    if (const char* id = gtk_combo_box_get_active_id(GTK_COMBO_BOX(combo))) applyTheme(state, id);
}

void onOpenLogsClicked(GtkButton*, gpointer userData)
{
    auto* state = static_cast<AppState*>(userData);
    std::filesystem::create_directories(state->logsDir);
    const std::string cmd = "xdg-open \"" + state->logsDir.string() + "\" >/dev/null 2>&1 &";
    std::system(cmd.c_str());
}

void onPortChanged(GtkSpinButton* spin, gpointer userData)
{
    auto* state = static_cast<AppState*>(userData);
    state->prefs.gatewayPort = static_cast<std::uint16_t>(gtk_spin_button_get_value_as_int(spin));
    state->activePort.store(state->prefs.gatewayPort);
    gateway::saveUiPreferences(state->prefsFile, state->prefs);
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

    state.cssProvider = gtk_css_provider_new();
    gtk_style_context_add_provider_for_screen(
        gdk_screen_get_default(), GTK_STYLE_PROVIDER(state.cssProvider), GTK_STYLE_PROVIDER_PRIORITY_APPLICATION);
    applyTheme(&state, state.prefs.theme);

    GtkWidget* window = gtk_window_new(GTK_WINDOW_TOPLEVEL);
    gtk_window_set_title(GTK_WINDOW(window), "VibeLight Gateway v5.0.2");
    gtk_window_set_default_size(GTK_WINDOW(window), 560, 400);
    g_signal_connect(window, "destroy", G_CALLBACK(gtk_main_quit), nullptr);

    GtkWidget* root = gtk_box_new(GTK_ORIENTATION_VERTICAL, 12);
    gtk_container_set_border_width(GTK_CONTAINER(root), 16);
    gtk_container_add(GTK_CONTAINER(window), root);

    GtkWidget* header = gtk_label_new("VibeLight WebRTC Gateway · v5.0.2");
    gtk_box_pack_start(GTK_BOX(root), header, FALSE, FALSE, 0);

    GtkWidget* notebook = gtk_notebook_new();
    gtk_box_pack_start(GTK_BOX(root), notebook, TRUE, TRUE, 0);

    GtkWidget* statusBox = gtk_box_new(GTK_ORIENTATION_VERTICAL, 10);
    gtk_container_set_border_width(GTK_CONTAINER(statusBox), 14);
    const std::string readyText = "Ready for VibeShine / Sunshine and Samsung TV (WS :" +
        std::to_string(state.prefs.gatewayPort) + " · UDP 8001 active)";
    state.statusLabel = gtk_label_new(readyText.c_str());
    gtk_box_pack_start(GTK_BOX(statusBox), state.statusLabel, FALSE, FALSE, 0);
    gtk_notebook_append_page(GTK_NOTEBOOK(notebook), statusBox, gtk_label_new("Status"));

    GtkWidget* tvsBox = gtk_box_new(GTK_ORIENTATION_VERTICAL, 10);
    gtk_container_set_border_width(GTK_CONTAINER(tvsBox), 14);
    gtk_box_pack_start(GTK_BOX(tvsBox), gtk_label_new("Authorized Samsung TVs appear here after pairing."), FALSE, FALSE, 0);
    gtk_notebook_append_page(GTK_NOTEBOOK(notebook), tvsBox, gtk_label_new("TVs"));

    GtkWidget* settingsBox = gtk_box_new(GTK_ORIENTATION_VERTICAL, 12);
    gtk_container_set_border_width(GTK_CONTAINER(settingsBox), 14);

    GtkWidget* themeRow = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 8);
    gtk_box_pack_start(GTK_BOX(themeRow), gtk_label_new("Theme:"), FALSE, FALSE, 0);
    GtkWidget* themeCombo = gtk_combo_box_text_new();
    gtk_combo_box_text_append(GTK_COMBO_BOX_TEXT(themeCombo), "prism", "Prism");
    gtk_combo_box_text_append(GTK_COMBO_BOX_TEXT(themeCombo), "emerald", "Emerald");
    gtk_combo_box_text_append(GTK_COMBO_BOX_TEXT(themeCombo), "midnight", "Midnight");
    gtk_combo_box_text_append(GTK_COMBO_BOX_TEXT(themeCombo), "classic", "Classic");
    gtk_combo_box_set_active_id(GTK_COMBO_BOX(themeCombo), state.prefs.theme.c_str());
    g_signal_connect(themeCombo, "changed", G_CALLBACK(onThemeChanged), &state);
    gtk_box_pack_start(GTK_BOX(themeRow), themeCombo, TRUE, TRUE, 0);
    gtk_box_pack_start(GTK_BOX(settingsBox), themeRow, FALSE, FALSE, 0);

    GtkWidget* portRow = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 8);
    gtk_box_pack_start(GTK_BOX(portRow), gtk_label_new("Signaling port:"), FALSE, FALSE, 0);
    GtkWidget* portSpin = gtk_spin_button_new_with_range(1, 65535, 1);
    gtk_spin_button_set_value(GTK_SPIN_BUTTON(portSpin), state.prefs.gatewayPort);
    g_signal_connect(portSpin, "value-changed", G_CALLBACK(onPortChanged), &state);
    gtk_box_pack_start(GTK_BOX(portRow), portSpin, FALSE, FALSE, 0);
    gtk_box_pack_start(GTK_BOX(settingsBox), portRow, FALSE, FALSE, 0);

    GtkWidget* logsBtn = gtk_button_new_with_label("Open logs folder");
    gtk_style_context_add_class(gtk_widget_get_style_context(logsBtn), "suggested-action");
    g_signal_connect(logsBtn, "clicked", G_CALLBACK(onOpenLogsClicked), &state);
    gtk_box_pack_start(GTK_BOX(settingsBox), logsBtn, FALSE, FALSE, 0);

    gtk_notebook_append_page(GTK_NOTEBOOK(notebook), settingsBox, gtk_label_new("Settings"));

    gtk_widget_show_all(window);
    gtk_main();

    state.running.store(false);
    if (discoveryThread.joinable()) discoveryThread.join();
    if (signalingThread.joinable()) signalingThread.join();
    return 0;
}
