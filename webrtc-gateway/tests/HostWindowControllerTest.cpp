#include "gateway/HostWindowController.h"

#include <iostream>
#include <memory>
#include <stdexcept>
#include <string>

// The behavior of the gateway window with no window: what each control shows, what each press does and what runs by
// itself, checked against the rules of the Windows window (WindowsGatewayUi.cpp).
namespace {
using namespace gateway;
using namespace gateway::hostlayout;
using hostview::Chip;
using hostwindow::Controller;
using hostwindow::Severity;
using hostwindow::System;

void require(bool value, const std::string& message) {
    if (!value) throw std::runtime_error(message);
}
void sameText(const std::string& actual, const std::string& expected, const std::string& what) {
    require(actual == expected, what + ": \"" + actual + "\" instead of \"" + expected + "\"");
}
const std::string A(32, 'a'), B(32, 'b');
constexpr std::int64_t Now = 1795740000;

struct FakePlatform : hostwindow::Platform {
    std::vector<std::string> log;
    bool answer = true, copied = true, opened = true;
    std::string lastQuestion;
    Severity lastSeverity = Severity::Question;
    bool confirm(const std::string& message, const std::string& title, Severity severity) override {
        lastQuestion = message; lastSeverity = severity; log.push_back("confirm:" + title); return answer;
    }
    void actionFinished(HostAction action, const HostView&) override { log.push_back("finished:" + std::to_string(static_cast<int>(action))); }
    void inform(const std::string& message) override { log.push_back("inform:" + message); }
    bool copyText(const std::string& text) override { log.push_back("copy:" + text); return copied; }
    bool openFolder(const std::string& path) override { log.push_back("open:" + path); return opened; }
    void quit() override { log.push_back("quit"); }
    void restoreWindow() override { log.push_back("restore"); }
    int count(const std::string& entry) const { int n = 0; for (const auto& item : log) n += item == entry; return n; }
};

HostView ready() {
    HostView view;
    view.running = true; view.version = "0.1.0"; view.sunshineState = "Paired (last check)"; view.host = "localhost";
    view.devices = {A, B}; view.tvs = {{A, "Living room TV", Now - 86400 * 2, Now}, {B, "Bedroom TV", Now - 86400 * 9, Now - 86400 * 3}};
    view.hostMacReported = true; view.setupComplete = true;
    view.status = "Gateway ready on port 8000. Pair with Sunshine, then choose Pair a TV.";
    view.logFolder = "/home/user/logs"; view.fingerprint = std::string(64, 'c');
    return view;
}

struct Rig {
    FakePlatform platform;
    std::int64_t ms = 100000;
    bool async = false;
    HostView state;
    std::vector<std::pair<HostAction, std::string>> actions;
    std::vector<std::function<void(HostView)>> pending;
    std::function<void(HostAction, const std::string&, HostView&)> respond;
    hostwindow::PcInfo pc{"Gaming PC", "192.0.2.10\n192.0.2.11", "192.0.2.10", true, true};
    std::unique_ptr<Controller> controller;
    std::uint64_t changes = 0;

    explicit Rig(HostView initial = ready(), System system = System::Windows, bool asyncRunner = false) : async(asyncRunner), state(initial) {
        hostwindow::Options options;
        options.system = system;
        options.platform = &platform;
        options.clock = {[this] { return ms; }, [] { return Now; }, [] { return -3 * 3600; }};
        options.pc = [this] { return pc; };
        options.systemLanguage = [] { return std::string("en-US"); };
        options.changed = [this] { ++changes; };
        options.run = [this](HostAction action, const std::string& argument, std::function<void(HostView)> done) {
            actions.emplace_back(action, argument);
            if (respond) respond(action, argument, state);
            if (async) pending.push_back([done = std::move(done), this](HostView) { done(state); });
            else done(state);
        };
        controller = std::make_unique<Controller>(options, initial);
    }
    const hostwindow::ControlState& at(int id) const { return controller->controls().at(id); }
    void finishPending() { auto next = std::move(pending.front()); pending.erase(pending.begin()); next(state); }
};
}

int main() {
    try {
        // The first frame of a ready gateway.
        {
            Rig rig;
            sameText(rig.at(Version).text, "WebRTC gateway 0.1.0", "sidebar version");
            sameText(rig.at(RunningChip).text, "Gateway running", "sidebar chip");
            require(rig.at(RunningChip).chip == Chip::Ok, "the running chip is green");
            sameText(rig.at(Title).text, "Ready to play", "title");
            sameText(rig.at(StartStop).text, "Stop gateway", "start/stop");
            require(!rig.at(StartStop).primary, "a running gateway's Stop button is not the main button");
            require(rig.at(Overview).selected && !rig.at(TvAccess).selected, "the Overview button is selected");
            sameText(rig.at(Notice).text, "Gateway ready on port 8000. Pair with Sunshine, then choose Pair a TV.", "notice shows the status");
            sameText(rig.at(Address).text, "192.0.2.10", "the address for the TV");
            require(rig.at(CopyAddress).enabled, "copy is available with a LAN address");
            sameText(rig.at(StepChip).text, "Paired", "step chip");
            require(rig.at(StepChip).chip == Chip::Ok, "step chip kind");
            sameText(rig.at(RenameSave).text, "Save", "form button");
            require(rig.at(RenameSave).primary, "Save is the main button of the rename form");
            // A gateway that is stopped offers Start as the main button.
            auto stopped = ready(); stopped.running = false;
            Rig off(stopped);
            sameText(off.at(StartStop).text, "Start gateway", "start text");
            require(off.at(StartStop).primary, "Start is the main button when stopped");
            require(!off.at(PairingButton).enabled, "pairing needs a running gateway");
        }
        // Pages.
        {
            Rig rig;
            const auto before = rig.controller->layoutVersion();
            rig.controller->command(TvAccess);
            sameText(rig.at(Title).text, "TVs", "TVs page title");
            sameText(rig.at(Subtitle).text, "Only TVs you approve can connect. Each TV remembers this PC.", "TVs page subtitle");
            require(rig.at(TvAccess).selected && !rig.at(Overview).selected, "selected page");
            require(rig.controller->layoutVersion() > before, "a page change places the controls again");
            require(rig.platform.count("restore") == 1, "a page change brings the window forward");
            sameText(rig.at(TvHeader).text, "AUTHORIZED TVS (2 OF 16)", "TV header");
            sameText(rig.at(RowTitle).text, "Living room TV", "TV row");
            rig.controller->command(Settings);
            sameText(rig.at(Title).text, "Settings", "settings title");
            sameText(rig.at(Subtitle).text, "", "settings has no subtitle");
        }
        // Exit asks only while the gateway runs, then stops it before quitting.
        {
            Rig rig;
            rig.platform.answer = false;
            rig.controller->command(Exit);
            require(rig.actions.empty() && rig.platform.count("quit") == 0, "declining keeps the window");
            require(rig.platform.lastQuestion.find("Disconnect active streams and exit VibeLight?") == 0, "the exit question");
            rig.platform.answer = true;
            rig.respond = [](HostAction action, const std::string&, HostView& view) { if (action == HostAction::Stop) view.running = false; };
            rig.controller->command(Exit);
            require(rig.actions.size() == 1 && rig.actions[0].first == HostAction::Stop, "accepting stops the gateway");
            require(rig.platform.count("quit") == 1, "then quits");
            auto stopped = ready(); stopped.running = false;
            Rig off(stopped);
            off.controller->command(Exit);
            require(off.platform.count("confirm:Exit VibeLight") == 0 && off.platform.count("quit") == 1, "a stopped gateway just quits");
        }
        // Start and stop.
        {
            auto stopped = ready(); stopped.running = false;
            Rig off(stopped);
            off.respond = [](HostAction action, const std::string&, HostView& view) { if (action == HostAction::Start) view.running = true; };
            off.controller->command(StartStop);
            require(off.actions.size() == 1 && off.actions[0].first == HostAction::Start, "Start runs at once");
            require(off.at(StartStop).text == "Stop gateway", "the button turns into Stop");
            Rig on;
            on.platform.answer = false;
            on.controller->command(StartStop);
            require(on.actions.empty() && on.platform.count("confirm:Stop gateway") == 1, "Stop asks first");
            on.platform.answer = true;
            on.controller->command(StartStop);
            require(on.actions.size() == 1 && on.actions[0].first == HostAction::Stop, "Stop after the answer");
        }
        // Pairing opens for 15 minutes and counts down on the controller's own clock.
        {
            Rig rig;
            rig.respond = [](HostAction action, const std::string&, HostView& view) { if (action == HostAction::OpenTv) view.pairingRemainingMs = 900000; };
            rig.controller->command(TvAccess);
            rig.controller->command(PairingButton);
            require(rig.actions.back().first == HostAction::OpenTv, "Pair a TV opens pairing");
            sameText(rig.at(Countdown).text, "15:00", "countdown starts");
            sameText(rig.at(PairingLabel).text, "PAIRING OPEN", "pairing label");
            sameText(rig.at(PairingButton).text, "Close", "button closes");
            // The gateway reports what is left of the 15 minutes with every poll.
            rig.respond = [](HostAction action, const std::string&, HostView& view) { if (action == HostAction::Poll) view.pairingRemainingMs = 839000; };
            rig.ms += 61000;
            rig.controller->tick();
            sameText(rig.at(Countdown).text, "13:59", "countdown follows the clock");
            sameText(rig.at(PairingText).text, "On the TV: open VibeLight and choose Gaming PC. Approve the request that appears here.", "pairing text names this PC");
        }
        // Renaming a TV.
        {
            Rig rig;
            rig.controller->command(TvAccess);
            rig.controller->command(RowRename);
            require(rig.controller->renaming(), "renaming starts");
            sameText(rig.at(RenameEdit).text, "Living room TV", "the field starts with the current name");
            rig.respond = [](HostAction action, const std::string&, HostView& view) { if (action == HostAction::RenameTv) view.status = "TV renamed."; };
            rig.controller->command(RenameSave, "Den TV");
            require(rig.actions.size() == 1 && rig.actions[0].first == HostAction::RenameTv, "a name is sent");
            sameText(rig.actions[0].second, "{\"id\":\"" + A + "\",\"name\":\"Den TV\"}", "rename request");
            require(!rig.controller->renaming(), "renaming ends once the TV is renamed");
            rig.actions.clear();
            rig.controller->command(RowRename + 1);
            rig.controller->command(RenameSave, std::string(33, 'x'));
            require(rig.actions.empty(), "a name that is too long is not sent");
            sameText(rig.at(Notice).text, "Use at most 32 characters", "the reason is shown");
            rig.controller->command(RenameCancel);
            require(!rig.controller->renaming(), "cancel ends renaming");
        }
        // Revoking a TV asks first and names the TV by its id.
        {
            Rig rig;
            rig.controller->command(TvAccess);
            rig.platform.answer = false;
            rig.controller->command(RowRevoke + 1);
            require(rig.actions.empty(), "declining revokes nothing");
            rig.platform.answer = true;
            rig.controller->command(RowRevoke + 1);
            require(rig.actions.size() == 1 && rig.actions[0].first == HostAction::Revoke && rig.actions[0].second == B, "revoke sends the TV's id");
        }
        // The signaling port, the language and the theme are saved as window preferences.
        {
            Rig rig;
            rig.controller->command(Settings);
            rig.controller->command(PortSave, "8123");
            sameText(rig.actions.back().second, "{\"checkUpdates\":true,\"gatewayPort\":8123,\"language\":\"auto\",\"theme\":\"prism\"}", "port request");
            const auto count = rig.actions.size();
            for (const char* bad : {"0", "65536", "abc", ""}) {
                rig.controller->command(PortSave, bad);
                sameText(rig.at(Notice).text, "Port must be between 1 and 65535.", std::string("port ") + bad);
            }
            require(rig.actions.size() == count, "a bad port is not sent");
            rig.respond = [](HostAction action, const std::string&, HostView& view) {
                if (action == HostAction::SaveWindowPreferences) view.preferences.language = "pt-BR";
            };
            rig.controller->choose(LanguageList, 2);
            sameText(rig.actions.back().second, "{\"checkUpdates\":true,\"gatewayPort\":8000,\"language\":\"pt-BR\",\"theme\":\"prism\"}", "language request");
            sameText(rig.at(Overview).text, "Visão geral", "the window follows the saved language");
            require(rig.at(ThemeList).items[3] == "Clássico", "theme names in Portuguese");
            require(rig.at(LanguageList).selectedItem == 2 && rig.at(LanguageList).items.size() == 4, "the language list shows the choice");
            rig.respond = [](HostAction action, const std::string& argument, HostView& view) {
                if (action == HostAction::SaveWindowPreferences && argument.find("emerald") != std::string::npos) view.preferences.theme = "emerald";
            };
            rig.controller->choose(ThemeList, 1);
            sameText(rig.controller->themeId(), "emerald", "the theme applies before the answer");
            sameText(rig.actions.back().second, "{\"checkUpdates\":true,\"gatewayPort\":8000,\"language\":\"pt-BR\",\"theme\":\"emerald\"}", "theme request");
        }
        // The theme list follows the language; its names are not fixed in one of them.
        {
            auto english = ready(); english.preferences.language = "en";
            Rig rig(english);
            require(rig.at(ThemeList).items == std::vector<std::string>{"Prism", "Emerald", "Midnight", "Classic"}, "theme names in English");
        }
        // Copy, other addresses and logs go through the system.
        {
            Rig rig;
            rig.controller->command(CopyAddress);
            require(rig.platform.log.back() == "copy:192.0.2.10", "copies the address");
            sameText(rig.at(Notice).text, "Address copied.", "copy notice");
            rig.state.gatewayPort = 8123;
            rig.controller->setView(rig.state);
            rig.controller->command(CopyAddress);
            require(rig.platform.log.back() == "copy:192.0.2.10:8123", "a custom port is part of the address");
            rig.platform.copied = false;
            rig.controller->command(CopyAddress);
            sameText(rig.at(Notice).text, "Clipboard unavailable. Select and copy the text instead.", "copy failure notice");
            rig.controller->command(OtherAddresses);
            require(rig.platform.log.back().find("inform:Enter a local IPv4") == 0 && rig.platform.log.back().find("192.0.2.11") != std::string::npos, "other addresses are listed");
            rig.controller->command(OpenLogs);
            require(rig.platform.log.back() == "open:/home/user/logs", "opens the log folder");
            sameText(rig.at(Notice).text, "Log folder opened.", "open notice");
            rig.platform.opened = false;
            rig.controller->command(OpenLogs);
            sameText(rig.at(Notice).text, "Could not open log folder.", "open failure notice");
            rig.platform.copied = true;
            rig.controller->command(CopyLogs);
            require(rig.platform.log.back() == "copy:/home/user/logs", "copies the log folder");
            sameText(rig.at(Notice).text, "Log folder path copied.", "copy path notice");
        }
        // A background action disables the controls, queues the next one and ends with the answer.
        {
            Rig rig(ready(), System::Windows, true);
            rig.controller->command(UpdateToggle);
            require(rig.actions.size() == 1 && rig.pending.size() == 1, "the action started");
            sameText(rig.at(Notice).text, "Working...", "working notice");
            require(!rig.at(PairingButton).enabled && !rig.at(UpdateToggle).enabled && !rig.at(StartStop).enabled, "controls wait");
            rig.controller->command(PairingButton);
            require(rig.actions.size() == 1, "a second action waits");
            rig.finishPending();
            require(rig.actions.size() == 2 && rig.actions[1].first == HostAction::OpenTv, "the waiting action runs next");
            rig.finishPending();
            sameText(rig.at(Notice).text, "Gateway ready on port 8000. Pair with Sunshine, then choose Pair a TV.", "the status is back");
            require(rig.at(PairingButton).enabled, "controls are back");
        }
        // The startup switches: real on Windows; on Linux only the start-up switch (no tray).
        {
            Rig windows;
            sameText(windows.at(WindowsLabel).text, "WINDOWS", "Windows card label");
            sameText(windows.at(StartupText).text, "Start with Windows", "Windows startup text");
            require(windows.at(StartupToggle).toggle == true && windows.at(StartupToggle).enabled && windows.at(MinimizedToggle).toggle == false, "Windows startup switches (start with Windows is on by default)");
            auto saved = ready(); saved.startWithWindows = true; saved.startMinimized = true;
            Rig on(saved);
            require(on.at(StartupToggle).toggle == true && on.at(MinimizedToggle).toggle == true, "switches follow the saved options");
            on.controller->command(StartupToggle);
            sameText(on.actions.back().second, "{\"startMinimized\":true,\"startWithWindows\":false}", "startup request");
            auto saved2 = ready(); saved2.startWithWindows = false; saved2.startMinimized = false;
            Rig desktop(saved2, System::Linux);
            sameText(desktop.at(WindowsLabel).text, "LINUX", "Linux card label");
            sameText(desktop.at(StartupText).text, "Start with the desktop session", "Linux startup text");
            sameText(desktop.at(StartupHint).text, "The gateway starts when you sign in to the desktop.", "Linux startup hint");
            sameText(desktop.at(TrayHint).text, "Not available in this Linux build yet.", "Linux tray hint");
            require(desktop.at(StartupToggle).enabled && desktop.at(StartupToggle).toggle == false, "the Linux start-up switch works");
            require(!desktop.at(MinimizedToggle).enabled, "there is no tray on Linux, so start minimized stays off");
            desktop.controller->command(MinimizedToggle);
            require(desktop.actions.empty(), "the minimized switch does nothing on Linux");
            desktop.controller->command(StartupToggle);
            sameText(desktop.actions.back().second, "{\"startMinimized\":false,\"startWithWindows\":true}", "Linux start-up request");
        }
        // Closing while an action runs waits for it, then quits.
        {
            Rig rig(ready(), System::Windows, true);
            rig.respond = [](HostAction action, const std::string&, HostView& view) { if (action == HostAction::Stop) view.running = false; };
            rig.controller->requestExit();
            require(rig.actions.size() == 1 && rig.platform.count("quit") == 0, "waits for the stop");
            rig.finishPending();
            require(rig.platform.count("quit") == 1, "quits when the gateway has stopped");
        }
        // A pairing that fails says so, and the message stays after the next poll (which has no status of its own).
        {
            auto pairing = ready(); pairing.sunshineState = "Pairing in progress"; pairing.pin = "4721";
            Rig rig(pairing);
            rig.respond = [](HostAction action, const std::string&, HostView& view) {
                if (action == HostAction::PairStatus) { view.sunshineState = "Pairing needed"; view.pin.clear(); view.status = "Sunshine rejected the pairing PIN"; }
                else view.status.clear();
            };
            rig.controller->tick();
            require(rig.actions.size() == 1 && rig.actions[0].first == HostAction::PairStatus, "the pairing is polled");
            sameText(rig.at(Notice).text, "Sunshine rejected the pairing PIN", "the failure is shown");
            rig.ms += 3500;
            rig.controller->tick();
            require(rig.actions.back().first == HostAction::Poll, "then the ordinary poll");
            sameText(rig.at(Notice).text, "Sunshine rejected the pairing PIN", "and it is still shown");
        }
        // What runs by itself: a poll, then the first Sunshine check.
        {
            auto fresh = ready(); fresh.sunshineState = "Not checked"; fresh.devices.clear(); fresh.tvs.clear(); fresh.hostMacReported.reset();
            Rig rig(fresh);
            rig.controller->tick();
            require(rig.actions.size() == 2 && rig.actions[0].first == HostAction::Poll && rig.actions[1].first == HostAction::TestSunshine,
                "the first tick polls, then checks Sunshine once");
            rig.ms += 1000;
            rig.controller->tick();
            require(rig.actions.size() == 2, "nothing again within three seconds");
            rig.ms += 3000;
            rig.controller->tick();
            require(rig.actions.size() == 3 && rig.actions[2].first == HostAction::Poll, "polls every three seconds");
        }
        // The layout version moves only when what is shown changes shape; the layout is the shared one.
        {
            Rig rig;
            rig.controller->tick();
            const auto version = rig.controller->layoutVersion();
            rig.controller->tick();
            require(rig.controller->layoutVersion() == version, "a refresh that changes nothing keeps the controls where they are");
            auto streaming = ready();
            streaming.stream = StreamInfo{A, "Example Game", "hevc", 3840, 2160, 60, 80000, true, Now - 60};
            rig.controller->setView(streaming);
            require(rig.controller->layoutVersion() > version, "a stream card changes the shape");
            sameText(rig.at(StreamGame).text, "Example Game", "stream card");
            sameText(rig.at(KpiValue + 1).text, "80 Mbps", "stream numbers");
            const auto placed = rig.controller->layout(1000, 780);
            require(placed.cards.size() == 3, "setup, stream and address cards");
            rig.controller->setSections(true, false);
            rig.controller->command(TvAccess);
            require(rig.controller->layout(1000, 780).cards[2].h == 110, "the certificate card opens");
        }
        // What the tray menu and the system ask for: start, stop, pair a TV, show the window, end of the session.
        {
            Rig rig;
            rig.controller->command(hostlayout::OpenTv);
            require(rig.platform.count("restore") == 1 && rig.controller->page() == TvAccess, "the tray's Pair a TV shows the TVs page");
            require(rig.actions.size() == 1 && rig.actions[0].first == HostAction::OpenTv, "and opens pairing");
            rig.actions.clear();
            rig.platform.answer = false;
            rig.controller->command(hostlayout::Stop);
            require(rig.actions.empty() && rig.platform.count("confirm:Stop gateway") == 1, "the tray's Stop asks first");
            rig.platform.answer = true;
            rig.controller->command(hostlayout::Stop);
            require(rig.actions.size() == 1 && rig.actions[0].first == HostAction::Stop, "the tray's Stop stops");
            rig.controller->command(hostlayout::Start);
            require(rig.actions.size() == 2 && rig.actions[1].first == HostAction::Start, "the tray's Start starts");
            const auto restores = rig.platform.count("restore");
            rig.controller->command(hostlayout::Restore);
            require(rig.platform.count("restore") == restores + 1, "Restore shows the window");
            Rig exit;
            exit.platform.answer = false;
            exit.controller->requestExit();
            require(exit.platform.lastSeverity == Severity::Exit, "the exit question is marked as the exit question");
            // An action started by the window itself, such as the saved start-up.
            Rig start;
            start.controller->perform(HostAction::StartSaved);
            require(start.actions.size() == 1 && start.actions[0].first == HostAction::StartSaved, "perform runs the action");
            require(start.platform.count("finished:" + std::to_string(static_cast<int>(HostAction::StartSaved))) == 1, "the system is told when it finished");
            // The end of the Windows session stops the gateway and quits without asking, after a running action.
            Rig session(ready(), System::Windows, true);
            session.respond = [](HostAction action, const std::string&, HostView& view) { if (action == HostAction::Stop) view.running = false; };
            session.controller->command(UpdateToggle);
            require(session.controller->busy(), "the window is busy while an action runs");
            session.controller->endSession();
            require(session.platform.count("quit") == 0 && session.platform.count("confirm:Exit VibeLight") == 0, "no question, and nothing yet");
            session.finishPending();
            require(session.actions.size() == 2 && session.actions[1].first == HostAction::Stop, "then it stops the gateway");
            session.finishPending();
            require(session.platform.count("quit") == 1 && !session.controller->busy(), "then quits");
            auto stopped = ready(); stopped.running = false;
            Rig idle(stopped);
            idle.controller->endSession();
            require(idle.platform.count("quit") == 1 && idle.actions.empty(), "a stopped gateway just quits");

            // Cover submit(HostEdit / RenameEdit), Recover confirmation, and StepButton actions.
            Rig submitRig(ready());
            submitRig.controller->submit(HostEdit, "192.0.2.50");
            require(submitRig.actions.size() == 1 && submitRig.actions[0].first == HostAction::SaveHost, "submit(HostEdit) saves host");
            submitRig.controller->command(RowRename);
            submitRig.controller->submit(RenameEdit, "Living Room TV");
            require(submitRig.actions.back().first == HostAction::RenameTv, "submit(RenameEdit) saves TV name");

            Rig recRig(stopped);
            recRig.platform.answer = true;
            recRig.controller->command(Recover);
            require(recRig.actions.size() == 1 && recRig.actions[0].first == HostAction::RecoverSetup, "Recover runs after confirmation");

            auto pairView = ready();
            pairView.sunshineState = "Pairing needed";
            pairView.devices.clear();
            Rig stepRig(pairView);
            stepRig.controller->command(StepButton);
            require(stepRig.actions.back().first == HostAction::PairSunshine, "StepButton[0] triggers PairSunshine");
            stepRig.controller->command(StepButton + 1);
            require(stepRig.actions.back().first == HostAction::OpenTv, "StepButton[1] triggers OpenTv");

            auto checkView = ready();
            checkView.sunshineState = "Check connection";
            Rig checkRig(checkView);
            checkRig.controller->command(StepButton);
            require(checkRig.actions.back().first == HostAction::TestSunshine, "StepButton[0] triggers TestSunshine when unreachable");
        }
        std::cout << "HostWindowControllerTest: shown state, presses, queue, polling, exit and the Windows/Linux differences behave like the Windows window\n";
    } catch (const std::exception& error) {
        std::cerr << "HostWindowControllerTest: " << error.what() << "\n";
        return 1;
    }
}
