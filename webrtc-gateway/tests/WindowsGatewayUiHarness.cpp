// Opens the real Windows gateway window (WindowsGatewayUi.cpp) over a small fake gateway, for drawing and driving it under
// Wine (tools/windows/wine-capture.sh and wine-flow.sh). Not a CTest and not part of the product.
// Usage: WindowsGatewayUiHarness.exe <theme> <full|setup|flow>
//   full  a paired gateway with two TVs and a stream; setup  a new gateway; flow  a paired gateway with two TVs, no stream
// The fake gateway answers like the real one for what the window asks: start and stop, pairing, renaming, revoking, the host,
// the startup options and the window preferences. Every date in the state is fixed so the window looks the same every run.
#include "gateway/HostText.h"
#include "gateway/WindowsGatewayUi.h"

#include <nlohmann/json.hpp>

#include <algorithm>
#include <chrono>
#include <cstring>
#include <memory>
#include <mutex>
#include <string>

namespace {
using namespace gateway;
const std::string A(32, 'a'), B(32, 'b');
constexpr const char* Ready = "Gateway ready on port 8000. Pair with Sunshine, then choose Pair a TV.";

HostView initialState(const std::string& theme, const std::string& kind)
{
    HostView view;
    view.running = true; view.version = "5.0.2"; view.host = "localhost"; view.setupComplete = true;
    view.status = Ready;
    view.fingerprint = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    view.logFolder = "C:\\Users\\user\\AppData\\Local\\VibeLight\\logs";
    view.preferences.theme = theme;
    view.startWithWindows = false; view.startMinimized = false; view.startupEditable = true;
    if (kind != "setup") {
        const std::int64_t now = std::chrono::duration_cast<std::chrono::seconds>(std::chrono::system_clock::now().time_since_epoch()).count();
        view.sunshineState = "Paired (last check)"; view.hostMacReported = true;
        view.devices = {A, B};
        if (kind == "full") {
            view.tvs = {{A, "Living room TV", now - 86400 * 3, now}, {B, "Bedroom TV", now - 86400 * 9, now - 86400 * 2}};
            view.stream = StreamInfo{A, "Example Game", "hevc", 3840, 2160, 60, 80000, true, now - 754};
            view.pin = "1234";
        } else {
            view.tvs = {{A, "Living room TV", 1795000000, 0}, {B, "Bedroom TV", 1794000000, 0}};
        }
    }
    return view;
}

struct FakeGateway {
    std::mutex mutex;
    HostView view;
    bool pairingOpen = false;
    std::chrono::steady_clock::time_point opened;

    HostView operate(HostAction action, const std::string& argument)
    {
        const std::lock_guard lock(mutex);
        switch (action) {
        case HostAction::Start: view.running = true; view.status = Ready; break;
        case HostAction::Stop:
            view.running = false; pairingOpen = false; view.stream.reset();
            view.status = "Gateway stopped. Games remain open on the PC."; break;
        case HostAction::OpenTv:
            if (view.running) { pairingOpen = true; opened = std::chrono::steady_clock::now();
                view.status = "TV pairing open for up to 15 minutes. On the TV, choose Add PC and select this PC."; }
            break;
        case HostAction::CloseTv: pairingOpen = false; view.status = "TV pairing closed. Existing authorizations were preserved."; break;
        case HostAction::Revoke:
            view.devices.erase(std::remove(view.devices.begin(), view.devices.end(), argument), view.devices.end());
            view.tvs.erase(std::remove_if(view.tvs.begin(), view.tvs.end(), [&](const TvInfo& tv) { return tv.id == argument; }), view.tvs.end());
            if (view.stream && view.stream->tvId == argument) view.stream.reset();
            view.status = "TV access revoked. Its open connections were closed."; break;
        case HostAction::RenameTv: {
            const auto request = nlohmann::json::parse(argument);
            for (auto& tv : view.tvs) if (tv.id == request.at("id").get<std::string>()) tv.name = request.at("name").get<std::string>();
            view.status = "TV renamed."; break;
        }
        case HostAction::SaveHost: view.host = argument; break;
        case HostAction::SaveStartup: {
            const auto request = nlohmann::json::parse(argument);
            view.startWithWindows = request.at("startWithWindows").get<bool>();
            view.startMinimized = request.at("startMinimized").get<bool>(); break;
        }
        case HostAction::SaveWindowPreferences: {
            const auto request = nlohmann::json::parse(argument);
            view.preferences.language = request.at("language").get<std::string>();
            view.preferences.checkUpdates = request.at("checkUpdates").get<bool>();
            view.preferences.theme = request.at("theme").get<std::string>();
            view.preferences.gatewayPort = static_cast<std::uint16_t>(request.at("gatewayPort").get<int>());
            view.gatewayPort = view.preferences.gatewayPort;
            hosttext::setActiveLanguage(hosttext::resolveLanguage(view.preferences.language, "en-US"));
            break;
        }
        default: break;
        }
        const auto elapsed = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - opened).count();
        view.pairingRemainingMs = pairingOpen && elapsed < 900000 ? static_cast<std::uint64_t>(900000 - elapsed) : 0;
        return view;
    }
};
}

int main(int argc, char** argv)
{
    const std::string theme = argc > 1 ? argv[1] : "prism", kind = argc > 2 ? argv[2] : "full";
    auto fake = std::make_shared<FakeGateway>();
    fake->view = initialState(theme, kind);
    gateway::HostUiOptions options;
    options.initial = fake->view;
    options.profileName = L"harness";
    return gateway::runWindowsGatewayUi([fake](gateway::HostAction action, const std::string& argument) { return fake->operate(action, argument); }, options);
}
