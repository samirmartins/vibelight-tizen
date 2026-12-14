#include "gateway/HostWindowController.h"

#include "gateway/TvLabels.h"

#include <nlohmann/json.hpp>

#include <algorithm>

namespace gateway::hostwindow {
namespace {
using namespace hostlayout;
constexpr const char* Languages[] = {"auto", "en", "pt-BR", "es"};
constexpr const char* Themes[] = {"prism", "emerald", "midnight", "classic"};
constexpr const char* LinuxNote = "Not available in this Linux build yet.";
constexpr int Rows = 16;
}

Controller::Controller(Options options, HostView initial) : options_(std::move(options)), view_(std::move(initial))
{
    pc_ = options_.pc ? options_.pc() : PcInfo{};
    pairingDeadline_ = view_.pairingRemainingMs ? options_.clock.monotonicMs() + static_cast<std::int64_t>(view_.pairingRemainingMs) : 0;
    hosttext::setActiveLanguage(hosttext::resolveLanguage(view_.preferences.language,
        options_.systemLanguage ? options_.systemLanguage() : std::string("en")));
    at(RenameSave).primary = true;
    render();
}

hosttext::Language Controller::language() const { return hosttext::activeLanguage(); }
std::string Controller::t(std::string_view english) const { return hosttext::text(language(), english); }
void Controller::set(int id, std::string text) { at(id).text = std::move(text); }

void Controller::markChanged()
{
    if (notifying_ || !options_.changed) return;
    notifying_ = true;
    options_.changed();
    notifying_ = false;
}

hostlayout::Result Controller::layout(int width, int height)
{
    hostlayout::Input input;
    input.page = page_; input.width = width; input.height = height; input.screen = &screen_;
    input.showCertificate = showCertificate_; input.showAdvanced = showAdvanced_; input.multipleAddresses = pc_.multipleAddresses;
    input.tvPage = tvPage_; input.renaming = renaming_;
    auto result = compute(input);
    tvPage_ = result.tvPage;
    return result;
}

void Controller::render()
{
    const auto before = controls_;
    const auto beforeTheme = theme_;
    const auto nowMs = options_.clock.monotonicMs();
    view_.pairingRemainingMs = pairingDeadline_ > nowMs ? static_cast<std::uint64_t>(pairingDeadline_ - nowMs) : 0;
    screen_ = hostview::describe(view_, language(), options_.clock.wallSeconds(), options_.clock.utcOffsetSeconds());
    theme_ = view_.preferences.theme.empty() ? std::string("prism") : view_.preferences.theme;
    const bool working = busy_ && !quiet_;
    const bool onLinux = options_.system == System::Linux; // `linux` is a predefined macro with GNU extensions
    const bool running = view_.running;

    // Sidebar
    set(Brand, "VibeLight");
    set(Version, screen_.version); set(RunningChip, screen_.running);
    at(RunningChip).chip = screen_.runningKind == hostview::Chip::Ok ? hostview::Chip::Ok : hostview::Chip::Idle;
    set(Overview, t("Overview")); set(TvAccess, t("TVs")); set(Settings, t("Settings")); set(Exit, t("Exit"));
    for (int id : {Overview, TvAccess, Settings}) at(id).selected = id == page_;
    // Header and notice
    if (page_ == Overview) { set(Title, screen_.title); set(Subtitle, screen_.subtitle); }
    else if (page_ == TvAccess) { set(Title, t("TVs")); set(Subtitle, t("Only TVs you approve can connect. Each TV remembers this PC.")); }
    else { set(Title, t("Settings")); set(Subtitle, ""); }
    set(StartStop, screen_.startStop); at(StartStop).primary = !running; at(StartStop).enabled = !working;
    set(Notice, working ? t("Working...") : !view_.startupWarning.empty() ? t(view_.startupWarning) : !notice_.empty() ? notice_ : t(view_.status));
    // Overview
    set(SetupLabel, t("SETUP"));
    for (int i = 0; i < static_cast<int>(screen_.steps.size()) && i < 3; ++i) {
        const auto& step = screen_.steps[static_cast<std::size_t>(i)];
        set(StepTitle + i, step.title); set(StepDetail + i, step.detail); set(StepChip + i, step.chip); at(StepChip + i).chip = step.kind;
        set(StepButton + i, step.actionLabel); at(StepButton + i).enabled = !working;
    }
    set(PinText, screen_.pin);
    if (screen_.stream) {
        set(StreamLabel, t("NOW STREAMING")); set(StreamGame, screen_.stream->game); set(StreamTv, screen_.stream->tv);
        at(StreamTv).chip = hostview::Chip::Ok;
        const std::string names[] = {"Video", "Bitrate", "Duration"};
        const std::string values[] = {screen_.stream->video, screen_.stream->bitrate, screen_.stream->duration};
        for (int i = 0; i < 3; ++i) { set(KpiLabel + i, t(names[i])); set(KpiValue + i, values[i]); }
    }
    set(AddressLabel, t("ADDRESS FOR THE TV"));
    set(Address, pc_.hasLanAddress ? pc_.primary : t("No LAN address")); set(PortText, screen_.port);
    set(CopyAddress, t("Copy")); set(OtherAddresses, t("Other addresses")); at(CopyAddress).enabled = pc_.hasLanAddress;
    // TVs
    set(PairingLabel, t(screen_.pairingOpen ? "PAIRING OPEN" : "PAIRING CLOSED"));
    set(PairingText, screen_.pairingOpen ? hosttext::format(t("On the TV: open VibeLight and choose {0}. Approve the request that appears here."), {pc_.name})
        : t("Pairing opens for 15 minutes."));
    set(Countdown, screen_.countdown); set(PairingButton, t(screen_.pairingOpen ? "Close" : "Pair a TV"));
    at(PairingButton).enabled = !working && running;
    set(TvHeader, screen_.tvHeader); set(EmptyTvs, t("No TV authorized yet")); set(TvsPrevious, "<"); set(TvsNext, ">");
    for (int i = 0; i < Rows; ++i) {
        if (i >= static_cast<int>(screen_.tvRows.size())) continue;
        const auto& row = screen_.tvRows[static_cast<std::size_t>(i)];
        set(RowTitle + i, row.title); set(RowDetail + i, row.detail); set(RowChip + i, t("Streaming")); at(RowChip + i).chip = hostview::Chip::Ok;
        set(RowRename + i, t("Rename")); set(RowRevoke + i, t("Revoke"));
        at(RowRename + i).enabled = !working && running; at(RowRevoke + i).enabled = !working && running;
    }
    set(RenameSave, t("Save")); set(RenameCancel, t("Cancel"));
    set(CertificateLabel, t("PC certificate (SHA-256): compare it on the TV while pairing"));
    set(CertificateToggle, t(showCertificate_ ? "Hide" : "Show"));
    std::string certificate;
    for (std::size_t i = 0; i < view_.fingerprint.size(); ++i) {
        if (i && i % 8 == 0) certificate += i == 32 ? "\n" : " ";
        certificate += view_.fingerprint[i];
    }
    set(CertificateText, view_.fingerprint.empty() ? t("Start the gateway to create this PC's private identity.") : certificate);
    // Settings
    set(SettingsNote, t("Changes apply at once."));
    if (onLinux) {
        set(WindowsLabel, t("LINUX"));
        set(StartupText, t("Start with the desktop session")); set(StartupHint, t("The gateway starts when you sign in to the desktop."));
        set(MinimizedText, t("Start minimized")); set(TrayHint, t(LinuxNote));
    } else {
        set(WindowsLabel, t("WINDOWS"));
        set(StartupText, t("Start with Windows")); set(StartupHint, t("The gateway waits in the tray, ready for the TV."));
        set(MinimizedText, t("Start minimized to tray")); set(TrayHint, t("Closing the window keeps the gateway in the tray. Use Exit to close it."));
    }
    // Linux has no tray yet, so only the start-up switch works there.
    at(StartupToggle).toggle = view_.startWithWindows; at(MinimizedToggle).toggle = !onLinux && view_.startMinimized;
    at(StartupToggle).enabled = !working && view_.startupEditable;
    at(MinimizedToggle).enabled = !onLinux && !working && view_.startupEditable;
    set(LanguageText, t("Language")); at(LanguageList).enabled = !working;
    set(ThemeText, t("Theme")); at(ThemeList).enabled = !working;
    {
        static const char* const languageNames[] = {"Automatic", "English", "Português (Brasil)", "Español"};
        static const char* const themeNames[] = {"Prisma", "Esmeralda", "Meia-noite", "Clássico"};
        auto& languages = at(LanguageList); auto& themes = at(ThemeList);
        languages.items.clear(); themes.items.clear(); languages.selectedItem = themes.selectedItem = 0;
        for (int i = 0; i < 4; ++i) {
            languages.items.push_back(t(languageNames[i])); themes.items.push_back(t(themeNames[i]));
            if (view_.preferences.language == Languages[i]) languages.selectedItem = i;
            if (theme_ == Themes[i]) themes.selectedItem = i;
        }
    }
    set(SunshineLabel, t("VIBESHINE / SUNSHINE")); set(HostHint, t("Use localhost when VibeShine / Sunshine runs on this PC. Press Enter to save."));
    set(HostEdit, view_.host.empty() ? std::string("localhost") : view_.host); at(HostEdit).enabled = !working && running;
    if (!screen_.steps.empty()) { set(HostChip, screen_.steps[0].chip); at(HostChip).chip = screen_.steps[0].kind; }
    set(UpdatesLabel, t("UPDATES AND SUPPORT")); set(UpdateText, t("Check for new versions")); set(UpdateStatus, screen_.updateStatus);
    at(UpdateToggle).toggle = view_.preferences.checkUpdates; at(UpdateToggle).enabled = !working;
    set(LogsText, t("Logs")); set(LogsHint, t("Open or copy the log folder path for a bug report. Nothing is sent."));
    set(OpenLogs, t("Open folder")); set(CopyLogs, t("Copy path"));
    set(AdvancedToggle, std::string(showAdvanced_ ? "\xE2\x96\xBE " : "\xE2\x96\xB8 ") + t("ADVANCED"));
    set(PortLabel, t("Signaling port (default 8000)")); set(PortEdit, std::to_string(view_.preferences.gatewayPort));
    set(PortSave, t("Save port")); at(PortSave).enabled = !working;
    set(AdvancedHint, t("Recover an interrupted first-time setup. Existing identities and TV access are preserved."));
    set(Recover, t("Recover setup")); at(Recover).enabled = !working && !running;

    // The controls move only when what is shown changes shape, not on every refresh.
    std::string next = std::to_string(page_) + "|" + (screen_.stream ? "s" : "") + "|" + (screen_.pin.empty() ? "" : "p") + "|" + (screen_.pairingOpen ? "o" : "") + "|" +
        std::to_string(screen_.tvRows.size()) + "|" + renaming_ + "|" + (showCertificate_ ? "c" : "") + (showAdvanced_ ? "a" : "") + "|" + screen_.port + "|" +
        std::to_string(tvPage_) + "|" + (notice_.empty() && !working ? "" : "n") + "|" + (pc_.multipleAddresses ? "m" : "");
    for (const auto& step : screen_.steps) next += std::to_string(static_cast<int>(step.action)) + (step.done ? "d" : "");
    for (const auto& row : screen_.tvRows) next += row.streaming ? "S" : "-";
    const bool reshaped = next != shape_;
    if (reshaped) { shape_ = next; ++layoutVersion_; }
    if (reshaped || controls_ != before || theme_ != beforeTheme) markChanged();
}

void Controller::select(int next)
{
    page_ = next; renaming_.clear(); notice_.clear(); render();
}

void Controller::say(const std::string& text)
{
    notice_ = text; render();
}

bool Controller::ask(const char* message, const char* title, Severity severity)
{
    return options_.platform->confirm(t(message), t(title), severity);
}

std::string Controller::preferencesArgument(const std::string& languageValue, bool checkUpdates, const std::string& theme, std::uint16_t port) const
{
    const std::string activeTheme = theme.empty() ? theme_ : theme;
    return nlohmann::json{{"language", languageValue}, {"checkUpdates", checkUpdates}, {"theme", activeTheme},
        {"gatewayPort", port ? port : view_.preferences.gatewayPort}}.dump();
}

void Controller::run(HostAction action, std::string argument, bool silent)
{
    if (busy_) {
        if (!silent) queued_ = std::make_pair(action, std::move(argument));
        return;
    }
    if ((action == HostAction::Start || action == HostAction::List) && options_.pc) pc_ = options_.pc();
    busy_ = true; quiet_ = silent; active_ = action;
    if (!silent) notice_.clear();
    render();
    options_.run(action, argument, [this, action](HostView result) { finish(action, std::move(result)); });
}

void Controller::finish(HostAction action, HostView result)
{
    view_ = std::move(result);
    pairingDeadline_ = view_.pairingRemainingMs ? options_.clock.monotonicMs() + static_cast<std::int64_t>(view_.pairingRemainingMs) : 0;
    busy_ = false; quiet_ = false;
    if (action == HostAction::Stop || action == HostAction::Start || action == HostAction::StartSaved) { checkedSunshine_ = false; finishedSetup_ = false; }
    if (action == HostAction::RenameTv && view_.status == "TV renamed.") renaming_.clear();
    // A failed pairing keeps its reason on screen: the next poll carries no status of its own.
    if ((action == HostAction::PairSunshine || action == HostAction::PairStatus) && view_.sunshineState == "Pairing needed" && !view_.status.empty())
        notice_ = t(view_.status);
    if (action == HostAction::SaveWindowPreferences)
        hosttext::setActiveLanguage(hosttext::resolveLanguage(view_.preferences.language, options_.systemLanguage ? options_.systemLanguage() : std::string("en")));
    if (closing_) {
        if (view_.running && action == HostAction::Stop) { closing_ = false; render(); }
        else if (view_.running) run(HostAction::Stop);
        else options_.platform->quit();
        return;
    }
    render();
    options_.platform->actionFinished(action, view_);
    if (queued_) {
        auto next = std::move(*queued_);
        queued_.reset();
        run(next.first, std::move(next.second));
        return;
    }
    automatic();
}

// What runs by itself: the first Sunshine check after a start, finishing setup once everything is paired.
void Controller::automatic()
{
    if (busy_ || closing_) return;
    if (screen_.checkSunshine && !checkedSunshine_) { checkedSunshine_ = true; run(HostAction::TestSunshine, {}, true); return; }
    if (screen_.autoFinishSetup && !finishedSetup_) { finishedSetup_ = true; run(HostAction::FinishSetup, {}, true); return; }
}

void Controller::tick()
{
    if (closing_) return;
    render();
    if (busy_ || !view_.running) return;
    const auto now = options_.clock.monotonicMs();
    if (screen_.pollPairing && now - lastPairingPoll_ >= 3000) { lastPairingPoll_ = now; run(HostAction::PairStatus, {}, true); return; }
    // The PC's network adapter is not known yet: ask Sunshine again every 20 seconds, quietly, until it is.
    if (screen_.recheckWake && !screen_.pollPairing && !view_.stream && now - lastWakeCheck_ >= 20000) { lastWakeCheck_ = now; run(HostAction::TestSunshine, {}, true); return; }
    if (options_.platform->windowVisible() && now - lastPoll_ >= 3000) { lastPoll_ = now; run(HostAction::Poll, {}, true); return; }
    automatic();
}

void Controller::requestExit()
{
    if (closing_) return;
    options_.platform->restoreWindow();
    if (view_.running && !ask("Disconnect active streams and exit VibeLight? Games stay open on the PC.", "Exit VibeLight", Severity::Exit)) return;
    closing_ = true;
    if (!busy_) {
        if (view_.running) run(HostAction::Stop); else options_.platform->quit();
    }
}

void Controller::endSession()
{
    closing_ = true;
    if (!busy_) {
        if (view_.running) run(HostAction::Stop); else options_.platform->quit();
    }
}

void Controller::perform(HostAction action, std::string argument)
{
    run(action, std::move(argument));
}

void Controller::submit(int id, const std::string& field)
{
    if (id == HostEdit) {
        if (!busy_ && view_.running && !field.empty() && field != (view_.host.empty() ? "localhost" : view_.host)) run(HostAction::SaveHost, field);
    } else if (id == RenameEdit) {
        command(RenameSave, field);
    }
}

void Controller::choose(int id, int index)
{
    if (index < 0 || index > 3) return;
    if (id == LanguageList) {
        run(HostAction::SaveWindowPreferences, preferencesArgument(Languages[index], view_.preferences.checkUpdates));
    } else if (id == ThemeList) {
        view_.preferences.theme = Themes[index];
        render();
        run(HostAction::SaveWindowPreferences, preferencesArgument(view_.preferences.language, view_.preferences.checkUpdates, Themes[index]));
    }
}

void Controller::command(int id, const std::string& field)
{
    auto* platform = options_.platform;
    if (id == Exit) { requestExit(); return; }
    if (id == hostlayout::Restore) { platform->restoreWindow(); return; }
    if (id == hostlayout::OpenTv) { platform->restoreWindow(); page_ = TvAccess; run(HostAction::OpenTv); return; }
    if (id == Overview || id == TvAccess || id == Settings) { platform->restoreWindow(); select(id); return; }
    if (id == CopyAddress) {
        const auto target = pc_.primary + (view_.gatewayPort == 8000 ? "" : ":" + std::to_string(view_.gatewayPort));
        say(t(platform->copyText(target) ? "Address copied." : "Clipboard unavailable. Select and copy the text instead.")); return;
    }
    if (id == OpenLogs) { say(t(platform->openFolder(view_.logFolder) ? "Log folder opened." : "Could not open log folder.")); return; }
    if (id == CopyLogs) { say(t(platform->copyText(view_.logFolder) ? "Log folder path copied." : "Clipboard unavailable. Select and copy the text instead.")); return; }
    if (id == PortSave) {
        try {
            std::size_t used = 0;
            const int parsed = std::stoi(field, &used);
            if (used != field.size() || parsed < 1 || parsed > 65535) { say(t("Port must be between 1 and 65535.")); return; }
            run(HostAction::SaveWindowPreferences, preferencesArgument(view_.preferences.language, view_.preferences.checkUpdates, view_.preferences.theme, static_cast<std::uint16_t>(parsed)));
        } catch (...) { say(t("Port must be between 1 and 65535.")); }
        return;
    }
    if (id == OtherAddresses) {
        platform->inform(t("Enter a local IPv4, ULA IPv6 or LAN hostname on the TV. Use [IPv6]:port for a custom port.") + "\n\n" + pc_.addresses);
        return;
    }
    if (id == CertificateToggle) { showCertificate_ = !showCertificate_; render(); return; }
    if (id == AdvancedToggle) { showAdvanced_ = !showAdvanced_; render(); return; }
    if (id == TvsPrevious) { tvPage_ = std::max(0, tvPage_ - 1); renaming_.clear(); render(); return; }
    if (id == TvsNext) { ++tvPage_; renaming_.clear(); render(); return; }
    if (id == RenameCancel) { renaming_.clear(); render(); return; }
    if (id == RenameSave) {
        if (renaming_.empty()) return;
        try { (void)TvLabels::validName(field); } catch (const std::exception& error) { say(t(error.what())); return; }
        run(HostAction::RenameTv, nlohmann::json{{"id", renaming_}, {"name", field}}.dump());
        return;
    }
    if (id >= RowRename && id < RowRename + Rows) {
        const auto index = static_cast<std::size_t>(id - RowRename);
        if (index >= screen_.tvRows.size()) return;
        renaming_ = screen_.tvRows[index].id;
        std::string current;
        for (const auto& tv : view_.tvs) if (tv.id == renaming_) current = tv.name;
        set(RenameEdit, current);
        render();
        return;
    }
    if (id >= RowRevoke && id < RowRevoke + Rows) {
        const auto index = static_cast<std::size_t>(id - RowRevoke);
        if (index >= screen_.tvRows.size()) return;
        if (ask("Remove this TV's access and disconnect its active stream? Other TVs keep their access.", "Revoke TV", Severity::Warning)) run(HostAction::Revoke, screen_.tvRows[index].id);
        return;
    }
    if (id == StartupToggle || id == MinimizedToggle) {
        if (id == MinimizedToggle && options_.system == System::Linux) return;
        const bool startup = id == StartupToggle ? !view_.startWithWindows : view_.startWithWindows;
        const bool minimized = id == MinimizedToggle ? !view_.startMinimized : view_.startMinimized;
        run(HostAction::SaveStartup, nlohmann::json{{"startWithWindows", startup}, {"startMinimized", minimized}}.dump());
        return;
    }
    if (id == UpdateToggle) { run(HostAction::SaveWindowPreferences, preferencesArgument(view_.preferences.language, !view_.preferences.checkUpdates)); return; }
    if (id == hostlayout::Stop || id == hostlayout::Start || id == StartStop) {
        if (id == hostlayout::Stop || (id == StartStop && view_.running)) {
            platform->restoreWindow();
            if (!ask("Disconnect active streams? Games stay open on the PC.", "Stop gateway", Severity::Question)) return;
            run(HostAction::Stop);
        } else {
            run(HostAction::Start);
        }
        return;
    }
    if (id == Recover) {
        if (ask("Recover an interrupted first-time setup? Incomplete files are preserved. Existing identities and pairings are never reset.", "Recover setup", Severity::Question)) run(HostAction::RecoverSetup);
        return;
    }
    if (id == PairingButton) { run(screen_.pairingOpen ? HostAction::CloseTv : HostAction::OpenTv); return; }
    if (id >= StepButton && id < StepButton + 3) {
        const auto& step = screen_.steps[static_cast<std::size_t>(id - StepButton)];
        if (step.action == hostview::StepAction::PairSunshine) run(HostAction::PairSunshine);
        else if (step.action == hostview::StepAction::CheckSunshine) run(HostAction::TestSunshine);
        else if (step.action == hostview::StepAction::PairTv) { page_ = TvAccess; run(HostAction::OpenTv); }
    }
}

void Controller::setView(const HostView& view)
{
    view_ = view;
    pairingDeadline_ = view_.pairingRemainingMs ? options_.clock.monotonicMs() + static_cast<std::int64_t>(view_.pairingRemainingMs) : 0;
    hosttext::setActiveLanguage(hosttext::resolveLanguage(view_.preferences.language, options_.systemLanguage ? options_.systemLanguage() : std::string("en")));
    render();
}

void Controller::setSections(bool showCertificate, bool showAdvanced)
{
    showCertificate_ = showCertificate; showAdvanced_ = showAdvanced;
    render();
}

} // namespace gateway::hostwindow
