#pragma once

#include "gateway/HostView.h"

#include <gtk/gtk.h>

#include <functional>
#include <memory>

namespace gateway {

// The Linux gateway window: the Windows window (WindowsGatewayUi.cpp) drawn with GTK3. It takes its texts and decisions
// from HostViewModel, its positions from HostWindowLayout and its colors and type from HostWindowStyle, the same as the
// Windows window, so that both look alike.
class LinuxGatewayUi {
public:
    // `operation` answers every action synchronously on the GTK thread; `quit` ends the program.
    LinuxGatewayUi(HostOperation operation, HostView initial, std::function<void()> quit);
    ~LinuxGatewayUi();
    LinuxGatewayUi(const LinuxGatewayUi&) = delete;
    LinuxGatewayUi& operator=(const LinuxGatewayUi&) = delete;

    GtkWidget* window() const;
    // hostlayout::Overview, TvAccess or Settings.
    void showPage(int page);
    // For tests and screenshots: the state to draw, and the optional sections of the pages.
    void setView(const HostView& view);
    void setSections(bool showCertificate, bool showAdvanced);

private:
    struct Impl;
    std::unique_ptr<Impl> impl_;
};

} // namespace gateway
