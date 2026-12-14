#include "gateway/HostViewModel.h"

#include <iostream>
#include <stdexcept>
#include <string>

namespace {
void require(bool value, const std::string& message) {
    if (!value) throw std::runtime_error(message);
}
void equal(const std::string& actual, const std::string& expected, const std::string& what) {
    require(actual == expected, what + ": \"" + actual + "\" instead of \"" + expected + "\"");
}
using namespace gateway;
using hosttext::Language;
using hostview::Chip;
const std::string A(32, 'a'), B(32, 'b');
// 26/11/2026 21:40 in UTC-3 (the TV owner's clock).
constexpr std::int64_t Now = 1795740000, Offset = -3 * 3600;
HostView ready() {
    HostView view;
    view.running = true; view.version = "0.1.0"; view.sunshineState = "Paired (last check)"; view.host = "localhost";
    view.devices = {A}; view.tvs = {{A, "Living room TV", Now - 86400 * 2, Now}}; view.hostMacReported = true;
    view.setupComplete = true;
    return view;
}
}

int main() {
    try {
        // Stopped: one action, the sidebar says so.
        HostView stopped; stopped.version = "0.1.0";
        auto screen = hostview::describe(stopped, Language::En, Now, Offset);
        equal(screen.title, "Start your gateway", "stopped title");
        equal(screen.startStop, "Start gateway", "stopped button");
        equal(screen.running, "Gateway stopped", "stopped chip");
        require(screen.runningKind == Chip::Idle && screen.version == "WebRTC gateway 0.1.0", "sidebar");
        require(!screen.stream && !screen.autoFinishSetup && !screen.checkSunshine, "nothing automatic while stopped");

        // Running, nothing paired yet: three steps, each with the one action it needs.
        HostView setup; setup.running = true; setup.version = "0.1.0"; setup.sunshineState = "Pairing needed"; setup.host = "localhost";
        screen = hostview::describe(setup, Language::En, Now, Offset);
        equal(screen.title, "Set up VibeLight", "setup title");
        require(screen.steps.size() == 3, "three steps");
        equal(screen.steps[0].title, "Sunshine", "step 1");
        equal(screen.steps[0].chip, "Pairing needed", "step 1 chip");
        require(screen.steps[0].kind == Chip::Warning && screen.steps[0].action == hostview::StepAction::PairSunshine && !screen.steps[0].done, "step 1 action");
        equal(screen.steps[1].detail, "No TV authorized yet", "step 2 detail");
        require(screen.steps[1].action == hostview::StepAction::PairTv && !screen.steps[1].done, "step 2 action");
        equal(screen.steps[1].actionLabel, "Pair a TV", "step 2 button");
        equal(screen.steps[2].detail, "Pair Sunshine first.", "step 3 before Sunshine");
        require(screen.steps[2].kind == Chip::Idle && screen.steps[2].action == hostview::StepAction::None, "step 3 waits");

        // A gateway that just started checks Sunshine by itself, and polls while the PIN is being entered.
        setup.sunshineState = "Not checked";
        require(hostview::describe(setup, Language::En, Now, Offset).checkSunshine, "the first check is automatic");
        setup.sunshineState = "Pairing in progress"; setup.pin = "4721";
        screen = hostview::describe(setup, Language::En, Now, Offset);
        require(screen.pollPairing && screen.steps[0].action == hostview::StepAction::None, "polling, no second Pair button");
        equal(screen.pin, "Enter this PIN in Sunshine: 4721", "PIN");
        // Every way a pairing can end without success gives the Pair button back, instead of "Pairing..." for ever.
        for (const char* code : {"incorrect-pin", "pairing-busy", "pairing-failed", "pairing-unverified", "pairing-state-unknown"})
            equal(hostview::sunshineStateAfter(HostAction::PairStatus, code, false, "Pairing in progress"), "Pairing needed", code);
        equal(hostview::sunshineStateAfter(HostAction::PairStatus, "pairing-in-progress", false, "Pairing in progress"), "Pairing in progress", "still waiting");
        equal(hostview::sunshineStateAfter(HostAction::PairSunshine, "pairing-started", true, "Pairing needed"), "Pairing in progress", "started");
        equal(hostview::sunshineStateAfter(HostAction::PairStatus, "paired", true, "Pairing in progress"), "Paired (last check)", "paired");
        equal(hostview::sunshineStateAfter(HostAction::PairSunshine, "unreachable", false, "Pairing needed"), "Check connection", "unreachable");
        equal(hostview::sunshineStateAfter(HostAction::TestSunshine, "stream-active", false, "Paired (last check)"), "Paired (last check)", "a check that says nothing");
        equal(hostview::sunshineStateAfter(HostAction::SaveHost, "host-saved", true, "Paired (last check)"), "Not checked", "another host");
        setup.sunshineState = "Check connection"; setup.pin.clear();
        screen = hostview::describe(setup, Language::En, Now, Offset);
        require(screen.steps[0].kind == Chip::Error && screen.steps[0].action == hostview::StepAction::CheckSunshine, "unreachable offers a check");
        equal(screen.steps[0].actionLabel, "Check again", "check label");
        equal(screen.steps[0].chip, "Unreachable", "unreachable chip");

        // Ready: every step done, the TV step offers another TV.
        auto view = ready();
        screen = hostview::describe(view, Language::En, Now, Offset);
        equal(screen.title, "Ready to play", "ready title");
        require(screen.steps[0].done && screen.steps[1].done && screen.steps[2].done, "all done");
        equal(screen.steps[1].detail, "1 TV authorized", "one TV");
        equal(screen.steps[1].actionLabel, "Add another TV", "another TV");
        equal(screen.steps[2].chip, "Ready", "Wake ready");
        require(screen.steps[2].kind == Chip::Ok, "Wake ok");
        view.hostMacReported = false;
        screen = hostview::describe(view, Language::En, Now, Offset);
        require(screen.steps[2].kind == Chip::Warning && !screen.steps[2].done, "no MAC is a warning");

        // Wake readiness: not yet known is not a warning; the window asks again until the PC reports its adapter.
        view = ready(); view.hostMacReported = std::nullopt;
        screen = hostview::describe(view, Language::En, Now, Offset);
        require(screen.steps[2].kind == Chip::Idle && !screen.steps[2].done, "unknown Wake state is neutral");
        equal(screen.steps[2].chip, "Not checked", "unknown Wake chip");
        equal(screen.steps[2].detail, "Checking the PC's network adapter...", "unknown Wake detail");
        require(screen.recheckWake, "an unknown adapter is asked again");
        view.hostMacReported = false;
        require(hostview::describe(view, Language::En, Now, Offset).recheckWake, "a missing adapter is asked again");
        view.hostMacReported = true;
        require(!hostview::describe(view, Language::En, Now, Offset).recheckWake, "a known adapter is not asked again");
        view.hostMacReported = false; view.sunshineState = "Pairing needed";
        require(!hostview::describe(view, Language::En, Now, Offset).recheckWake, "nothing to ask before Sunshine is paired");
        view.sunshineState = "Paired (last check)"; view.running = false;
        require(!hostview::describe(view, Language::En, Now, Offset).recheckWake, "nothing to ask while stopped");

        // Setup finishes by itself once Sunshine is paired and one TV is authorized.
        view = ready(); view.setupComplete = false;
        require(hostview::describe(view, Language::En, Now, Offset).autoFinishSetup, "automatic finish");
        view.startupEditable = false;
        require(!hostview::describe(view, Language::En, Now, Offset).autoFinishSetup, "not when the options cannot be saved");

        // Streaming: the card says what, where and how.
        view = ready();
        view.stream = StreamInfo{A, "Alpha", "h264", 1920, 1080, 60, 30000, false, Now - 2530};
        screen = hostview::describe(view, Language::En, Now, Offset);
        equal(screen.title, "Streaming now", "streaming title");
        require(screen.stream.has_value(), "stream card");
        equal(screen.stream->game, "Alpha", "game");
        equal(screen.stream->tv, "Living room TV", "TV name");
        equal(screen.stream->video, "1920x1080 · 60 FPS · H.264", "video");
        equal(screen.stream->bitrate, "30 Mbps", "bitrate");
        equal(screen.stream->duration, "00:42:10", "duration");
        view.stream->codec = "hevc"; view.stream->hdr = true; view.stream->bitrateKbps = 45500;
        screen = hostview::describe(view, Language::En, Now, Offset);
        equal(screen.stream->video, "1920x1080 · 60 FPS · HEVC · HDR", "HEVC HDR");
        equal(screen.stream->bitrate, "45.5 Mbps", "fractional bitrate");

        // Address: the default port is not shown.
        view = ready();
        equal(hostview::describe(view, Language::En, Now, Offset).port, "", "default port hidden");
        view.gatewayPort = 8123;
        equal(hostview::describe(view, Language::En, Now, Offset).port, "Port 8123", "custom port shown");

        // TV page: countdown, rows with names and times, the PC name in the instruction.
        view = ready(); view.pairingRemainingMs = 872000;
        view.tvs = {{A, "Living room TV", Now - 86400 * 2, Now - 20},
                    {B, "", 0, Now - 3 * 86400}};
        view.devices = {A, B};
        screen = hostview::describe(view, Language::En, Now, Offset);
        require(screen.pairingOpen, "pairing open");
        equal(screen.countdown, "14:32", "countdown");
        equal(screen.tvHeader, "AUTHORIZED TVS (2 OF 16)", "TV header");
        require(screen.tvRows.size() == 2, "two rows");
        equal(screen.tvRows[0].title, "Living room TV", "row name");
        equal(screen.tvRows[0].detail, "Paired 24/11 · last seen now", "row detail");
        equal(screen.tvRows[1].title, "Unnamed TV bbbbbbbb", "unnamed row");
        equal(screen.tvRows[1].detail, "paired before names · last seen 3 days ago", "old TV row");
        view.tvs[0].lastSeen = Now - 3600 * 2;
        equal(hostview::describe(view, Language::En, Now, Offset).tvRows[0].detail, "Paired 24/11 · last seen today 19:40", "today");
        view.tvs[0].lastSeen = Now - 86400;
        equal(hostview::describe(view, Language::En, Now, Offset).tvRows[0].detail, "Paired 24/11 · last seen yesterday", "yesterday");
        view.tvs[0].lastSeen = 0;
        equal(hostview::describe(view, Language::En, Now, Offset).tvRows[0].detail, "Paired 24/11 · last seen never", "never");
        // A device the gateway authorizes but the labels do not know still gets a row.
        view.tvs = {}; view.devices = {A};
        screen = hostview::describe(view, Language::En, Now, Offset);
        require(screen.tvRows.size() == 1 && screen.tvRows[0].id == A, "unlabelled device");
        view.stream = StreamInfo{A, "Alpha", "h264", 1920, 1080, 60, 30000, false, Now};
        require(hostview::describe(view, Language::En, Now, Offset).tvRows[0].streaming, "streaming row");
        view.pairingRemainingMs = 0;
        require(!hostview::describe(view, Language::En, Now, Offset).pairingOpen, "pairing closed");

        // Settings: the update check says what it does.
        view = ready();
        require(view.preferences.checkUpdates, "the update check is on by default");
        equal(hostview::describe(view, Language::En, Now, Offset).updateStatus, "Checks GitHub once a day. Only public release data is read.", "update on, never checked");
        view.preferences.checkUpdates = false;
        equal(hostview::describe(view, Language::En, Now, Offset).updateStatus, "Off. Nothing is requested from the internet.", "update off");
        view.preferences.checkUpdates = true;
        equal(hostview::describe(view, Language::En, Now, Offset).updateStatus, "Checks GitHub once a day. Only public release data is read.", "update on, not checked");
        view.preferences.lastUpdateCheck = Now - 60;
        equal(hostview::describe(view, Language::En, Now, Offset).updateStatus, "0.1.0 is the latest version.", "latest");
        view.preferences.latestVersion = "0.2.0";
        equal(hostview::describe(view, Language::En, Now, Offset).updateStatus, "Version 0.2.0 is available on the VibeLight WebRTC releases page.", "newer");
        require(hostview::updateDue(view.preferences, Now) == false && hostview::updateDue(view.preferences, Now + 86400) == true, "once a day");
        view.preferences.checkUpdates = false;
        require(!hostview::updateDue(view.preferences, Now + 86400 * 5), "never when off");

        // The same screen in Portuguese and Spanish.
        view = ready();
        equal(hostview::describe(view, Language::PtBr, Now, Offset).title, "Pronto para jogar", "Portuguese title");
        equal(hostview::describe(view, Language::Es, Now, Offset).steps[1].detail, "1 TV autorizada", "Spanish detail");
        view.pairingRemainingMs = 60000;
        equal(hostview::describe(view, Language::PtBr, Now, Offset).tvRows[0].detail, "Pareada em 24/11 · vista agora", "Portuguese row");
    } catch (const std::exception& error) {
        std::cerr << "HostViewModelTest failed: " << error.what() << '\n';
        return 1;
    }
    std::cout << "HostViewModelTest passed\n";
    return 0;
}
