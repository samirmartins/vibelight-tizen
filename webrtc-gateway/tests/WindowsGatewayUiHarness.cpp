// Opens the real Windows gateway window (WindowsGatewayUi.cpp) with a fixed state and answers every action with that state,
// for drawing it under Wine and comparing it with the Linux window. Not a CTest and not part of the product.
// Usage: WindowsGatewayUiHarness.exe <theme> <full|setup>
#include "gateway/WindowsGatewayUi.h"

#include <chrono>
#include <cstring>
#include <string>

namespace {
gateway::HostView state(const std::string& theme, bool full)
{
    using namespace gateway;
    HostView view;
    view.running = true; view.version = "5.0.2"; view.host = "localhost"; view.setupComplete = true;
    view.status = "Gateway ready on port 8000. Pair with Sunshine, then choose Pair a TV.";
    view.fingerprint = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    view.logFolder = "C:\\Users\\user\\AppData\\Local\\VibeLight\\logs";
    view.preferences.theme = theme;
    view.startWithWindows = false; view.startMinimized = false; view.startupEditable = true;
    if (full) {
        const std::int64_t now = std::chrono::duration_cast<std::chrono::seconds>(std::chrono::system_clock::now().time_since_epoch()).count();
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
    const std::string theme = argc > 1 ? argv[1] : "prism";
    const bool full = argc > 2 && std::strcmp(argv[2], "full") == 0;
    const auto current = state(theme, full);
    gateway::HostUiOptions options;
    options.initial = current;
    options.profileName = L"harness";
    return gateway::runWindowsGatewayUi([current](gateway::HostAction, const std::string&) { return current; }, options);
}
