#include "gateway/HostWindowLayout.h"

#include <iostream>
#include <stdexcept>
#include <string>

// The positions the Windows window gives its controls (WindowsGatewayUi.cpp, Ui::layout), in 96-dpi pixels, worked
// out by hand from that source. The Linux window must put the same control in the same place.
namespace {
using namespace gateway::hostlayout;
using gateway::hostview::Screen;
using gateway::hostview::Step;
using gateway::hostview::StepAction;

void require(bool value, const std::string& message) {
    if (!value) throw std::runtime_error(message);
}
const Placed* find(const Result& result, int id) {
    for (const auto& control : result.controls)
        if (control.id == id) return &control;
    return nullptr;
}
void at(const Result& result, int id, int x, int y, int w, int h, const std::string& what) {
    const auto* control = find(result, id);
    require(control != nullptr, what + ": control " + std::to_string(id) + " is not placed");
    const auto& r = control->rect;
    require(r.x == x && r.y == y && r.w == w && r.h == h,
        what + ": control " + std::to_string(id) + " is at " + std::to_string(r.x) + "," + std::to_string(r.y) + " "
        + std::to_string(r.w) + "x" + std::to_string(r.h) + " instead of " + std::to_string(x) + "," + std::to_string(y)
        + " " + std::to_string(w) + "x" + std::to_string(h));
    require(control->visible, what + ": control " + std::to_string(id) + " is hidden");
}
void hidden(const Result& result, int id, const std::string& what) {
    const auto* control = find(result, id);
    require(control == nullptr || !control->visible, what + ": control " + std::to_string(id) + " must be hidden");
}
void card(const Result& result, std::size_t index, int x, int y, int w, int h, const std::string& what) {
    require(index < result.cards.size(), what + ": card " + std::to_string(index) + " is missing");
    const auto& r = result.cards[index];
    require(r.x == x && r.y == y && r.w == w && r.h == h, what + ": card " + std::to_string(index) + " is at " + std::to_string(r.x)
        + "," + std::to_string(r.y) + " " + std::to_string(r.w) + "x" + std::to_string(r.h));
}
Screen threeSteps() {
    Screen screen;
    Step first, second, third;
    second.action = StepAction::PairTv;
    screen.steps = {first, second, third};
    return screen;
}
Input base(int page, const Screen& screen) {
    Input input;
    input.page = page;
    input.width = 1000;
    input.height = 780;
    input.screen = &screen;
    return input;
}
}

int main() {
    try {
        // Sidebar and header: the same on every page.
        {
            const auto screen = threeSteps();
            const auto result = compute(base(Overview, screen));
            at(result, Brand, 22, 28, 150, 36, "sidebar");
            at(result, Version, 23, 68, 150, 20, "sidebar");
            at(result, Overview, 14, 120, 154, 40, "sidebar");
            at(result, TvAccess, 14, 170, 154, 40, "sidebar");
            at(result, Settings, 14, 220, 154, 40, "sidebar");
            at(result, RunningChip, 13, 676, 154, 26, "sidebar"); // same centre as Exit (90)
            at(result, Exit, 22, 714, 136, 34, "sidebar");
            at(result, Title, 210, 24, 562, 38, "header");
            at(result, Subtitle, 210, 66, 562, 22, "header");
            at(result, Notice, 210, 746, 762, 22, "notice");
        }
        // Overview: three steps, the second with an action, no PIN, no stream, other addresses present.
        {
            auto screen = threeSteps();
            auto input = base(Overview, screen);
            input.multipleAddresses = true;
            const auto result = compute(input);
            at(result, StartStop, 802, 28, 170, 36, "overview");
            card(result, 0, 210, 104, 762, 226, "setup card");
            at(result, SetupLabel, 230, 116, 722, 18, "setup");
            require(result.marks.size() == 3, "three step markers");
            require(result.marks[1].bounds.x == 230 && result.marks[1].bounds.y == 214 && result.marks[1].bounds.w == 28
                && result.marks[1].bounds.h == 28 && result.marks[1].number == 2 && !result.marks[1].done, "second step marker");
            at(result, StepTitle + 1, 272, 210, 402, 22, "step 2");
            at(result, StepDetail + 1, 272, 234, 462, 20, "step 2");
            at(result, StepChip + 1, 642, 216, 140, 24, "step 2 with action");
            at(result, StepButton + 1, 792, 212, 160, 32, "step 2 with action");
            at(result, StepChip, 812, 154, 140, 24, "step 1 without action");
            hidden(result, StepButton, "step 1 without action");
            hidden(result, PinText, "no PIN");
            card(result, 1, 210, 346, 762, 84, "address card");
            at(result, AddressLabel, 230, 358, 562, 18, "address");
            at(result, Address, 230, 380, 432, 32, "address");
            hidden(result, PortText, "default port");
            at(result, CopyAddress, 792, 358, 160, 30, "address");
            at(result, OtherAddresses, 792, 392, 160, 26, "other addresses");
        }
        // Overview with a PIN and a stream: the setup card grows, the stream card appears and the address card moves down.
        {
            auto screen = threeSteps();
            screen.pin = "Enter this PIN in Sunshine: 1234";
            screen.stream = gateway::hostview::StreamCard{"Game", "TV", "1920x1080", "30 Mbps", "00:01:00"};
            screen.port = "Port 8123";
            const auto result = compute(base(Overview, screen));
            card(result, 0, 210, 104, 762, 260, "setup card with PIN");
            at(result, PinText, 272, 328, 682, 28, "PIN");
            card(result, 1, 210, 380, 762, 128, "stream card");
            at(result, StreamLabel, 230, 392, 200, 18, "stream");
            at(result, StreamTv, 712, 390, 240, 24, "stream");
            at(result, StreamGame, 230, 414, 722, 32, "stream");
            at(result, KpiLabel + 2, 710, 454, 230, 18, "stream numbers");
            at(result, KpiValue + 1, 470, 474, 230, 26, "stream numbers");
            card(result, 2, 210, 524, 762, 84, "address card after the stream");
            at(result, PortText, 672, 564, 110, 22, "custom port");
            hidden(result, OtherAddresses, "one address");
        }
        // TVs: two TVs, one streaming; the certificate is hidden, then shown; renaming swaps the row controls.
        {
            Screen screen;
            screen.tvRows = {{"a", "TV A", "detail", true}, {"b", "TV B", "detail", false}};
            auto input = base(TvAccess, screen);
            auto result = compute(input);
            card(result, 0, 210, 104, 762, 96, "pairing card");
            at(result, PairingLabel, 230, 116, 522, 18, "pairing");
            at(result, PairingText, 230, 138, 512, 52, "pairing");
            hidden(result, Countdown, "pairing closed");
            at(result, PairingButton, 792, 156, 160, 32, "pairing");
            card(result, 1, 210, 216, 762, 160, "TV list");
            at(result, TvHeader, 230, 228, 722, 18, "TV list");
            hidden(result, EmptyTvs, "TVs listed");
            at(result, RowTitle, 230, 260, 282, 22, "row 1");
            at(result, RowDetail, 230, 284, 362, 20, "row 1");
            at(result, RowRename, 612, 264, 160, 30, "row 1");
            at(result, RowRevoke, 782, 264, 170, 30, "row 1");
            at(result, RowChip, 482, 266, 120, 24, "streaming TV");
            hidden(result, RowChip + 1, "TV not streaming");
            at(result, RowTitle + 1, 230, 318, 282, 22, "row 2");
            card(result, 2, 210, 392, 762, 52, "certificate card");
            at(result, CertificateLabel, 230, 408, 562, 20, "certificate");
            at(result, CertificateToggle, 852, 404, 100, 28, "certificate");
            hidden(result, CertificateText, "certificate hidden");
            input.showCertificate = true;
            result = compute(input);
            card(result, 2, 210, 392, 762, 110, "certificate card open");
            at(result, CertificateText, 230, 440, 722, 52, "certificate open");
            input.renaming = "a";
            result = compute(input);
            at(result, RenameEdit, 230, 260, 342, 28, "renaming");
            at(result, RenameSave, 612, 260, 160, 30, "renaming");
            at(result, RenameCancel, 782, 260, 170, 30, "renaming");
            hidden(result, RowTitle, "renaming row");
            hidden(result, RowRename, "renaming row");
            at(result, RowRename + 1, 612, 322, 160, 30, "other row");
            // No TV at all.
            Screen empty;
            result = compute(base(TvAccess, empty));
            card(result, 1, 210, 216, 762, 102, "empty list");
            at(result, EmptyTvs, 230, 260, 722, 24, "empty list");
        }
        // TVs: more than six rows page the list and clamp the page.
        {
            Screen screen;
            for (int i = 0; i < 8; ++i) screen.tvRows.push_back({std::to_string(i), "TV", "detail", false});
            auto input = base(TvAccess, screen);
            input.tvPage = 5;
            const auto result = compute(input);
            require(result.tvPage == 1, "the page is clamped to the last one");
            card(result, 1, 210, 216, 762, 44 + 2 * 58 + 40, "second page");
            at(result, RowTitle + 6, 230, 260, 282, 22, "first row of page 2");
            hidden(result, RowTitle, "row of page 1");
            at(result, TvsPrevious, 230, 216 + 200 - 38, 120, 28, "paging");
            at(result, TvsNext, 360, 216 + 200 - 38, 120, 28, "paging");
        }
        // Settings, with the advanced section closed and open.
        {
            Screen screen;
            auto input = base(Settings, screen);
            auto result = compute(input);
            at(result, SettingsNote, 210, 66, 762, 22, "settings");
            card(result, 0, 210, 104, 762, 246, "system card");
            at(result, WindowsLabel, 230, 116, 200, 18, "system card");
            at(result, StartupText, 230, 142, 622, 22, "system card");
            at(result, StartupHint, 230, 164, 622, 20, "system card");
            at(result, StartupToggle, 892, 144, 60, 30, "system card");
            at(result, MinimizedText, 230, 198, 622, 22, "system card");
            at(result, TrayHint, 230, 220, 622, 20, "system card");
            at(result, MinimizedToggle, 892, 200, 60, 30, "system card");
            at(result, LanguageText, 230, 256, 200, 24, "language");
            at(result, LanguageList, 712, 252, 240, 200, "language");
            at(result, ThemeText, 230, 298, 200, 24, "theme");
            at(result, ThemeList, 712, 294, 240, 200, "theme");
            card(result, 1, 210, 364, 762, 108, "Sunshine card");
            at(result, SunshineLabel, 230, 376, 200, 18, "Sunshine");
            at(result, HostEdit, 230, 398, 542, 30, "Sunshine");
            at(result, HostChip, 792, 402, 160, 24, "Sunshine");
            at(result, HostHint, 230, 436, 722, 20, "Sunshine");
            card(result, 2, 210, 486, 762, 146, "updates card");
            at(result, UpdatesLabel, 230, 498, 300, 18, "updates");
            at(result, UpdateText, 230, 522, 622, 22, "updates");
            at(result, UpdateStatus, 230, 544, 622, 20, "updates");
            at(result, UpdateToggle, 892, 524, 60, 30, "updates");
            at(result, LogsText, 230, 576, 200, 22, "logs");
            at(result, LogsHint, 230, 598, 402, 20, "logs");
            at(result, OpenLogs, 642, 580, 150, 30, "logs");
            at(result, CopyLogs, 802, 580, 150, 30, "logs");
            card(result, 3, 210, 646, 762, 46, "advanced card closed");
            at(result, AdvancedToggle, 230, 656, 722, 26, "advanced");
            hidden(result, PortEdit, "advanced closed");
            input.showAdvanced = true;
            result = compute(input);
            card(result, 3, 210, 646, 762, 140, "advanced card open");
            at(result, PortLabel, 230, 694, 220, 22, "advanced");
            at(result, PortEdit, 450, 690, 100, 28, "advanced");
            at(result, PortSave, 562, 690, 120, 28, "advanced");
            at(result, AdvancedHint, 230, 732, 522, 40, "advanced");
            at(result, Recover, 772, 736, 180, 30, "advanced");
        }
        // A narrow window keeps the content 620 wide, like the Windows minimum.
        {
            auto screen = threeSteps();
            auto input = base(Overview, screen);
            input.width = 800;
            const auto result = compute(input);
            card(result, 0, 210, 104, 620, 226, "narrow");
            at(result, StartStop, 660, 28, 170, 36, "narrow");
        }
        std::cout << "HostWindowLayoutTest: sidebar, header, every page and the width limit match the Windows window\n";
    } catch (const std::exception& error) {
        std::cerr << "HostWindowLayoutTest: " << error.what() << "\n";
        return 1;
    }
}
