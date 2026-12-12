#include "gateway/LinuxTvApproval.h"

#include "gateway/HostText.h"
#include "gateway/HostWindowStyle.h"

#include <gtk/gtk.h>
#include <openssl/pem.h>
#include <openssl/x509.h>

#include <chrono>
#include <cstdio>
#include <future>
#include <memory>
#include <stdexcept>

namespace gateway {
namespace {
std::mutex themeMutex;
std::string approvalTheme = "prism";

std::string t(const char* english) { return hosttext::text(hosttext::activeLanguage(), english); }

struct Request {
    std::string code, fingerprint, theme;
    std::function<bool()> valid;
    std::function<std::uint64_t()> remaining;
    std::function<void()> ready;
    std::atomic<bool>* stop = nullptr;
    std::promise<bool> done;
    GtkWidget *window = nullptr, *fixed = nullptr, *countdown = nullptr, *certificate = nullptr, *toggle = nullptr, *note = nullptr,
              *decline = nullptr, *allow = nullptr, *title = nullptr, *subtitle = nullptr, *codeLabel = nullptr;
    hoststyle::WindowColors colors;
    int width = 664, height = 431;
    bool showCertificate = false, answered = false;
    guint timer = 0;

    void answer(bool approved)
    {
        if (answered) return;
        answered = true;
        done.set_value(approved);
        if (timer) { g_source_remove(timer); timer = 0; }
        if (window) gtk_widget_destroy(window);
    }
    void place(GtkWidget* widget, int x, int y, int w, int h, bool visible = true)
    {
        gtk_fixed_move(GTK_FIXED(fixed), widget, x, y);
        gtk_widget_set_size_request(widget, w, h);
        gtk_widget_set_visible(widget, visible);
    }
    void layout()
    {
        place(title, 24, 20, width - 48, 38); place(subtitle, 24, 62, width - 48, 24);
        place(codeLabel, 48, 116, width - 96, 22);
        place(countdown, 48, 232, width - 300, 22); place(toggle, width - 250, 228, 202, 28);
        place(certificate, 48, 266, width - 96, 48, showCertificate);
        place(note, 24, height - 96, width - 48, 24);
        place(decline, width - 322, height - 58, 120, 36); place(allow, width - 190, height - 58, 166, 36);
        gtk_widget_queue_draw(fixed);
    }
    void updateCountdown()
    {
        const auto ms = remaining ? remaining() : 0;
        const auto seconds = static_cast<unsigned long long>((ms + 999) / 1000);
        char text[16];
        std::snprintf(text, sizeof text, "%02llu:%02llu", seconds / 60, seconds % 60);
        gtk_label_set_text(GTK_LABEL(countdown), hosttext::format(t("Pairing closes in {0}"), {text}).c_str());
    }
};

void rgb(cairo_t* cr, hoststyle::Rgb color) { cairo_set_source_rgb(cr, color.r / 255.0, color.g / 255.0, color.b / 255.0); }

void roundedRectangle(cairo_t* cr, double x, double y, double w, double h, double radius)
{
    cairo_new_path(cr);
    cairo_arc(cr, x + w - radius, y + radius, radius, -M_PI / 2, 0);
    cairo_arc(cr, x + w - radius, y + h - radius, radius, 0, M_PI / 2);
    cairo_arc(cr, x + radius, y + h - radius, radius, M_PI / 2, M_PI);
    cairo_arc(cr, x + radius, y + radius, radius, M_PI, 3 * M_PI / 2);
    cairo_close_path(cr);
}

// The window, the card behind the code and the code itself: one box per character, the dash drawn as text.
gboolean draw(GtkWidget* widget, cairo_t* cr, gpointer data)
{
    auto* request = static_cast<Request*>(data);
    const auto& c = request->colors;
    const int w = gtk_widget_get_allocated_width(widget), h = gtk_widget_get_allocated_height(widget);
    rgb(cr, c.background); cairo_rectangle(cr, 0, 0, w, h); cairo_fill(cr);
    roundedRectangle(cr, 24.5, 104.5, w - 49, (request->showCertificate ? 326 : 270) - 104 - 1, hoststyle::CardRadius);
    rgb(cr, c.panel); cairo_fill_preserve(cr); rgb(cr, c.border); cairo_set_line_width(cr, 1); cairo_stroke(cr);
    std::string characters;
    for (const char ch : request->code) characters += ch >= 'a' && ch <= 'f' ? static_cast<char>(ch - 'a' + 'A') : ch;
    const int count = static_cast<int>(characters.size());
    if (count) {
        const int left = 48, right = w - 48, top = 150, bottom = 218, gap = 10, dash = 26;
        const int boxes = count - (characters.find('-') != std::string::npos ? 1 : 0);
        const int box = std::min(56, (right - left - dash - gap * count) / std::max(1, boxes));
        auto* font = pango_font_description_new();
        pango_font_description_set_family(font, "Consolas,Inconsolata,DejaVu Sans Mono,monospace");
        pango_font_description_set_weight(font, PANGO_WEIGHT_SEMIBOLD);
        pango_font_description_set_absolute_size(font, hoststyle::fontFor(hoststyle::FontRole::Big).px * PANGO_SCALE);
        int x = left;
        for (const char ch : characters) {
            const int cellWidth = ch == '-' ? dash : box;
            if (ch != '-') {
                roundedRectangle(cr, x + 0.5, top + 0.5, cellWidth - 1, bottom - top - 1, 4);
                rgb(cr, c.field); cairo_fill_preserve(cr); rgb(cr, c.accent); cairo_stroke(cr);
            }
            auto* layout = pango_cairo_create_layout(cr);
            pango_layout_set_font_description(layout, font);
            const char text[2] = {ch, 0};
            pango_layout_set_text(layout, text, 1);
            int tw = 0, th = 0;
            pango_layout_get_pixel_size(layout, &tw, &th);
            rgb(cr, ch == '-' ? c.muted : c.text);
            cairo_move_to(cr, x + (cellWidth - tw) / 2.0, top + (bottom - top - th) / 2.0);
            pango_cairo_show_layout(cr, layout);
            g_object_unref(layout);
            x += cellWidth + gap;
        }
        pango_font_description_free(font);
    }
    return FALSE; // the controls are drawn over it
}

GtkWidget* label(Request* request, const std::string& text, const char* font, bool wrap = false)
{
    auto* widget = gtk_label_new(text.c_str());
    gtk_label_set_xalign(GTK_LABEL(widget), 0); gtk_label_set_yalign(GTK_LABEL(widget), 0);
    gtk_label_set_line_wrap(GTK_LABEL(widget), wrap);
    gtk_label_set_ellipsize(GTK_LABEL(widget), PANGO_ELLIPSIZE_END);
    auto* context = gtk_widget_get_style_context(widget);
    gtk_style_context_add_class(context, "vl-label"); gtk_style_context_add_class(context, font);
    gtk_fixed_put(GTK_FIXED(request->fixed), widget, 0, 0);
    return widget;
}

GtkWidget* button(Request* request, const std::string& text, bool primary, GCallback callback)
{
    auto* widget = gtk_button_new_with_label(text.c_str());
    gtk_widget_set_focus_on_click(widget, FALSE);
    auto* context = gtk_widget_get_style_context(widget);
    gtk_style_context_add_class(context, "vl-button"); gtk_style_context_add_class(context, "vl-body");
    if (primary) gtk_style_context_add_class(context, "vl-primary");
    g_signal_connect(widget, "clicked", callback, request);
    gtk_fixed_put(GTK_FIXED(request->fixed), widget, 0, 0);
    return widget;
}

// Runs on the GTK main loop.
gboolean build(gpointer data)
{
    auto* request = static_cast<Request*>(data);
    try {
        if (request->stop->load() || !request->valid()) { request->answer(false); return G_SOURCE_REMOVE; }
        request->colors = hoststyle::colorsFor(request->theme);
        auto* css = gtk_css_provider_new();
        const auto sheet = hoststyle::windowCss(request->theme);
        gtk_css_provider_load_from_data(css, sheet.c_str(), static_cast<gssize>(sheet.size()), nullptr);
        gtk_style_context_add_provider_for_screen(gdk_screen_get_default(), GTK_STYLE_PROVIDER(css), GTK_STYLE_PROVIDER_PRIORITY_APPLICATION + 2);
        g_object_unref(css);
        request->window = gtk_window_new(GTK_WINDOW_TOPLEVEL);
        gtk_style_context_add_class(gtk_widget_get_style_context(request->window), "vl");
        gtk_window_set_title(GTK_WINDOW(request->window), t("VibeLight WebRTC - Authorize TV").c_str());
        gtk_window_set_icon_name(GTK_WINDOW(request->window), "vibelight-gateway");
        gtk_window_set_keep_above(GTK_WINDOW(request->window), TRUE);
        gtk_window_set_resizable(GTK_WINDOW(request->window), FALSE);
        gtk_window_set_default_size(GTK_WINDOW(request->window), request->width, request->height);
        request->fixed = gtk_fixed_new();
        gtk_container_add(GTK_CONTAINER(request->window), request->fixed);
        g_signal_connect(request->fixed, "draw", G_CALLBACK(draw), request);
        g_signal_connect(request->window, "delete-event", G_CALLBACK(+[](GtkWidget*, GdkEvent*, gpointer data) {
            static_cast<Request*>(data)->answer(false); return TRUE; }), request);
        request->title = label(request, t("Authorize this TV?"), "vl-heading");
        request->subtitle = label(request, t("A TV on your network asked to connect to this PC."), "vl-small");
        request->codeLabel = label(request, t("REQUEST CODE: it must match the code on the TV"), "vl-small");
        request->countdown = label(request, "", "vl-small");
        std::string certificate;
        for (std::size_t i = 0; i < request->fingerprint.size(); ++i) {
            if (i && i % 8 == 0) certificate += i == 32 ? "\n" : " ";
            certificate += request->fingerprint[i];
        }
        request->certificate = label(request, certificate, "vl-small", true);
        request->note = label(request, t("Approve only a TV you are pairing right now."), "vl-small");
        request->toggle = button(request, t("Show PC certificate"), false, G_CALLBACK(+[](GtkButton* widget, gpointer data) {
            auto* self = static_cast<Request*>(data);
            self->showCertificate = !self->showCertificate;
            gtk_button_set_label(widget, t(self->showCertificate ? "Hide PC certificate" : "Show PC certificate").c_str());
            self->layout(); }));
        request->decline = button(request, t("Decline"), false, G_CALLBACK(+[](GtkButton*, gpointer data) { static_cast<Request*>(data)->answer(false); }));
        request->allow = button(request, t("Authorize TV"), true, G_CALLBACK(+[](GtkButton*, gpointer data) {
            auto* self = static_cast<Request*>(data);
            self->answer(!self->stop->load() && self->valid()); }));
        request->updateCountdown();
        request->layout();
        request->timer = g_timeout_add(250, +[](gpointer data) -> gboolean {
            auto* self = static_cast<Request*>(data);
            if (self->stop->load() || !self->valid()) { self->timer = 0; self->answer(false); return G_SOURCE_REMOVE; }
            self->updateCountdown();
            return G_SOURCE_CONTINUE; }, request);
        request->ready(); // Announce the request before the local window can accept a click.
        gtk_widget_show_all(request->window);
        gtk_widget_set_visible(request->certificate, request->showCertificate);
        gtk_window_present(GTK_WINDOW(request->window));
        gtk_widget_grab_focus(request->decline);
    } catch (...) {
        request->answer(false);
    }
    return G_SOURCE_REMOVE;
}
}

void setApprovalTheme(const std::string& themeId)
{
    const std::lock_guard lock(themeMutex);
    approvalTheme = themeId;
}

LinuxTvApproval::LinuxTvApproval(const std::filesystem::path& certificate)
{
    if (std::filesystem::file_size(certificate) > 65536) throw std::runtime_error("Invalid enrollment certificate");
    const std::unique_ptr<BIO, decltype(&BIO_free)> input(BIO_new_file(certificate.string().c_str(), "rb"), BIO_free);
    const std::unique_ptr<X509, decltype(&X509_free)> cert(input ? PEM_read_bio_X509(input.get(), nullptr, nullptr, nullptr) : nullptr, X509_free);
    unsigned char digest[EVP_MAX_MD_SIZE]{};
    unsigned size = 0;
    if (!cert || !X509_digest(cert.get(), EVP_sha256(), digest, &size) || size != 32)
        throw std::runtime_error("Unable to identify the enrollment certificate");
    constexpr char hex[] = "0123456789abcdef";
    for (unsigned i = 0; i < size; ++i) { fingerprint_ += hex[digest[i] >> 4]; fingerprint_ += hex[digest[i] & 15]; }
}

LinuxTvApproval::~LinuxTvApproval() { shutdown(); }

void LinuxTvApproval::shutdown()
{
    const std::lock_guard lock(mutex_);
    stop_.store(true);
    if (thread_.joinable()) thread_.join();
}

bool LinuxTvApproval::show(std::string code, std::function<bool()> valid, std::function<std::uint64_t()> remainingMs,
                           std::function<void()> ready, std::function<void(bool)> result)
{
    const std::lock_guard lock(mutex_);
    if (!finished_.load() || stop_.load()) return false;
    if (thread_.joinable()) thread_.join();
    finished_.store(false);
    thread_ = std::thread([this, code = std::move(code), valid = std::move(valid), remainingMs = std::move(remainingMs), ready = std::move(ready),
                           result = std::move(result)] {
        try {
            auto request = std::make_unique<Request>();
            request->code = code; request->fingerprint = fingerprint_; request->valid = valid; request->remaining = remainingMs;
            request->ready = ready; request->stop = &stop_;
            { const std::lock_guard themeLock(themeMutex); request->theme = approvalTheme; }
            auto done = request->done.get_future();
            g_main_context_invoke(nullptr, build, request.get());
            // The window closes itself when the request ends or the gateway stops; wait for its answer without blocking forever
            // if there is no window loop to show it.
            bool approved = false;
            while (done.wait_for(std::chrono::milliseconds(250)) != std::future_status::ready) {
                if (stop_.load()) break;
            }
            if (done.wait_for(std::chrono::seconds(0)) == std::future_status::ready) approved = done.get();
            else {
                // The request still belongs to the main loop: give the window time to see the stop and release it.
                done.wait_for(std::chrono::seconds(2));
                approved = false;
            }
            result(approved && !stop_.load() && valid());
            request.release(); // owned by the main loop callbacks until the window is gone; freed with the process otherwise
        } catch (...) { try { result(false); } catch (...) {} }
        finished_.store(true);
    });
    return true;
}
}
