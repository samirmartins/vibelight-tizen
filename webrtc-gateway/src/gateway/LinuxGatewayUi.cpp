#include "gateway/LinuxGatewayUi.h"

#include "gateway/HostWindowController.h"
#include "gateway/HostWindowLayout.h"
#include "gateway/HostWindowStyle.h"
#include "gateway/LinuxTvApproval.h"
#include "gateway/LanSignaling.h"
#include "gateway/LinuxAddresses.h"

#include <arpa/inet.h>
#include <ifaddrs.h>
#include <net/if.h>
#include <netinet/in.h>
#include <unistd.h>

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <ctime>
#include <filesystem>
#include <fstream>
#include <map>
#include <mutex>
#include <optional>
#include <set>
#include <thread>

namespace gateway {
namespace {
using namespace hostlayout;
using hostview::Chip;
using hostview::StepAction;
using hoststyle::FontRole;

constexpr int Tick = 1000;

hostwindow::PcInfo localPcInfo()
{
    hostwindow::PcInfo info;
    char name[256]{};
    if (gethostname(name, sizeof name - 1) == 0 && name[0]) info.name = name;
    std::vector<InterfaceAddress> values;
    ifaddrs* list = nullptr;
    if (getifaddrs(&list) == 0) {
        for (auto* entry = list; entry; entry = entry->ifa_next) {
            if (!entry->ifa_addr || !(entry->ifa_flags & IFF_UP) || (entry->ifa_flags & IFF_LOOPBACK)) continue;
            char text[INET6_ADDRSTRLEN]{};
            if (entry->ifa_addr->sa_family == AF_INET) {
                const auto* ipv4 = &reinterpret_cast<sockaddr_in*>(entry->ifa_addr)->sin_addr;
                const auto ip = ntohl(ipv4->s_addr);
                if (!ip || (ip >> 24) == 127 || (ip >> 16) == 0xa9fe) continue;
                if (inet_ntop(AF_INET, ipv4, text, sizeof text) && localSignalingAddress(text)) values.push_back({entry->ifa_name, text, false});
            } else if (entry->ifa_addr->sa_family == AF_INET6) {
                const auto* ipv6 = &reinterpret_cast<sockaddr_in6*>(entry->ifa_addr)->sin6_addr;
                // ULA addresses need no zone identifier (which browser URLs reject).
                if ((ipv6->s6_addr[0] & 0xfe) == 0xfc && inet_ntop(AF_INET6, ipv6, text, sizeof text)) values.push_back({entry->ifa_name, "[" + std::string(text) + "]", true});
            }
        }
        freeifaddrs(list);
    }
    std::ifstream routes("/proc/net/route");
    const auto ordered = orderAddresses(std::move(values), defaultRouteInterface(routes));
    if (!ordered.empty()) {
        info.hasLanAddress = true;
        info.primary = ordered.front();
        info.multipleAddresses = ordered.size() > 1;
        for (const auto& address : ordered) {
            if (!info.addresses.empty()) info.addresses += "\n";
            info.addresses += address;
            if (info.addresses.size() > 600) break;
        }
    }
    return info;
}

void paintRgb(cairo_t* cr, hoststyle::Rgb color) { cairo_set_source_rgb(cr, color.r / 255.0, color.g / 255.0, color.b / 255.0); }

void roundedPath(cairo_t* cr, double x, double y, double w, double h, double radius)
{
    radius = std::min({radius, w / 2, h / 2});
    cairo_new_sub_path(cr);
    cairo_arc(cr, x + w - radius, y + radius, radius, -M_PI / 2, 0);
    cairo_arc(cr, x + w - radius, y + h - radius, radius, 0, M_PI / 2);
    cairo_arc(cr, x + radius, y + h - radius, radius, M_PI / 2, M_PI);
    cairo_arc(cr, x + radius, y + radius, radius, M_PI, 3 * M_PI / 2);
    cairo_close_path(cr);
}

PangoFontDescription* strongFont()
{
    const auto spec = hoststyle::fontFor(FontRole::Strong);
    auto* description = pango_font_description_new();
    pango_font_description_set_family(description, "Segoe UI,Selawik,Noto Sans,Cantarell,DejaVu Sans");
    pango_font_description_set_weight(description, PANGO_WEIGHT_SEMIBOLD);
    pango_font_description_set_absolute_size(description, spec.px * PANGO_SCALE);
    return description;
}

struct ChipState { Chip kind = Chip::Idle; bool shown = false, panel = true; std::string text; };
struct ToggleState { bool on = false; };
const char* const FontClass[] = {"vl-body", "vl-small", "vl-heading", "vl-brand", "vl-code", "vl-strong", "vl-value", "vl-big"};

// What only GTK can do for the window's controller.
struct GtkPlatform : hostwindow::Platform {
    GtkWidget** window;
    std::function<void()> quitProgram;
    bool confirm(const std::string& message, const std::string& title, hostwindow::Severity severity) override
    {
        const auto kind = severity == hostwindow::Severity::Warning ? GTK_MESSAGE_WARNING : GTK_MESSAGE_QUESTION;
        auto* dialog = gtk_message_dialog_new(GTK_WINDOW(*window), GTK_DIALOG_MODAL, kind, GTK_BUTTONS_YES_NO, "%s", message.c_str());
        gtk_window_set_title(GTK_WINDOW(dialog), title.c_str());
        gtk_dialog_set_default_response(GTK_DIALOG(dialog), GTK_RESPONSE_NO);
        const bool yes = gtk_dialog_run(GTK_DIALOG(dialog)) == GTK_RESPONSE_YES;
        gtk_widget_destroy(dialog);
        return yes;
    }
    void inform(const std::string& message) override
    {
        auto* dialog = gtk_message_dialog_new(GTK_WINDOW(*window), GTK_DIALOG_MODAL, GTK_MESSAGE_INFO, GTK_BUTTONS_OK, "%s", message.c_str());
        gtk_window_set_title(GTK_WINDOW(dialog), "VibeLight");
        gtk_dialog_run(GTK_DIALOG(dialog));
        gtk_widget_destroy(dialog);
    }
    bool copyText(const std::string& text) override
    {
        gtk_clipboard_set_text(gtk_clipboard_get(GDK_SELECTION_CLIPBOARD), text.c_str(), -1);
        return true;
    }
    bool openFolder(const std::string& path) override
    {
        std::error_code ignored;
        std::filesystem::create_directories(path, ignored);
        gchar* uri = g_filename_to_uri(path.c_str(), nullptr, nullptr);
        const bool opened = uri && g_app_info_launch_default_for_uri(uri, nullptr, nullptr);
        g_free(uri);
        return opened;
    }
    void quit() override { if (quitProgram) quitProgram(); }
    bool windowVisible() override { return *window && gtk_widget_get_visible(*window); }
    void restoreWindow() override { if (*window) gtk_window_present(GTK_WINDOW(*window)); }
};

std::string systemLanguageTag()
{
    for (const char* name : {"LC_ALL", "LC_MESSAGES", "LANG"}) {
        const char* value = std::getenv(name);
        if (!value || !*value) continue;
        std::string tag(value);
        tag = tag.substr(0, tag.find_first_of(".@"));
        std::replace(tag.begin(), tag.end(), '_', '-');
        return tag;
    }
    return "en";
}
}

// The GTK controls of the window and the drawing of them; what they show and what they do comes from the controller.
struct LinuxGatewayUi::Impl {
    GtkPlatform platform;
    HostOperation operation;
    bool background = false;
    std::thread worker;
    std::mutex mutex;
    std::optional<HostView> completed;
    std::function<void(HostView)> pending;
    std::unique_ptr<hostwindow::Controller> controller;
    hoststyle::WindowColors colors;
    hostlayout::Result placed;
    GtkWidget *window = nullptr, *scroller = nullptr, *fixed = nullptr;
    GtkCssProvider* css = nullptr;
    std::map<int, GtkWidget*> nodes;
    std::string appliedTheme;
    std::uint64_t appliedLayout = 0;
    int clientWidth = 984, clientHeight = 741;
    bool built = false, inLayout = false, applying = false, wasRenaming = false;
    guint timer = 0;

    GtkWidget* node(int id) const { auto it = nodes.find(id); return it == nodes.end() ? nullptr : it->second; }

    // ---- widgets
    void style(GtkWidget* widget, std::initializer_list<const char*> classes)
    {
        auto* context = gtk_widget_get_style_context(widget);
        for (const char* name : classes) gtk_style_context_add_class(context, name);
    }
    GtkWidget* add(int id, GtkWidget* widget)
    {
        gtk_widget_set_no_show_all(widget, TRUE);
        gtk_fixed_put(GTK_FIXED(fixed), widget, 0, 0);
        nodes[id] = widget;
        return widget;
    }
    GtkWidget* text(int id, FontRole font = FontRole::Body)
    {
        auto* label = gtk_label_new("");
        gtk_label_set_xalign(GTK_LABEL(label), 0);
        gtk_label_set_yalign(GTK_LABEL(label), 0);
        gtk_label_set_line_wrap(GTK_LABEL(label), TRUE);
        gtk_label_set_line_wrap_mode(GTK_LABEL(label), PANGO_WRAP_WORD_CHAR);
        gtk_label_set_ellipsize(GTK_LABEL(label), PANGO_ELLIPSIZE_END);
        style(label, {"vl-label", FontClass[static_cast<int>(font)]});
        return add(id, label);
    }
    GtkWidget* chip(int id, bool panel = true)
    {
        auto* area = gtk_drawing_area_new();
        auto* state = new ChipState;
        state->panel = panel;
        g_object_set_data_full(G_OBJECT(area), "chip", state, [](gpointer data) { delete static_cast<ChipState*>(data); });
        g_signal_connect(area, "draw", G_CALLBACK(drawChip), this);
        return add(id, area);
    }
    GtkWidget* button(int id)
    {
        auto* widget = gtk_button_new_with_label("");
        gtk_widget_set_focus_on_click(widget, FALSE);
        style(widget, {"vl-button", "vl-body"});
        g_object_set_data(G_OBJECT(widget), "id", GINT_TO_POINTER(id));
        g_signal_connect(widget, "clicked", G_CALLBACK(onClicked), this);
        return add(id, widget);
    }
    GtkWidget* toggle(int id)
    {
        auto* area = gtk_drawing_area_new();
        auto* state = new ToggleState;
        g_object_set_data_full(G_OBJECT(area), "toggle", state, [](gpointer data) { delete static_cast<ToggleState*>(data); });
        gtk_widget_set_can_focus(area, TRUE);
        gtk_widget_add_events(area, GDK_BUTTON_PRESS_MASK);
        g_object_set_data(G_OBJECT(area), "id", GINT_TO_POINTER(id));
        g_signal_connect(area, "draw", G_CALLBACK(drawToggle), this);
        g_signal_connect(area, "button-press-event", G_CALLBACK(onToggleClicked), this);
        return add(id, area);
    }
    GtkWidget* entry(int id, FontRole font, bool readonly, int maxLength)
    {
        auto* widget = gtk_entry_new();
        style(widget, {"vl-field", FontClass[static_cast<int>(font)]});
        if (readonly) { gtk_editable_set_editable(GTK_EDITABLE(widget), FALSE); style(widget, {"vl-readonly"}); }
        if (maxLength) gtk_entry_set_max_length(GTK_ENTRY(widget), maxLength);
        g_object_set_data(G_OBJECT(widget), "id", GINT_TO_POINTER(id));
        return add(id, widget);
    }
    GtkWidget* combo(int id)
    {
        auto* widget = gtk_combo_box_text_new();
        style(widget, {"vl-field", "vl-body"});
        g_object_set_data(G_OBJECT(widget), "id", GINT_TO_POINTER(id));
        g_signal_connect(widget, "changed", G_CALLBACK(onChoice), this);
        return add(id, widget);
    }
    std::string fieldText(int id) const
    {
        auto* widget = node(id);
        return widget && GTK_IS_ENTRY(widget) ? gtk_entry_get_text(GTK_ENTRY(widget)) : std::string();
    }

    // ---- drawing
    static gboolean drawChip(GtkWidget* widget, cairo_t* cr, gpointer data)
    {
        auto* self = static_cast<Impl*>(data);
        auto* state = static_cast<ChipState*>(g_object_get_data(G_OBJECT(widget), "chip"));
        const int w = gtk_widget_get_allocated_width(widget), h = gtk_widget_get_allocated_height(widget);
        const bool sidebar = !state->panel;
        if (sidebar) { paintRgb(cr, self->colors.sidebar); cairo_rectangle(cr, 0, 0, w, h); cairo_fill(cr); }
        if (!state->shown || state->text.empty()) return TRUE;
        const auto chip = sidebar ? hoststyle::sidebarChipColors(state->kind, self->colors) : hoststyle::chipColors(state->kind);
        auto* font = strongFont();
        auto* layout = pango_cairo_create_layout(cr);
        pango_layout_set_font_description(layout, font);
        pango_layout_set_text(layout, state->text.c_str(), -1);
        int textWidth = 0, textHeight = 0;
        pango_layout_get_pixel_size(layout, &textWidth, &textHeight);
        const double width = std::min<double>(w, textWidth + 30), left = hoststyle::chipLeft(w, static_cast<int>(width), sidebar);
        roundedPath(cr, left + 0.5, 0.5, width - 1, h - 1, (h - 1) / 2.0);
        paintRgb(cr, chip.back); cairo_fill_preserve(cr); cairo_set_line_width(cr, 1); cairo_stroke(cr);
        paintRgb(cr, chip.text);
        cairo_new_path(cr);
        cairo_arc(cr, left + 13, h / 2.0, 4, 0, 2 * M_PI); cairo_fill(cr);
        cairo_move_to(cr, left + 22, (h - textHeight) / 2.0);
        pango_cairo_show_layout(cr, layout);
        g_object_unref(layout); pango_font_description_free(font);
        return TRUE;
    }
    static gboolean drawToggle(GtkWidget* widget, cairo_t* cr, gpointer data)
    {
        auto* self = static_cast<Impl*>(data);
        const bool on = static_cast<ToggleState*>(g_object_get_data(G_OBJECT(widget), "toggle"))->on;
        const bool enabled = gtk_widget_is_sensitive(widget);
        const int w = gtk_widget_get_allocated_width(widget), h = gtk_widget_get_allocated_height(widget);
        const auto& c = self->colors;
        const int height = 22, width = 42, top = (h - height) / 2, left = w - width;
        roundedPath(cr, left + 0.5, top + 0.5, width - 1, height - 1, (height - 1) / 2.0);
        paintRgb(cr, on ? c.primary : c.button); cairo_fill_preserve(cr);
        paintRgb(cr, on ? c.accent : c.border); cairo_set_line_width(cr, 1); cairo_stroke(cr);
        const int inset = 3, size = height - inset * 2, knob = on ? left + width - inset - size : left + inset;
        paintRgb(cr, enabled ? (on ? c.text : c.muted) : c.border);
        cairo_new_path(cr);
        cairo_arc(cr, knob + size / 2.0, top + inset + size / 2.0, size / 2.0, 0, 2 * M_PI); cairo_fill(cr);
        if (gtk_widget_has_focus(widget)) {
            const double dash[] = {1.0, 1.0};
            cairo_set_dash(cr, dash, 2, 0); paintRgb(cr, c.text);
            cairo_rectangle(cr, left - 2.5, top - 2.5, width + 5, height + 5); cairo_stroke(cr);
        }
        return TRUE;
    }
    static gboolean drawCanvas(GtkWidget* widget, cairo_t* cr, gpointer data)
    {
        auto* self = static_cast<Impl*>(data);
        const auto& c = self->colors;
        const int w = gtk_widget_get_allocated_width(widget), h = gtk_widget_get_allocated_height(widget);
        paintRgb(cr, c.background); cairo_rectangle(cr, 0, 0, w, h); cairo_fill(cr);
        paintRgb(cr, c.sidebar); cairo_rectangle(cr, 0, 0, SidebarWidth, h); cairo_fill(cr);
        for (const auto& card : self->placed.cards) {
            roundedPath(cr, card.x + 0.5, card.y + 0.5, card.w - 1, card.h - 1, hoststyle::CardRadius);
            paintRgb(cr, c.panel); cairo_fill_preserve(cr); paintRgb(cr, c.border); cairo_set_line_width(cr, 1); cairo_stroke(cr);
        }
        auto* font = strongFont();
        for (const auto& mark : self->placed.marks) {
            const auto ok = hoststyle::chipColors(Chip::Ok);
            const double cx = mark.bounds.x + mark.bounds.w / 2.0, cy = mark.bounds.y + mark.bounds.h / 2.0;
            cairo_new_path(cr);
            cairo_arc(cr, cx, cy, mark.bounds.w / 2.0 - 0.5, 0, 2 * M_PI);
            paintRgb(cr, mark.done ? ok.back : c.button); cairo_fill_preserve(cr);
            paintRgb(cr, mark.done ? ok.back : c.border); cairo_set_line_width(cr, 1); cairo_stroke(cr);
            auto* layout = pango_cairo_create_layout(cr);
            pango_layout_set_font_description(layout, font);
            pango_layout_set_text(layout, mark.done ? "\xE2\x9C\x93" : std::to_string(mark.number).c_str(), -1);
            int tw = 0, th = 0;
            pango_layout_get_pixel_size(layout, &tw, &th);
            paintRgb(cr, mark.done ? ok.text : c.muted);
            cairo_move_to(cr, cx - tw / 2.0, cy - th / 2.0);
            pango_cairo_show_layout(cr, layout);
            g_object_unref(layout);
        }
        pango_font_description_free(font);
        return FALSE; // the controls are drawn over it
    }

    // ---- showing what the controller describes
    void applyTheme()
    {
        appliedTheme = controller->themeId();
        setApprovalTheme(appliedTheme);
        colors = hoststyle::colorsFor(appliedTheme);
        const auto sheet = hoststyle::windowCss(appliedTheme);
        gtk_css_provider_load_from_data(css, sheet.c_str(), static_cast<gssize>(sheet.size()), nullptr);
        if (fixed) gtk_widget_queue_draw(fixed);
    }
    void relayout()
    {
        if (!built || inLayout || !controller) return;
        inLayout = true;
        placed = controller->layout(clientWidth, clientHeight);
        appliedLayout = controller->layoutVersion();
        std::set<int> shown;
        for (const auto& control : placed.controls) {
            auto* widget = node(control.id);
            if (!widget || !control.visible) continue;
            shown.insert(control.id);
            gtk_fixed_move(GTK_FIXED(fixed), widget, control.rect.x, control.rect.y);
            // A Windows drop-down list is placed with the height of its open list; closed, it is one line tall.
            gtk_widget_set_size_request(widget, control.rect.w, GTK_IS_COMBO_BOX(widget) ? 28 : control.rect.h);
            if (GTK_IS_LABEL(widget)) gtk_label_set_lines(GTK_LABEL(widget), std::max(1, static_cast<int>(control.rect.h / 20.0)));
            gtk_widget_show(widget);
        }
        for (const auto& [id, widget] : nodes)
            if (!shown.count(id)) gtk_widget_hide(widget);
        gtk_widget_queue_draw(fixed);
        inLayout = false;
    }
    void apply()
    {
        if (!built || applying || !controller) return;
        applying = true;
        if (controller->themeId() != appliedTheme) applyTheme();
        for (const auto& [id, state] : controller->controls()) {
            auto* widget = node(id);
            if (!widget) continue;
            if (GTK_IS_COMBO_BOX_TEXT(widget)) {
                g_signal_handlers_block_matched(widget, G_SIGNAL_MATCH_DATA, 0, 0, nullptr, nullptr, this);
                gtk_combo_box_text_remove_all(GTK_COMBO_BOX_TEXT(widget));
                for (const auto& item : state.items) gtk_combo_box_text_append_text(GTK_COMBO_BOX_TEXT(widget), item.c_str());
                gtk_combo_box_set_active(GTK_COMBO_BOX(widget), state.selectedItem);
                g_signal_handlers_unblock_matched(widget, G_SIGNAL_MATCH_DATA, 0, 0, nullptr, nullptr, this);
            } else if (GTK_IS_ENTRY(widget)) {
                // A field being edited keeps what the user types.
                if (!gtk_widget_has_focus(widget) && state.text != gtk_entry_get_text(GTK_ENTRY(widget))) gtk_entry_set_text(GTK_ENTRY(widget), state.text.c_str());
            } else if (GTK_IS_BUTTON(widget)) {
                if (state.text != gtk_button_get_label(GTK_BUTTON(widget))) gtk_button_set_label(GTK_BUTTON(widget), state.text.c_str());
                setClass(widget, "vl-selected", state.selected);
                setClass(widget, "vl-primary", state.primary);
            } else if (GTK_IS_LABEL(widget)) {
                if (state.text != gtk_label_get_text(GTK_LABEL(widget))) gtk_label_set_text(GTK_LABEL(widget), state.text.c_str());
            } else if (auto* chipState = static_cast<ChipState*>(g_object_get_data(G_OBJECT(widget), "chip"))) {
                chipState->shown = state.chip.has_value();
                chipState->kind = state.chip.value_or(Chip::Idle);
                chipState->text = state.text;
                gtk_widget_queue_draw(widget);
            } else if (auto* toggleState = static_cast<ToggleState*>(g_object_get_data(G_OBJECT(widget), "toggle"))) {
                toggleState->on = state.toggle.value_or(false);
                gtk_widget_queue_draw(widget);
            }
            if (gtk_widget_is_sensitive(widget) != state.enabled) gtk_widget_set_sensitive(widget, state.enabled);
        }
        if (controller->layoutVersion() != appliedLayout) relayout();
        if (controller->renaming() && !wasRenaming) gtk_widget_grab_focus(node(RenameEdit));
        wasRenaming = controller->renaming();
        applying = false;
    }
    void setClass(GtkWidget* widget, const char* name, bool on)
    {
        auto* context = gtk_widget_get_style_context(widget);
        if (on) gtk_style_context_add_class(context, name); else gtk_style_context_remove_class(context, name);
    }

    // ---- GTK callbacks
    static void onClicked(GtkWidget* widget, gpointer data)
    {
        auto* self = static_cast<Impl*>(data);
        const int id = GPOINTER_TO_INT(g_object_get_data(G_OBJECT(widget), "id"));
        self->controller->command(id, id == PortSave ? self->fieldText(PortEdit) : id == RenameSave ? self->fieldText(RenameEdit) : std::string());
    }
    static gboolean onToggleClicked(GtkWidget* widget, GdkEventButton*, gpointer data)
    {
        if (!gtk_widget_is_sensitive(widget)) return TRUE;
        gtk_widget_grab_focus(widget);
        static_cast<Impl*>(data)->controller->command(GPOINTER_TO_INT(g_object_get_data(G_OBJECT(widget), "id")));
        return TRUE;
    }
    static void onChoice(GtkComboBox* list, gpointer data)
    {
        auto* self = static_cast<Impl*>(data);
        if (self->applying) return;
        self->controller->choose(GPOINTER_TO_INT(g_object_get_data(G_OBJECT(list), "id")), gtk_combo_box_get_active(list));
    }
    static void onEntryActivated(GtkEntry* entry, gpointer data)
    {
        const int id = GPOINTER_TO_INT(g_object_get_data(G_OBJECT(entry), "id"));
        static_cast<Impl*>(data)->controller->submit(id, gtk_entry_get_text(entry));
    }
    static gboolean onHostFocusOut(GtkWidget* widget, GdkEvent*, gpointer data)
    {
        static_cast<Impl*>(data)->controller->submit(HostEdit, gtk_entry_get_text(GTK_ENTRY(widget)));
        return FALSE;
    }
    static void onScrollerAllocated(GtkWidget*, GdkRectangle* area, gpointer data)
    {
        auto* self = static_cast<Impl*>(data);
        if (self->clientWidth == area->width && self->clientHeight == area->height) return;
        self->clientWidth = area->width; self->clientHeight = area->height;
        self->relayout();
    }
    static gboolean onTimer(gpointer data) { static_cast<Impl*>(data)->controller->tick(); return G_SOURCE_CONTINUE; }
    static gboolean onDelete(GtkWidget*, GdkEvent*, gpointer data) { static_cast<Impl*>(data)->controller->requestExit(); return TRUE; }

    // ---- construction
    // A gateway action on a worker thread; the answer is handed back to the GTK thread, like the Windows window does.
    void startAction(HostAction action, const std::string& argument, std::function<void(HostView)> done)
    {
        if (!background) { done(operation(action, argument)); return; }
        pending = std::move(done);
        const auto previous = controller->view();
        if (worker.joinable()) worker.join();
        worker = std::thread([this, action, argument, previous] {
            HostView result;
            try { result = operation(action, argument); }
            catch (...) {
                result = previous; result.pin.clear();
                result.status = action == HostAction::SaveStartup || action == HostAction::FinishSetup ?
                    hosttext::startupSaveError(true) :
                    action == HostAction::StartSaved ? "Saved setup could not start. Check the private setup, then press Start gateway." :
                    action == HostAction::Poll ? previous.status : "Operation failed. Private files were preserved. Check the gateway setup.";
            }
            { const std::lock_guard lock(mutex); completed = std::move(result); }
            g_main_context_invoke(nullptr, onCompleted, this);
        });
    }
    static gboolean onCompleted(gpointer data)
    {
        auto* self = static_cast<Impl*>(data);
        HostView result = self->controller->view();
        { const std::lock_guard lock(self->mutex); if (self->completed) { result = std::move(*self->completed); self->completed.reset(); } }
        auto done = std::move(self->pending);
        self->pending = nullptr;
        if (done) done(std::move(result));
        return G_SOURCE_REMOVE;
    }

    void build(HostOperation gatewayOperation, HostView initial, std::function<void()> quit,
               std::function<hostwindow::PcInfo()> pcInfo)
    {
        operation = std::move(gatewayOperation);
        platform.window = &window;
        platform.quitProgram = std::move(quit);
        hostwindow::Options options;
        options.system = hostwindow::System::Linux;
        options.platform = &platform;
        options.run = [this](HostAction action, const std::string& argument, std::function<void(HostView)> done) { startAction(action, argument, std::move(done)); };
        options.clock = {[] { return static_cast<std::int64_t>(g_get_monotonic_time() / 1000); }, [] { return static_cast<std::int64_t>(std::time(nullptr)); },
            [] { const auto now = std::time(nullptr); std::tm local{}; localtime_r(&now, &local); return static_cast<std::int64_t>(local.tm_gmtoff); }};
        options.pc = pcInfo ? std::move(pcInfo) : std::function<hostwindow::PcInfo()>{localPcInfo};
        options.systemLanguage = systemLanguageTag;
        options.changed = [this] { apply(); };
        css = gtk_css_provider_new();
        gtk_style_context_add_provider_for_screen(gdk_screen_get_default(), GTK_STYLE_PROVIDER(css), GTK_STYLE_PROVIDER_PRIORITY_APPLICATION + 1);
        // The Windows window has no fades; without them a screen is the same whenever it is looked at.
        g_object_set(gtk_settings_get_default(), "gtk-application-prefer-dark-theme", TRUE, "gtk-enable-animations", FALSE, nullptr);
        window = gtk_window_new(GTK_WINDOW_TOPLEVEL);
        style(window, {"vl"});
        gtk_window_set_title(GTK_WINDOW(window), "VibeLight WebRTC - Gateway");
        gtk_window_set_icon_name(GTK_WINDOW(window), "vibelight-gateway");
        gtk_window_set_default_size(GTK_WINDOW(window), 984, 741);
        GdkGeometry minimum{};
        minimum.min_width = MinimumWidth - 16; minimum.min_height = MinimumHeight - 39;
        gtk_window_set_geometry_hints(GTK_WINDOW(window), nullptr, &minimum, GDK_HINT_MIN_SIZE);
        g_signal_connect(window, "delete-event", G_CALLBACK(onDelete), this);
        // The window shows its controls at fixed places, like the Windows window; a scrolled window keeps the contents'
        // own size from resizing it.
        scroller = gtk_scrolled_window_new(nullptr, nullptr);
        gtk_scrolled_window_set_policy(GTK_SCROLLED_WINDOW(scroller), GTK_POLICY_EXTERNAL, GTK_POLICY_EXTERNAL);
        gtk_scrolled_window_set_shadow_type(GTK_SCROLLED_WINDOW(scroller), GTK_SHADOW_NONE);
        fixed = gtk_fixed_new();
        gtk_container_add(GTK_CONTAINER(scroller), fixed);
        gtk_container_add(GTK_CONTAINER(window), scroller);
        g_signal_connect(fixed, "draw", G_CALLBACK(drawCanvas), this);
        g_signal_connect(scroller, "size-allocate", G_CALLBACK(onScrollerAllocated), this);

        text(Brand, FontRole::Brand); text(Version, FontRole::Small);
        for (int id : {Overview, TvAccess, Settings, Exit}) button(id);
        chip(RunningChip, false);
        text(Title, FontRole::Heading); text(Subtitle, FontRole::Small); button(StartStop); text(Notice, FontRole::Small);
        // Overview
        text(SetupLabel, FontRole::Small);
        for (int i = 0; i < 3; ++i) { text(StepTitle + i); text(StepDetail + i, FontRole::Small); chip(StepChip + i); button(StepButton + i); }
        text(PinText, FontRole::Value);
        text(StreamLabel, FontRole::Small); text(StreamGame, FontRole::Heading); chip(StreamTv);
        for (int i = 0; i < 3; ++i) { text(KpiLabel + i, FontRole::Small); text(KpiValue + i, FontRole::Value); }
        text(AddressLabel, FontRole::Small);
        entry(Address, FontRole::Code, true, 0);
        button(CopyAddress); text(PortText, FontRole::Small); button(OtherAddresses);
        // TVs
        text(PairingLabel, FontRole::Small); text(PairingText); text(Countdown, FontRole::Big); button(PairingButton);
        text(TvHeader, FontRole::Small); text(EmptyTvs); button(TvsPrevious); button(TvsNext);
        for (int i = 0; i < 16; ++i) { text(RowTitle + i); text(RowDetail + i, FontRole::Small); chip(RowChip + i); button(RowRename + i); button(RowRevoke + i); }
        entry(RenameEdit, FontRole::Body, false, 32); button(RenameSave); button(RenameCancel);
        g_signal_connect(node(RenameEdit), "activate", G_CALLBACK(onEntryActivated), this);
        text(CertificateLabel, FontRole::Small); button(CertificateToggle); text(CertificateText, FontRole::Code);
        // Settings
        text(SettingsNote, FontRole::Small); text(WindowsLabel, FontRole::Small);
        toggle(StartupToggle); text(StartupText); text(StartupHint, FontRole::Small);
        toggle(MinimizedToggle); text(MinimizedText); text(TrayHint, FontRole::Small);
        text(LanguageText); combo(LanguageList); text(ThemeText); combo(ThemeList);
        text(SunshineLabel, FontRole::Small);
        entry(HostEdit, FontRole::Code, false, 253);
        g_signal_connect(node(HostEdit), "activate", G_CALLBACK(onEntryActivated), this);
        g_signal_connect(node(HostEdit), "focus-out-event", G_CALLBACK(onHostFocusOut), this);
        text(HostHint, FontRole::Small); chip(HostChip);
        text(UpdatesLabel, FontRole::Small); toggle(UpdateToggle); text(UpdateText); text(UpdateStatus, FontRole::Small);
        text(LogsText); text(LogsHint, FontRole::Small); button(OpenLogs); button(CopyLogs);
        button(AdvancedToggle); text(AdvancedHint, FontRole::Small);
        text(PortLabel, FontRole::Small); entry(PortEdit, FontRole::Code, false, 5); button(PortSave); button(Recover);

        built = true;
        controller = std::make_unique<hostwindow::Controller>(std::move(options), std::move(initial));
        apply();
        timer = g_timeout_add(Tick, onTimer, this);
    }
};

LinuxGatewayUi::LinuxGatewayUi(HostOperation operation, HostView initial, std::function<void()> quit, bool background,
                               std::function<hostwindow::PcInfo()> pcInfo) : impl_(std::make_unique<Impl>())
{
    impl_->background = background;
    impl_->build(std::move(operation), std::move(initial), std::move(quit), std::move(pcInfo));
}

LinuxGatewayUi::~LinuxGatewayUi()
{
    if (impl_->timer) g_source_remove(impl_->timer);
    if (impl_->worker.joinable()) impl_->worker.join();
}

GtkWidget* LinuxGatewayUi::window() const { return impl_->window; }
void LinuxGatewayUi::showPage(int page) { impl_->controller->select(page); }
void LinuxGatewayUi::perform(HostAction action) { impl_->controller->perform(action); }
void LinuxGatewayUi::setView(const HostView& view) { impl_->controller->setView(view); }
void LinuxGatewayUi::setSections(bool showCertificate, bool showAdvanced) { impl_->controller->setSections(showCertificate, showAdvanced); }

void showLinuxStartupError(const std::string& headline, const std::string& detail)
{
    if (!gtk_init_check(nullptr, nullptr)) return;
    auto* dialog = gtk_message_dialog_new(nullptr, GTK_DIALOG_MODAL, GTK_MESSAGE_ERROR, GTK_BUTTONS_CLOSE, "%s", headline.c_str());
    gtk_message_dialog_format_secondary_text(GTK_MESSAGE_DIALOG(dialog), "%s", detail.c_str());
    gtk_window_set_title(GTK_WINDOW(dialog), "VibeLight");
    gtk_window_set_position(GTK_WINDOW(dialog), GTK_WIN_POS_CENTER);
    gtk_dialog_run(GTK_DIALOG(dialog));
    gtk_widget_destroy(dialog);
}

int runLinuxGatewayUi(HostOperation operation, const HostUiOptions& options)
{
    LinuxGatewayUi ui(std::move(operation), options.initial, [] { gtk_main_quit(); }, true);
    gtk_widget_show_all(ui.window());
    if (options.startSaved) ui.perform(HostAction::StartSaved);
    gtk_main();
    return 0;
}

} // namespace gateway
