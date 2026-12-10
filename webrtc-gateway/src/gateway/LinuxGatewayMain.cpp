// Native GTK3 Linux UI + LAN Discovery responder for VibeLight WebRTC Gateway.
// Shares ThemePalette (Prism, Emerald, Midnight, Classic), UiPreferences and LinuxProcessPolicy.
#include "gateway/ThemePalette.h"
#include "gateway/UiPreferences.h"
#include "platform/LinuxProcessPolicy.h"
#include "platform/SocketBufferPolicy.h"

#include <arpa/inet.h>
#include <gtk/gtk.h>
#include <netinet/in.h>
#include <sys/socket.h>
#include <unistd.h>

#include <atomic>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <string>
#include <thread>

namespace {

struct AppState {
    gateway::UiPreferences prefs;
    std::filesystem::path prefsFile;
    std::filesystem::path logsDir;
    GtkCssProvider* cssProvider = nullptr;
    GtkWidget* statusLabel = nullptr;
    std::atomic<bool> running{true};
    std::atomic<std::uint16_t> activePort{8000};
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
    addr.sin_port = htons(8001);
    if (bind(fd, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) != 0) {
        close(fd);
        return;
    }

    char hostName[128] = "Linux-PC";
    gethostname(hostName, sizeof(hostName) - 1);
    hostName[sizeof(hostName) - 1] = '\0';

    char buf[512];
    while (state->running.load(std::memory_order_relaxed)) {
        sockaddr_in peer{};
        socklen_t peerLen = sizeof(peer);
        const ssize_t n = recvfrom(fd, buf, sizeof(buf) - 1, 0, reinterpret_cast<sockaddr*>(&peer), &peerLen);
        if (n <= 0) continue;
        buf[n] = '\0';
        const std::string msg(buf, static_cast<std::size_t>(n));
        if (msg.rfind("VBL-RTC-QUERY/1 ", 0) == 0) {
            const std::string nonce = msg.substr(16);
            const std::string reply = "VBL-RTC-HOST/1 nonce=" + nonce +
                " port=" + std::to_string(state->activePort.load()) +
                " deviceKind=pc name=" + std::string(hostName);
            sendto(fd, reply.data(), reply.size(), 0, reinterpret_cast<sockaddr*>(&peer), peerLen);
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
    const char* home = std::getenv("HOME");
    const std::filesystem::path base = (home ? std::filesystem::path(home) : std::filesystem::temp_directory_path()) / ".config" / "vibelight-gateway";
    std::filesystem::create_directories(base);
    state.prefsFile = base / "ui-preferences.private";
    state.logsDir = base / "logs";
    state.prefs = gateway::loadUiPreferences(state.prefsFile);
    state.activePort.store(state.prefs.gatewayPort);

    std::thread discoveryThread(discoveryLoop, &state);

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
    state.statusLabel = gtk_label_new("Ready for VibeShine / Sunshine and Samsung TV (WebRTC · UDP 8001 active)");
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
    return 0;
}
