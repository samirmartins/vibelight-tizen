#pragma once

#include "gateway/HostView.h"
#include "gateway/HostWindowController.h"
#include "gateway/WindowsGatewayUi.h" // HostUiOptions, shared by both windows

#include <gtk/gtk.h>

#include <functional>
#include <memory>

namespace gateway {

// The Linux gateway window: the Windows window (WindowsGatewayUi.cpp) drawn with GTK3. It takes its texts and decisions
// from HostViewModel, its positions from HostWindowLayout and its colors and type from HostWindowStyle, the same as the
// Windows window, so that both look alike.
class LinuxGatewayUi {
public:
    // `operation` answers every action; `quit` ends the program. With `background` the operation runs on a worker thread and
    // its answer comes back to the GTK thread (a gateway that talks to the network); without it, it runs at once.
    // A caller supplying PC information can render an isolated environment without inspecting local interfaces.
    LinuxGatewayUi(HostOperation operation, HostView initial, std::function<void()> quit, bool background = false,
                   std::function<hostwindow::PcInfo()> pcInfo = {});
    ~LinuxGatewayUi();
    LinuxGatewayUi(const LinuxGatewayUi&) = delete;
    LinuxGatewayUi& operator=(const LinuxGatewayUi&) = delete;

    GtkWidget* window() const;
    // hostlayout::Overview, TvAccess or Settings.
    void showPage(int page);
    // An action the window itself starts, such as the saved start-up.
    void perform(HostAction action);
    // For tests and screenshots: the state to draw, and the optional sections of the pages.
    void setView(const HostView& view);
    void setSections(bool showCertificate, bool showAdvanced);

private:
    struct Impl;
    std::unique_ptr<Impl> impl_;
};

// Opens the window over the gateway's operation and returns when the window closes (the Windows window's counterpart).
int runLinuxGatewayUi(HostOperation operation, const HostUiOptions& options);
// A startup failure as a message window; nothing without a display.
void showLinuxStartupError(const std::string& headline, const std::string& detail);

} // namespace gateway
