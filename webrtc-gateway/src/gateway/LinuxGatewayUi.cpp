#include "gateway/LinuxGatewayUi.h"

#include "gateway/HostText.h"
#include "gateway/HostViewModel.h"
#include "gateway/HostWindowLayout.h"
#include "gateway/HostWindowStyle.h"
#include "gateway/LanSignaling.h"
#include "gateway/TvLabels.h"

#include <arpa/inet.h>
#include <ifaddrs.h>
#include <net/if.h>
#include <netinet/in.h>
#include <nlohmann/json.hpp>
#include <unistd.h>

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <ctime>
#include <filesystem>
#include <map>
#include <set>

namespace gateway {
namespace {
using namespace hostlayout;
using hostview::Chip;
using hostview::StepAction;
using hoststyle::FontRole;

constexpr int Tick = 1000;
constexpr const char* Languages[] = {"auto", "en", "pt-BR", "es"};
constexpr const char* Themes[] = {"prism", "emerald", "midnight", "classic"};
constexpr const char* Notes = "Not available in this Linux build yet.";

struct PcInfo { std::string name = "Name unavailable", addresses, primary; bool hasLanAddress = false, multipleAddresses = false; };

PcInfo localPcInfo()
{
    PcInfo info;
    char name[256]{};
    if (gethostname(name, sizeof name - 1) == 0 && name[0]) info.name = name;
    std::vector<std::pair<int, std::string>> values;
    ifaddrs* list = nullptr;
    if (getifaddrs(&list) == 0) {
        for (auto* entry = list; entry; entry = entry->ifa_next) {
            if (!entry->ifa_addr || !(entry->ifa_flags & IFF_UP) || (entry->ifa_flags & IFF_LOOPBACK)) continue;
            char text[INET6_ADDRSTRLEN]{};
            if (entry->ifa_addr->sa_family == AF_INET) {
                const auto* ipv4 = &reinterpret_cast<sockaddr_in*>(entry->ifa_addr)->sin_addr;
                const auto ip = ntohl(ipv4->s_addr);
                if (!ip || (ip >> 24) == 127 || (ip >> 16) == 0xa9fe) continue;
                if (inet_ntop(AF_INET, ipv4, text, sizeof text) && localSignalingAddress(text)) values.emplace_back(1, text);
            } else if (entry->ifa_addr->sa_family == AF_INET6) {
                const auto* ipv6 = &reinterpret_cast<sockaddr_in6*>(entry->ifa_addr)->sin6_addr;
                // ULA addresses need no zone identifier (which browser URLs reject).
                if ((ipv6->s6_addr[0] & 0xfe) == 0xfc && inet_ntop(AF_INET6, ipv6, text, sizeof text)) values.emplace_back(2, "[" + std::string(text) + "]");
            }
        }
        freeifaddrs(list);
    }
    std::sort(values.begin(), values.end());
    values.erase(std::unique(values.begin(), values.end(), [](const auto& a, const auto& b) { return a.second == b.second; }), values.end());
    if (!values.empty()) {
        info.hasLanAddress = true;
        info.primary = values.front().second;
        info.multipleAddresses = values.size() > 1;
        for (const auto& [rank, address] : values) {
            if (!info.addresses.empty()) info.addresses += "\n";
            info.addresses += address;
            if (info.addresses.size() > 600) break;
        }
    }
    return info;
}

// The language tag the desktop session asks for, for the automatic choice.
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

std::string certificateText(const std::string& fingerprint)
{
    std::string result;
    for (std::size_t i = 0; i < fingerprint.size(); ++i) {
        if (i && i % 8 == 0) result += i == 32 ? "\n" : " ";
        result += fingerprint[i];
    }
    return result;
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
}

struct LinuxGatewayUi::Impl {
    HostOperation operation;
    std::function<void()> quit;
    HostView view;
    hostview::Screen screen;
    hoststyle::WindowColors colors;
    hostlayout::Result placed;
    PcInfo pc;
    GtkWidget *window = nullptr, *scroller = nullptr, *fixed = nullptr;
    GtkCssProvider* css = nullptr;
    std::map<int, GtkWidget*> nodes;
    std::set<int> sidebar;
    int page = Overview, tvPage = 0, clientWidth = 984, clientHeight = 741;
    bool built = false, showCertificate = false, showAdvanced = false, inLayout = false, closing = false;
    std::string renaming, notice, shape;
    std::int64_t pairingDeadline = 0;
    guint timer = 0;

    hosttext::Language language() const { return hosttext::activeLanguage(); }
    std::string t(std::string_view english) const { return hosttext::text(language(), english); }
    GtkWidget* node(int id) const { auto it = nodes.find(id); return it == nodes.end() ? nullptr : it->second; }
    static std::int64_t monotonicMs() { return g_get_monotonic_time() / 1000; }

    // ---- widgets
    void style(GtkWidget* widget, std::initializer_list<const char*> classes)
    {
        auto* context = gtk_widget_get_style_context(widget);
        for (const char* name : classes) gtk_style_context_add_class(context, name);
    }
    GtkWidget* add(int id, GtkWidget* widget, bool side = false)
    {
        gtk_widget_set_no_show_all(widget, TRUE);
        gtk_fixed_put(GTK_FIXED(fixed), widget, 0, 0);
        nodes[id] = widget;
        if (side) sidebar.insert(id);
        return widget;
    }
    GtkWidget* text(int id, FontRole font = FontRole::Body, bool side = false)
    {
        auto* label = gtk_label_new("");
        gtk_label_set_xalign(GTK_LABEL(label), 0);
        gtk_label_set_yalign(GTK_LABEL(label), 0);
        gtk_label_set_line_wrap(GTK_LABEL(label), TRUE);
        gtk_label_set_line_wrap_mode(GTK_LABEL(label), PANGO_WRAP_WORD_CHAR);
        gtk_label_set_ellipsize(GTK_LABEL(label), PANGO_ELLIPSIZE_END);
        style(label, {"vl-label", FontClass[static_cast<int>(font)]});
        return add(id, label, side);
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
    GtkWidget* button(int id, bool primary = false, bool side = false)
    {
        auto* widget = gtk_button_new_with_label("");
        gtk_widget_set_focus_on_click(widget, FALSE);
        style(widget, {"vl-button", "vl-body"});
        if (primary) gtk_style_context_add_class(gtk_widget_get_style_context(widget), "vl-primary");
        g_object_set_data(G_OBJECT(widget), "id", GINT_TO_POINTER(id));
        g_signal_connect(widget, "clicked", G_CALLBACK(onClicked), this);
        return add(id, widget, side);
    }
    GtkWidget* toggle(int id)
    {
        auto* area = gtk_drawing_area_new();
        auto* state = new ToggleState;
        g_object_set_data_full(G_OBJECT(area), "toggle", state, [](gpointer data) { delete static_cast<ToggleState*>(data); });
        gtk_widget_set_can_focus(area, TRUE);
        gtk_widget_add_events(area, GDK_BUTTON_PRESS_MASK | GDK_KEY_PRESS_MASK);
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
        return add(id, widget);
    }

    // ---- what a control shows
    void label(int id, const std::string& value)
    {
        auto* widget = node(id);
        if (!widget) return;
        if (GTK_IS_LABEL(widget)) {
            if (value != gtk_label_get_text(GTK_LABEL(widget))) gtk_label_set_text(GTK_LABEL(widget), value.c_str());
        } else if (GTK_IS_BUTTON(widget)) {
            if (value != gtk_button_get_label(GTK_BUTTON(widget))) gtk_button_set_label(GTK_BUTTON(widget), value.c_str());
        } else if (GTK_IS_ENTRY(widget)) {
            if (value != gtk_entry_get_text(GTK_ENTRY(widget))) gtk_entry_set_text(GTK_ENTRY(widget), value.c_str());
        } else if (auto* state = static_cast<ChipState*>(g_object_get_data(G_OBJECT(widget), "chip"))) {
            state->text = value;
            gtk_widget_queue_draw(widget);
        }
    }
    void setChip(int id, Chip kind)
    {
        auto* widget = node(id);
        if (!widget) return;
        if (auto* state = static_cast<ChipState*>(g_object_get_data(G_OBJECT(widget), "chip"))) {
            state->kind = kind;
            state->shown = true;
            gtk_widget_queue_draw(widget);
        }
    }
    void setToggle(int id, bool on)
    {
        auto* widget = node(id);
        if (!widget) return;
        static_cast<ToggleState*>(g_object_get_data(G_OBJECT(widget), "toggle"))->on = on;
        gtk_widget_queue_draw(widget);
    }
    void enable(int id, bool enabled)
    {
        if (auto* widget = node(id)) gtk_widget_set_sensitive(widget, enabled);
    }
    void flag(int id, const char* name, bool on)
    {
        auto* widget = node(id);
        if (!widget) return;
        auto* context = gtk_widget_get_style_context(widget);
        if (on) gtk_style_context_add_class(context, name); else gtk_style_context_remove_class(context, name);
    }

    // ---- drawing
    static gboolean drawChip(GtkWidget* widget, cairo_t* cr, gpointer data)
    {
        auto* self = static_cast<Impl*>(data);
        auto* state = static_cast<ChipState*>(g_object_get_data(G_OBJECT(widget), "chip"));
        const int w = gtk_widget_get_allocated_width(widget), h = gtk_widget_get_allocated_height(widget);
        // A chip that is not on a card clears its own rectangle with the window color, like the Windows chip does.
        if (!state->panel) { paintRgb(cr, self->colors.background); cairo_rectangle(cr, 0, 0, w, h); cairo_fill(cr); }
        if (!state->shown || state->text.empty()) return TRUE;
        const auto chip = hoststyle::chipColors(state->kind);
        auto* font = strongFont();
        auto* layout = pango_cairo_create_layout(cr);
        pango_layout_set_font_description(layout, font);
        pango_layout_set_text(layout, state->text.c_str(), -1);
        int textWidth = 0, textHeight = 0;
        pango_layout_get_pixel_size(layout, &textWidth, &textHeight);
        const double width = std::min<double>(w, textWidth + 30), left = w - width;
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

    // ---- layout
    void relayout()
    {
        if (!built || inLayout) return;
        inLayout = true;
        hostlayout::Input input;
        input.page = page; input.width = clientWidth; input.height = clientHeight; input.screen = &screen;
        input.showCertificate = showCertificate; input.showAdvanced = showAdvanced; input.multipleAddresses = pc.multipleAddresses;
        input.tvPage = tvPage; input.renaming = renaming;
        placed = compute(input);
        tvPage = placed.tvPage;
        std::set<int> shown;
        for (const auto& control : placed.controls) {
            auto* widget = node(control.id);
            if (!widget) continue;
            if (!control.visible) continue;
            shown.insert(control.id);
            gtk_fixed_move(GTK_FIXED(fixed), widget, control.rect.x, control.rect.y);
            // A Windows drop-down list is placed with the height of its open list; closed, it is one line tall.
            gtk_widget_set_size_request(widget, control.rect.w, GTK_IS_COMBO_BOX(widget) ? 28 : control.rect.h);
            if (GTK_IS_LABEL(widget)) {
                const auto px = hoststyle::fontFor(FontRole::Body).px; (void)px;
                gtk_label_set_lines(GTK_LABEL(widget), std::max(1, static_cast<int>(control.rect.h / 20.0)));
            }
            gtk_widget_show(widget);
        }
        for (const auto& [id, widget] : nodes)
            if (!shown.count(id)) gtk_widget_hide(widget);
        gtk_widget_queue_draw(fixed);
        inLayout = false;
    }

    // ---- state
    void applyTheme()
    {
        const auto theme = view.preferences.theme.empty() ? std::string("prism") : view.preferences.theme;
        colors = hoststyle::colorsFor(theme);
        const auto sheet = hoststyle::windowCss(theme);
        gtk_css_provider_load_from_data(css, sheet.c_str(), static_cast<gssize>(sheet.size()), nullptr);
        if (fixed) gtk_widget_queue_draw(fixed);
    }
    void fill(int id, const char* const* values, int count, const char* current)
    {
        auto* list = node(id);
        if (!list) return;
        g_signal_handlers_block_matched(list, G_SIGNAL_MATCH_DATA, 0, 0, nullptr, nullptr, this);
        gtk_combo_box_text_remove_all(GTK_COMBO_BOX_TEXT(list));
        int selected = 0;
        for (int i = 0; i < count; ++i) {
            gtk_combo_box_text_append_text(GTK_COMBO_BOX_TEXT(list), t(values[i]).c_str());
            if (std::string(current) == (id == LanguageList ? Languages[i] : Themes[i])) selected = i;
        }
        gtk_combo_box_set_active(GTK_COMBO_BOX(list), selected);
        g_signal_handlers_unblock_matched(list, G_SIGNAL_MATCH_DATA, 0, 0, nullptr, nullptr, this);
    }
    void fillChoices()
    {
        static const char* const languageNames[] = {"Automatic", "English", "Português (Brasil)", "Español"};
        static const char* const themeNames[] = {"Prisma", "Esmeralda", "Meia-noite", "Clássico"};
        fill(LanguageList, languageNames, 4, view.preferences.language.c_str());
        fill(ThemeList, themeNames, 4, (view.preferences.theme.empty() ? "prism" : view.preferences.theme.c_str()));
    }
    void applyLanguage() { hosttext::setActiveLanguage(hosttext::resolveLanguage(view.preferences.language, systemLanguageTag())); }

    void render()
    {
        if (!built) return;
        const auto now = std::time(nullptr);
        std::tm local{};
        localtime_r(&now, &local);
        const auto remaining = pairingDeadline > monotonicMs() ? pairingDeadline - monotonicMs() : 0;
        view.pairingRemainingMs = static_cast<std::uint64_t>(remaining);
        screen = hostview::describe(view, language(), now, local.tm_gmtoff);
        // Sidebar
        label(Version, screen.version); label(RunningChip, screen.running);
        setChip(RunningChip, screen.runningKind == Chip::Ok ? Chip::Ok : Chip::Idle);
        label(Overview, t("Overview")); label(TvAccess, t("TVs")); label(Settings, t("Settings")); label(Exit, t("Exit"));
        for (int id : {Overview, TvAccess, Settings}) flag(id, "vl-selected", id == page);
        // Header and notice
        if (page == Overview) { label(Title, screen.title); label(Subtitle, screen.subtitle); }
        else if (page == TvAccess) { label(Title, t("TVs")); label(Subtitle, t("Only TVs you approve can connect. Each TV remembers this PC.")); }
        else { label(Title, t("Settings")); label(Subtitle, ""); }
        label(StartStop, screen.startStop);
        flag(StartStop, "vl-primary", !view.running);
        label(Notice, !view.startupWarning.empty() ? t(view.startupWarning) : !notice.empty() ? notice : t(view.status));
        // Overview
        label(SetupLabel, t("SETUP"));
        for (int i = 0; i < static_cast<int>(screen.steps.size()) && i < 3; ++i) {
            const auto& step = screen.steps[static_cast<std::size_t>(i)];
            label(StepTitle + i, step.title); label(StepDetail + i, step.detail); label(StepChip + i, step.chip);
            setChip(StepChip + i, step.kind);
            label(StepButton + i, step.actionLabel);
        }
        label(PinText, screen.pin);
        if (screen.stream) {
            label(StreamLabel, t("NOW STREAMING")); label(StreamGame, screen.stream->game); label(StreamTv, screen.stream->tv);
            setChip(StreamTv, Chip::Ok);
            const std::string names[] = {"Video", "Bitrate", "Duration"};
            const std::string values[] = {screen.stream->video, screen.stream->bitrate, screen.stream->duration};
            for (int i = 0; i < 3; ++i) { label(KpiLabel + i, t(names[i])); label(KpiValue + i, values[i]); }
        }
        label(AddressLabel, t("ADDRESS FOR THE TV"));
        label(Address, pc.hasLanAddress ? pc.primary : t("No LAN address")); label(PortText, screen.port);
        label(CopyAddress, t("Copy")); label(OtherAddresses, t("Other addresses")); enable(CopyAddress, pc.hasLanAddress);
        // TVs
        label(PairingLabel, t(screen.pairingOpen ? "PAIRING OPEN" : "PAIRING CLOSED"));
        label(PairingText, screen.pairingOpen ? hosttext::format(t("On the TV: open VibeLight and choose {0}. Approve the request that appears here."), {pc.name})
            : t("Pairing opens for 15 minutes."));
        label(Countdown, screen.countdown); label(PairingButton, t(screen.pairingOpen ? "Close" : "Pair a TV"));
        enable(PairingButton, view.running);
        label(TvHeader, screen.tvHeader); label(EmptyTvs, t("No TV authorized yet")); label(TvsPrevious, "<"); label(TvsNext, ">");
        for (int i = 0; i < static_cast<int>(screen.tvRows.size()) && i < 16; ++i) {
            const auto& row = screen.tvRows[static_cast<std::size_t>(i)];
            label(RowTitle + i, row.title); label(RowDetail + i, row.detail); label(RowChip + i, t("Streaming")); setChip(RowChip + i, Chip::Ok);
            label(RowRename + i, t("Rename")); label(RowRevoke + i, t("Revoke"));
            enable(RowRename + i, view.running); enable(RowRevoke + i, view.running);
        }
        label(RenameSave, t("Save")); label(RenameCancel, t("Cancel"));
        label(CertificateLabel, t("PC certificate (SHA-256): compare it on the TV while pairing"));
        label(CertificateToggle, t(showCertificate ? "Hide" : "Show"));
        label(CertificateText, view.fingerprint.empty() ? t("Start the gateway to create this PC's private identity.") : certificateText(view.fingerprint));
        // Settings
        label(SettingsNote, t("Changes apply at once.")); label(WindowsLabel, t("LINUX"));
        label(StartupText, t("Start with the desktop session")); label(StartupHint, t(Notes));
        label(MinimizedText, t("Start minimized")); label(TrayHint, t(Notes));
        setToggle(StartupToggle, false); setToggle(MinimizedToggle, false);
        enable(StartupToggle, false); enable(MinimizedToggle, false);
        label(LanguageText, t("Language")); label(ThemeText, t("Theme"));
        label(SunshineLabel, t("VIBESHINE / SUNSHINE")); label(HostHint, t("Use localhost when VibeShine / Sunshine runs on this PC. Press Enter to save."));
        if (!gtk_widget_has_focus(node(HostEdit))) label(HostEdit, view.host.empty() ? std::string("localhost") : view.host);
        enable(HostEdit, view.running);
        if (!screen.steps.empty()) { label(HostChip, screen.steps[0].chip); setChip(HostChip, screen.steps[0].kind); }
        label(UpdatesLabel, t("UPDATES AND SUPPORT")); label(UpdateText, t("Check for new versions")); label(UpdateStatus, screen.updateStatus);
        setToggle(UpdateToggle, view.preferences.checkUpdates);
        label(LogsText, t("Logs")); label(LogsHint, t("Open or copy the log folder path for a bug report. Nothing is sent."));
        label(OpenLogs, t("Open folder")); label(CopyLogs, t("Copy path"));
        label(AdvancedToggle, std::string(showAdvanced ? "\xE2\x96\xBE " : "\xE2\x96\xB8 ") + t("ADVANCED"));
        label(PortLabel, t("Signaling port (default 8000)"));
        if (!gtk_widget_has_focus(node(PortEdit))) label(PortEdit, std::to_string(view.preferences.gatewayPort));
        label(PortSave, t("Save port"));
        label(AdvancedHint, t("Recover an interrupted first-time setup. Existing identities and TV access are preserved."));
        label(Recover, t("Recover setup")); enable(Recover, !view.running);
        // Controls move only when what is shown changes, not on every refresh.
        std::string next = std::to_string(page) + "|" + (screen.stream ? "s" : "") + "|" + (screen.pin.empty() ? "" : "p") + "|" + (screen.pairingOpen ? "o" : "") + "|" +
            std::to_string(screen.tvRows.size()) + "|" + renaming + "|" + (showCertificate ? "c" : "") + (showAdvanced ? "a" : "") + "|" + screen.port + "|" +
            std::to_string(tvPage) + "|" + (pc.multipleAddresses ? "m" : "");
        for (const auto& step : screen.steps) next += std::to_string(static_cast<int>(step.action)) + (step.done ? "d" : "");
        for (const auto& row : screen.tvRows) next += row.streaming ? "S" : "-";
        if (next != shape) { shape = next; relayout(); }
    }

    // ---- actions
    void select(int next) { page = next; renaming.clear(); notice.clear(); render(); }
    void say(const std::string& text) { notice = text; render(); }
    std::string preferencesArgument(const std::string& language, bool checkUpdates, const std::string& theme = {}, std::uint16_t port = 0) const
    {
        const std::string activeTheme = theme.empty() ? (view.preferences.theme.empty() ? std::string("prism") : view.preferences.theme) : theme;
        return nlohmann::json{{"language", language}, {"checkUpdates", checkUpdates}, {"theme", activeTheme}, {"gatewayPort", port ? port : view.preferences.gatewayPort}}.dump();
    }
    void run(HostAction action, const std::string& argument = {})
    {
        notice.clear();
        view = operation(action, argument);
        pairingDeadline = view.pairingRemainingMs ? monotonicMs() + static_cast<std::int64_t>(view.pairingRemainingMs) : 0;
        if (action == HostAction::SaveWindowPreferences) { applyLanguage(); applyTheme(); fillChoices(); }
        if (action == HostAction::RenameTv && view.status == "TV renamed.") renaming.clear();
        render();
    }
    bool ask(const char* message, const char* title, GtkMessageType kind)
    {
        auto* dialog = gtk_message_dialog_new(GTK_WINDOW(window), GTK_DIALOG_MODAL, kind, GTK_BUTTONS_YES_NO, "%s", t(message).c_str());
        gtk_window_set_title(GTK_WINDOW(dialog), t(title).c_str());
        gtk_dialog_set_default_response(GTK_DIALOG(dialog), GTK_RESPONSE_NO);
        const bool yes = gtk_dialog_run(GTK_DIALOG(dialog)) == GTK_RESPONSE_YES;
        gtk_widget_destroy(dialog);
        return yes;
    }
    bool copy(const std::string& value)
    {
        gtk_clipboard_set_text(gtk_clipboard_get(GDK_SELECTION_CLIPBOARD), value.c_str(), -1);
        return true;
    }
    void requestExit()
    {
        if (closing) return;
        if (view.running && !ask("Disconnect active streams and exit VibeLight? Games stay open on the PC.", "Exit VibeLight", GTK_MESSAGE_QUESTION)) return;
        closing = true;
        if (view.running) run(HostAction::Stop);
        quit();
    }
    void saveHost()
    {
        const std::string value = gtk_entry_get_text(GTK_ENTRY(node(HostEdit)));
        if (view.running && !value.empty() && value != (view.host.empty() ? "localhost" : view.host)) run(HostAction::SaveHost, value);
    }
    void saveName()
    {
        if (renaming.empty()) return;
        const std::string name = gtk_entry_get_text(GTK_ENTRY(node(RenameEdit)));
        try { (void)TvLabels::validName(name); } catch (const std::exception& error) { say(t(error.what())); return; }
        run(HostAction::RenameTv, nlohmann::json{{"id", renaming}, {"name", name}}.dump());
    }
    void command(int id)
    {
        if (id == Exit) { requestExit(); return; }
        if (id == Overview || id == TvAccess || id == Settings) { select(id); return; }
        if (id == CopyAddress) {
            const auto target = pc.primary + (view.gatewayPort == 8000 ? "" : ":" + std::to_string(view.gatewayPort));
            say(t(copy(target) ? "Address copied." : "Clipboard unavailable. Select and copy the text instead.")); return;
        }
        if (id == OpenLogs) {
            std::error_code ignored;
            std::filesystem::create_directories(view.logFolder, ignored);
            gchar* uri = g_filename_to_uri(view.logFolder.c_str(), nullptr, nullptr);
            const bool opened = uri && g_app_info_launch_default_for_uri(uri, nullptr, nullptr);
            g_free(uri);
            say(t(opened ? "Log folder opened." : "Could not open log folder.")); return;
        }
        if (id == CopyLogs) { say(t(copy(view.logFolder) ? "Log folder path copied." : "Clipboard unavailable. Select and copy the text instead.")); return; }
        if (id == PortSave) {
            try {
                const int parsed = std::stoi(gtk_entry_get_text(GTK_ENTRY(node(PortEdit))));
                if (parsed < 1 || parsed > 65535) { say(t("Port must be between 1 and 65535.")); return; }
                run(HostAction::SaveWindowPreferences, preferencesArgument(view.preferences.language, view.preferences.checkUpdates, view.preferences.theme, static_cast<std::uint16_t>(parsed)));
            } catch (...) { say(t("Port must be between 1 and 65535.")); }
            return;
        }
        if (id == OtherAddresses) {
            auto* dialog = gtk_message_dialog_new(GTK_WINDOW(window), GTK_DIALOG_MODAL, GTK_MESSAGE_INFO, GTK_BUTTONS_OK, "%s\n\n%s",
                t("Enter a local IPv4, ULA IPv6 or LAN hostname on the TV. Use [IPv6]:port for a custom port.").c_str(), pc.addresses.c_str());
            gtk_window_set_title(GTK_WINDOW(dialog), "VibeLight");
            gtk_dialog_run(GTK_DIALOG(dialog)); gtk_widget_destroy(dialog); return;
        }
        if (id == CertificateToggle) { showCertificate = !showCertificate; render(); return; }
        if (id == AdvancedToggle) { showAdvanced = !showAdvanced; render(); return; }
        if (id == TvsPrevious) { tvPage = std::max(0, tvPage - 1); renaming.clear(); render(); return; }
        if (id == TvsNext) { ++tvPage; renaming.clear(); render(); return; }
        if (id == RenameCancel) { renaming.clear(); render(); return; }
        if (id == RenameSave) { saveName(); return; }
        if (id >= RowRename && id < RowRename + 16) {
            const auto index = static_cast<std::size_t>(id - RowRename);
            if (index >= screen.tvRows.size()) return;
            renaming = screen.tvRows[index].id;
            std::string current;
            for (const auto& tv : view.tvs) if (tv.id == renaming) current = tv.name;
            label(RenameEdit, current); render(); gtk_widget_grab_focus(node(RenameEdit)); return;
        }
        if (id >= RowRevoke && id < RowRevoke + 16) {
            const auto index = static_cast<std::size_t>(id - RowRevoke);
            if (index >= screen.tvRows.size()) return;
            if (ask("Remove this TV's access and disconnect its active stream? Other TVs keep their access.", "Revoke TV", GTK_MESSAGE_WARNING)) run(HostAction::Revoke, screen.tvRows[index].id);
            return;
        }
        if (id == UpdateToggle) { run(HostAction::SaveWindowPreferences, preferencesArgument(view.preferences.language, !view.preferences.checkUpdates)); return; }
        if (id == StartStop) {
            if (view.running) { if (ask("Disconnect active streams? Games stay open on the PC.", "Stop gateway", GTK_MESSAGE_QUESTION)) run(HostAction::Stop); }
            else run(HostAction::Start);
            return;
        }
        if (id == Recover) { if (ask("Recover an interrupted first-time setup? Incomplete files are preserved. Existing identities and pairings are never reset.", "Recover setup", GTK_MESSAGE_QUESTION)) run(HostAction::RecoverSetup); return; }
        if (id == PairingButton) { run(screen.pairingOpen ? HostAction::CloseTv : HostAction::OpenTv); return; }
        if (id >= StepButton && id < StepButton + 3) {
            const auto& step = screen.steps[static_cast<std::size_t>(id - StepButton)];
            if (step.action == StepAction::PairSunshine) run(HostAction::PairSunshine);
            else if (step.action == StepAction::CheckSunshine) run(HostAction::TestSunshine);
            else if (step.action == StepAction::PairTv) { page = TvAccess; run(HostAction::OpenTv); }
        }
    }

    // ---- GTK callbacks
    static void onClicked(GtkWidget* widget, gpointer data)
    {
        static_cast<Impl*>(data)->command(GPOINTER_TO_INT(g_object_get_data(G_OBJECT(widget), "id")));
    }
    static gboolean onToggleClicked(GtkWidget* widget, GdkEventButton*, gpointer data)
    {
        if (!gtk_widget_is_sensitive(widget)) return TRUE;
        gtk_widget_grab_focus(widget);
        static_cast<Impl*>(data)->command(GPOINTER_TO_INT(g_object_get_data(G_OBJECT(widget), "id")));
        return TRUE;
    }
    static void onChoice(GtkComboBox* list, gpointer data)
    {
        auto* self = static_cast<Impl*>(data);
        const int index = gtk_combo_box_get_active(list);
        if (index < 0 || index > 3) return;
        const int id = GPOINTER_TO_INT(g_object_get_data(G_OBJECT(list), "id"));
        if (id == LanguageList) self->run(HostAction::SaveWindowPreferences, self->preferencesArgument(Languages[index], self->view.preferences.checkUpdates));
        else {
            self->view.preferences.theme = Themes[index];
            self->applyTheme();
            self->run(HostAction::SaveWindowPreferences, self->preferencesArgument(self->view.preferences.language, self->view.preferences.checkUpdates, Themes[index]));
        }
    }
    static void onEntryActivated(GtkEntry* entry, gpointer data)
    {
        auto* self = static_cast<Impl*>(data);
        const int id = GPOINTER_TO_INT(g_object_get_data(G_OBJECT(entry), "id"));
        if (id == HostEdit) self->saveHost(); else if (id == RenameEdit) self->saveName();
    }
    static gboolean onHostFocusOut(GtkWidget*, GdkEvent*, gpointer data) { static_cast<Impl*>(data)->saveHost(); return FALSE; }
    static void onScrollerAllocated(GtkWidget*, GdkRectangle* area, gpointer data)
    {
        auto* self = static_cast<Impl*>(data);
        if (self->clientWidth == area->width && self->clientHeight == area->height) return;
        self->clientWidth = area->width; self->clientHeight = area->height;
        self->relayout();
    }
    static gboolean onTimer(gpointer data) { static_cast<Impl*>(data)->render(); return G_SOURCE_CONTINUE; }
    static gboolean onDelete(GtkWidget*, GdkEvent*, gpointer data) { static_cast<Impl*>(data)->requestExit(); return TRUE; }

    // ---- construction
    void build()
    {
        auto* screenObject = gdk_screen_get_default();
        css = gtk_css_provider_new();
        gtk_style_context_add_provider_for_screen(screenObject, GTK_STYLE_PROVIDER(css), GTK_STYLE_PROVIDER_PRIORITY_APPLICATION + 1);
        g_object_set(gtk_settings_get_default(), "gtk-application-prefer-dark-theme", TRUE, nullptr);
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
        applyLanguage();
        applyTheme();

        text(Brand, FontRole::Brand, true); text(Version, FontRole::Small, true);
        label(Brand, "VibeLight");
        for (int id : {Overview, TvAccess, Settings, Exit}) button(id, false, true);
        chip(RunningChip, false);
        text(Title, FontRole::Heading); text(Subtitle, FontRole::Small); button(StartStop, true); text(Notice, FontRole::Small);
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
        entry(RenameEdit, FontRole::Body, false, 32); button(RenameSave, true); button(RenameCancel);
        g_signal_connect(node(RenameEdit), "activate", G_CALLBACK(onEntryActivated), this);
        text(CertificateLabel, FontRole::Small); button(CertificateToggle); text(CertificateText, FontRole::Code);
        // Settings
        text(SettingsNote, FontRole::Small); text(WindowsLabel, FontRole::Small);
        toggle(StartupToggle); text(StartupText); text(StartupHint, FontRole::Small);
        toggle(MinimizedToggle); text(MinimizedText); text(TrayHint, FontRole::Small);
        text(LanguageText); combo(LanguageList); text(ThemeText); combo(ThemeList);
        g_signal_connect(node(LanguageList), "changed", G_CALLBACK(onChoice), this);
        g_signal_connect(node(ThemeList), "changed", G_CALLBACK(onChoice), this);
        text(SunshineLabel, FontRole::Small);
        entry(HostEdit, FontRole::Code, false, 253);
        g_signal_connect(node(HostEdit), "activate", G_CALLBACK(onEntryActivated), this);
        g_signal_connect(node(HostEdit), "focus-out-event", G_CALLBACK(onHostFocusOut), this);
        text(HostHint, FontRole::Small); chip(HostChip);
        text(UpdatesLabel, FontRole::Small); toggle(UpdateToggle); text(UpdateText); text(UpdateStatus, FontRole::Small);
        text(LogsText); text(LogsHint, FontRole::Small); button(OpenLogs); button(CopyLogs);
        button(AdvancedToggle); text(AdvancedHint, FontRole::Small);
        text(PortLabel, FontRole::Small); entry(PortEdit, FontRole::Code, false, 5); button(PortSave); button(Recover);
        fillChoices();
        built = true;
        render();
        timer = g_timeout_add(Tick, onTimer, this);
    }
};

LinuxGatewayUi::LinuxGatewayUi(HostOperation operation, HostView initial, std::function<void()> quit) : impl_(std::make_unique<Impl>())
{
    impl_->operation = std::move(operation);
    impl_->quit = std::move(quit);
    impl_->view = std::move(initial);
    impl_->pc = localPcInfo();
    impl_->pairingDeadline = impl_->view.pairingRemainingMs ? Impl::monotonicMs() + static_cast<std::int64_t>(impl_->view.pairingRemainingMs) : 0;
    impl_->build();
}

LinuxGatewayUi::~LinuxGatewayUi()
{
    if (impl_->timer) g_source_remove(impl_->timer);
}

GtkWidget* LinuxGatewayUi::window() const { return impl_->window; }

void LinuxGatewayUi::showPage(int page) { impl_->select(page); }

void LinuxGatewayUi::setView(const HostView& view)
{
    impl_->view = view;
    impl_->pairingDeadline = view.pairingRemainingMs ? Impl::monotonicMs() + static_cast<std::int64_t>(view.pairingRemainingMs) : 0;
    impl_->applyLanguage();
    impl_->applyTheme();
    impl_->fillChoices();
    impl_->shape.clear();
    impl_->render();
}

void LinuxGatewayUi::setSections(bool showCertificate, bool showAdvanced)
{
    impl_->showCertificate = showCertificate;
    impl_->showAdvanced = showAdvanced;
    impl_->shape.clear();
    impl_->render();
}

} // namespace gateway
