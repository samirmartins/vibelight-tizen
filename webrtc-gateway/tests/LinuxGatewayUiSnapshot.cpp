// Draws the Linux gateway window for each theme and page into PNG files, for looking at it next to the Windows window.
// Not a CTest: it needs a display (xvfb-run) and its output is read by eye. Usage: LinuxGatewayUiSnapshot <directory>
#include "gateway/HostText.h"
#include "gateway/LinuxGatewayUi.h"
#include "gateway/HostWindowLayout.h"

#include <cstdio>
#include <ctime>
#include <string>

namespace {
using namespace gateway;

void pump(int milliseconds)
{
    const auto end = g_get_monotonic_time() + milliseconds * 1000;
    while (g_get_monotonic_time() < end) {
        while (gtk_events_pending()) gtk_main_iteration();
        g_usleep(5000);
    }
}

void save(GtkWidget* window, const std::string& path)
{
    pump(150);
    // Draw the window's widgets into an image, which does not depend on the display server's backing store.
    const int width = gtk_widget_get_allocated_width(window), height = gtk_widget_get_allocated_height(window);
    auto* surface = cairo_image_surface_create(CAIRO_FORMAT_RGB24, width, height);
    auto* cr = cairo_create(surface);
    gtk_widget_draw(window, cr);
    cairo_destroy(cr);
    cairo_surface_write_to_png(surface, path.c_str());
    cairo_surface_destroy(surface);
}

HostView ready(const std::string& theme, bool full)
{
    HostView view;
    view.running = true; view.version = "5.0.2"; view.host = "localhost"; view.setupComplete = true;
    view.status = "Gateway ready on port 8000. Pair with Sunshine, then choose Pair a TV.";
    view.fingerprint = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    view.logFolder = "/home/user/.config/vibelight-gateway/logs";
    view.preferences.theme = theme;
    view.startupEditable = false; view.startWithWindows = false;
    if (full) {
        const std::int64_t now = std::time(nullptr);
        const std::string a(32, 'a'), b(32, 'b');
        view.sunshineState = "Paired (last check)"; view.hostMacReported = true;
        view.devices = {a, b};
        view.tvs = {{a, "Living room TV", now - 86400 * 3, now}, {b, "Bedroom TV", now - 86400 * 9, now - 86400 * 2}};
        view.stream = StreamInfo{a, "Example Game", "hevc", 3840, 2160, 60, 80000, true, now - 754};
        view.pin = "1234";
    }
    return view;
}
}

int main(int argc, char** argv)
{
    gtk_init(&argc, &argv);
    const std::string directory = argc > 1 ? argv[1] : ".";
    for (const char* theme : {"prism", "emerald", "midnight", "classic"}) {
        for (const bool full : {false, true}) {
            // The gateway answers every action with the state it is in, like a gateway that has nothing new to report.
            const HostView current = ready(theme, full);
            LinuxGatewayUi ui([current](HostAction, const std::string&) { return current; }, current, [] {});
            gtk_widget_show_all(ui.window());
            pump(300);
            const std::string prefix = directory + "/" + theme + (full ? "-full-" : "-setup-");
            ui.showPage(hostlayout::Overview); save(ui.window(), prefix + "overview.png");
            ui.showPage(hostlayout::TvAccess); save(ui.window(), prefix + "tvs.png");
            ui.setSections(true, false); save(ui.window(), prefix + "tvs-certificate.png");
            ui.setSections(false, false);
            ui.showPage(hostlayout::Settings); save(ui.window(), prefix + "settings.png");
            ui.setSections(false, true); save(ui.window(), prefix + "settings-advanced.png");
            gtk_widget_destroy(ui.window());
        }
    }
    std::puts("LinuxGatewayUiSnapshot: written");
    return 0;
}
