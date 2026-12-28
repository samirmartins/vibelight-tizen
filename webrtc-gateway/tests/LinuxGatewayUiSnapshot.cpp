// Draws the Linux gateway window for each theme and page.
//   LinuxGatewayUiSnapshot <directory>             writes every page in every theme, for looking at
//   LinuxGatewayUiSnapshot --update <references>   writes the reference set
//   LinuxGatewayUiSnapshot --check <references> [<directory for the images that differ>]
// The check draws the reference set again and compares it with the saved images; it exits 1 when a window changed.
// Not a CTest: it needs a display (xvfb-run) and the same fonts every time (tools/linux/check-window.sh runs it in the
// gateway's own image).
#include "gateway/HostText.h"
#include "gateway/HostWindowLayout.h"
#include "gateway/HostWindowController.h"
#include "gateway/LinuxGatewayUi.h"

#include <cstdio>
#include <cstdlib>
#include <ctime>
#include <functional>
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

// Draws the window's widgets into an image, which does not depend on the display server's backing store.
cairo_surface_t* draw(GtkWidget* window)
{
    pump(150);
    const int width = gtk_widget_get_allocated_width(window), height = gtk_widget_get_allocated_height(window);
    auto* surface = cairo_image_surface_create(CAIRO_FORMAT_RGB24, width, height);
    auto* cr = cairo_create(surface);
    gtk_widget_draw(window, cr);
    cairo_destroy(cr);
    return surface;
}

// Nothing here depends on the day or the time, so the same window is drawn every run.
HostView ready(const std::string& theme, bool full, bool withStream)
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
        view.tvs = {{a, "Living room TV", 1795000000, now - 30}, {b, "Bedroom TV", 0, 0}};
        view.pin = "1234";
        if (withStream) view.stream = StreamInfo{a, "Example Game", "hevc", 3840, 2160, 60, 80000, true, now - 754};
    }
    return view;
}

// RFC 5737 documentation address, never a real test runner's network data.
hostwindow::PcInfo fixturePc()
{
    return {"Example PC", "192.0.2.42", "192.0.2.42", true, false};
}

bool hasVisibleText(GtkWidget* widget, const char* expected)
{
    if (!gtk_widget_get_visible(widget)) return false;
    if (GTK_IS_LABEL(widget) && std::string(gtk_label_get_text(GTK_LABEL(widget))) == expected) return true;
    if (GTK_IS_ENTRY(widget) && std::string(gtk_entry_get_text(GTK_ENTRY(widget))) == expected) return true;
    if (!GTK_IS_CONTAINER(widget)) return false;
    auto* children = gtk_container_get_children(GTK_CONTAINER(widget));
    bool found = false;
    for (auto* child = children; child && !found; child = child->next)
        found = hasVisibleText(GTK_WIDGET(child->data), expected);
    g_list_free(children);
    return found;
}

void requireSyntheticOverview(GtkWidget* window)
{
    if (!hasVisibleText(window, "192.0.2.42")) {
        std::fputs("Overview must display the synthetic documentation address\n", stderr);
        std::exit(1);
    }
}

using Sink = std::function<bool(const std::string& name, cairo_surface_t* image)>;

// The reference set: every theme, the three pages of a paired gateway and the first page of a new one.
void renderReferences(const Sink& sink)
{
    for (const char* theme : {"prism", "emerald", "midnight", "classic"}) {
        for (const bool full : {true, false}) {
            const HostView current = ready(theme, full, false);
            LinuxGatewayUi ui([current](HostAction, const std::string&) { return current; }, current, [] {}, false, fixturePc);
            gtk_widget_show_all(ui.window());
            pump(300);
            const std::string prefix = std::string(theme) + (full ? "-full-" : "-setup-");
            for (const auto& [page, name] : {std::pair{hostlayout::Overview, "overview"}, {hostlayout::TvAccess, "tvs"}, {hostlayout::Settings, "settings"}}) {
                if (!full && page != hostlayout::Overview) continue;
                ui.showPage(page);
                if (page == hostlayout::Overview) requireSyntheticOverview(ui.window());
                auto* image = draw(ui.window());
                sink(prefix + name + ".png", image);
                cairo_surface_destroy(image);
            }
            gtk_widget_destroy(ui.window());
        }
    }
}

// Pixels whose channels differ by more than two (font smoothing noise stays below that).
long differing(cairo_surface_t* a, cairo_surface_t* b)
{
    if (cairo_surface_status(b) != CAIRO_STATUS_SUCCESS) return -1;
    if (cairo_image_surface_get_width(a) != cairo_image_surface_get_width(b) || cairo_image_surface_get_height(a) != cairo_image_surface_get_height(b)) return -2;
    cairo_surface_flush(a); cairo_surface_flush(b);
    const int width = cairo_image_surface_get_width(a), height = cairo_image_surface_get_height(a);
    const auto *pa = cairo_image_surface_get_data(a), *pb = cairo_image_surface_get_data(b);
    const int sa = cairo_image_surface_get_stride(a), sb = cairo_image_surface_get_stride(b);
    long count = 0;
    for (int y = 0; y < height; ++y)
        for (int x = 0; x < width * 4; ++x)
            if (std::abs(int(pa[y * sa + x]) - int(pb[y * sb + x])) > 2) { ++count; x |= 3; }
    return count;
}
}

int main(int argc, char** argv)
{
    gtk_init(&argc, &argv);
    const std::string mode = argc > 1 ? argv[1] : ".";
    if (mode == "--update" && argc > 2) {
        const std::string directory = argv[2];
        renderReferences([&](const std::string& name, cairo_surface_t* image) { return cairo_surface_write_to_png(image, (directory + "/" + name).c_str()) == CAIRO_STATUS_SUCCESS; });
        std::puts("LinuxGatewayUiSnapshot: references written");
        return 0;
    }
    if (mode == "--check" && argc > 2) {
        const std::string references = argv[2], changed = argc > 3 ? argv[3] : "";
        int failures = 0, total = 0;
        constexpr long Allowed = 100; // pixels
        renderReferences([&](const std::string& name, cairo_surface_t* image) {
            ++total;
            auto* reference = cairo_image_surface_create_from_png((references + "/" + name).c_str());
            const long count = differing(image, reference);
            cairo_surface_destroy(reference);
            if (count < 0 || count > Allowed) {
                ++failures;
                std::printf("DIFFERENT %s (%s)\n", name.c_str(), count == -1 ? "no reference image" : count == -2 ? "size changed" : (std::to_string(count) + " pixels").c_str());
                if (!changed.empty()) cairo_surface_write_to_png(image, (changed + "/" + name).c_str());
            }
            return true;
        });
        std::printf("LinuxGatewayUiSnapshot: %d of %d windows match their reference\n", total - failures, total);
        return failures ? 1 : 0;
    }
    const std::string directory = mode;
    for (const char* theme : {"prism", "emerald", "midnight", "classic"}) {
        for (const bool full : {false, true}) {
            const HostView current = ready(theme, full, full);
            LinuxGatewayUi ui([current](HostAction, const std::string&) { return current; }, current, [] {}, false, fixturePc);
            gtk_widget_show_all(ui.window());
            pump(300);
            const std::string prefix = directory + "/" + theme + (full ? "-full-" : "-setup-");
            const auto save = [&](const std::string& name) {
                auto* image = draw(ui.window());
                cairo_surface_write_to_png(image, (prefix + name + ".png").c_str());
                cairo_surface_destroy(image);
            };
            ui.showPage(hostlayout::Overview); requireSyntheticOverview(ui.window()); save("overview");
            ui.showPage(hostlayout::TvAccess); save("tvs");
            ui.setSections(true, false); save("tvs-certificate");
            ui.setSections(false, false);
            ui.showPage(hostlayout::Settings); save("settings");
            ui.setSections(false, true); save("settings-advanced");
            gtk_widget_destroy(ui.window());
        }
    }
    std::puts("LinuxGatewayUiSnapshot: written");
    return 0;
}
