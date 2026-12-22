// The pieces the Linux gateway adds under the names the gateway code uses: startup settings with the autostart entry,
// the window loop of the console mode, the process priority and the network marking of the media socket.
#include "gateway/LinuxAddresses.h"
#include "gateway/LinuxMainLoop.h"
#include "gateway/LinuxStartupSettings.h"
#include "gateway/PrivateRuntimeFile.h"
#include "platform/PlatformPolicy.h"

#include <glib.h>
#include <arpa/inet.h>
#include <netinet/in.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <unistd.h>

#include <chrono>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <vector>
#include <iostream>
#include <stdexcept>
#include <string>
#include <thread>

namespace {
using namespace gateway;
namespace fs = std::filesystem;

void require(bool value, const std::string& message) { if (!value) throw std::runtime_error(message); }

struct Folder {
    fs::path path = fs::temp_directory_path() / ("vl-linux-test-" + std::to_string(::getpid()));
    Folder() { fs::remove_all(path); fs::create_directories(path); ::chmod(path.c_str(), 0700); }
    ~Folder() { std::error_code ignored; fs::remove_all(path, ignored); }
};

std::string readFile(const fs::path& path) { std::ifstream in(path); return {std::istreambuf_iterator<char>(in), std::istreambuf_iterator<char>()}; }

void firstRunFolder()
{
    // A new account has no ~/.config: the gateway makes the parents and keeps its own folder private.
    Folder folder;
    const auto root = folder.path / "home" / ".config" / "vibelight-gateway";
    ensurePrivateRuntimeDirectory(root);
    struct stat status{};
    require(::stat(root.c_str(), &status) == 0 && S_ISDIR(status.st_mode) && (status.st_mode & 0077) == 0, "private gateway folder with new parents");
    ensurePrivateRuntimeDirectory(root); // and again when it exists
}

// The approval window is built on GLib's default context, from whichever thread a TV's request arrives on. In the console
// mode nothing served that context, so the window came up blank and dead. runWithMainLoop gives the work a served context.
// An older build left the default folder open to the group, and the gateway refused to start without a word. The repair
// takes that access away from the user's own folder; a link or a file is left for the strict check to refuse.
void looseFolderIsRepaired()
{
    Folder folder;
    const auto root = folder.path / "loose";
    require(::mkdir(root.c_str(), 0700) == 0 && ::chmod(root.c_str(), 0775) == 0, "loose folder created");
    bool refused = false;
    try { ensurePrivateRuntimeDirectory(root); } catch (const std::exception&) { refused = true; }
    require(refused, "a folder open to the group is refused");
    repairPrivateRuntimeDirectory(root);
    struct stat status{};
    require(::stat(root.c_str(), &status) == 0 && (status.st_mode & 07777) == 0700, "the repair leaves it to the owner only");
    ensurePrivateRuntimeDirectory(root);

    const auto target = folder.path / "target";
    require(::mkdir(target.c_str(), 0700) == 0 && ::chmod(target.c_str(), 0775) == 0, "link target created");
    fs::create_directory_symlink(target, folder.path / "link");
    repairPrivateRuntimeDirectory(folder.path / "link");
    require(::stat(target.c_str(), &status) == 0 && (status.st_mode & 07777) == 0775, "a link is not followed");
    repairPrivateRuntimeDirectory(folder.path / "absent");
    require(!fs::exists(folder.path / "absent"), "nothing is created");
}

// The address offered to the TV is one the TV can reach: the network with the default route, never a container bridge first.
void lanAddressComesFirst()
{
    const std::vector<std::string> ordered = orderAddresses({{"docker0", "172.17.0.1", false}, {"br-1a2b", "172.18.0.1", false},
        {"tailscale0", "100.64.0.9", false}, {"wlan0", "192.168.1.30", false}, {"enp6s0", "192.168.1.119", false},
        {"enp6s0", "[fd00::5]", true}}, "enp6s0");
    require(ordered.size() == 6 && ordered[0] == "192.168.1.119" && ordered[1] == "[fd00::5]" && ordered[2] == "192.168.1.30",
        "default route first, then the other real networks: " + (ordered.empty() ? std::string("none") : ordered[0]));
    require(orderAddresses({{"docker0", "172.17.0.1", false}}, "").size() == 1, "nothing is hidden when it is all there is");
    std::istringstream routes("Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\n"
        "docker0\t000011AC\t00000000\t0001\t0\t0\t0\t0000FFFF\n"
        "wlan0\t00000000\t0103A8C0\t0003\t0\t0\t600\t00000000\n"
        "enp6s0\t00000000\t0103A8C0\t0003\t0\t0\t100\t00000000\n");
    require(defaultRouteInterface(routes) == "enp6s0", "the default route with the lowest metric");
}

// Wake-on-LAN learns the MAC through an address of a real network card: a container bridge has a MAC too, but waking it
// does nothing. The gateway asks Sunshine about these addresses, in this order.
void macLookupAsksOnlyRealNetworks()
{
    const std::vector<std::string> asked = lanAddresses({{"docker0", "172.17.0.1", false}, {"br-1a2b", "172.18.0.1", false},
        {"wlan0", "192.168.1.20", false}, {"enp6s0", "192.168.1.10", false}}, "enp6s0");
    require(asked == std::vector<std::string>{"192.168.1.10", "192.168.1.20"},
        "virtual adapters are never asked, the default route is asked first");
    require(lanAddresses({{"docker0", "172.17.0.1", false}}, "").empty(), "no real network, nothing to ask");
}

void mainLoopServesTheDefaultContext()
{
    gboolean served = FALSE;
    const int result = gateway::runWithMainLoop([&served] {
        g_main_context_invoke(nullptr, [](gpointer flag) -> gboolean { *static_cast<gboolean*>(flag) = TRUE; return G_SOURCE_REMOVE; }, &served);
        for (int i = 0; i < 300 && !__atomic_load_n(&served, __ATOMIC_SEQ_CST); ++i) std::this_thread::sleep_for(std::chrono::milliseconds(10));
        return __atomic_load_n(&served, __ATOMIC_SEQ_CST) ? 7 : 1;
    });
    require(result == 7, "a call made to the default context from the work was never served");
    require(gateway::runWithMainLoop([] { return 3; }) == 3, "the result of the work is not returned");
    require(gateway::runWithMainLoop([]() -> int { throw std::runtime_error("boom"); }) == 1, "an exception in the work must end it with an error, not the program");
}

void startupSettings()
{
    Folder folder;
    ::setenv("XDG_CONFIG_HOME", (folder.path / "config").c_str(), 1);
    const auto root = folder.path / "data";
    fs::create_directories(root);
    ::chmod(root.c_str(), 0700);
    LinuxStartupSettings settings(root, "/opt/vibelight/Gateway App.AppImage");
    // Nothing saved: the gateway waits until the user starts it (Windows' first run starts with the system).
    auto saved = settings.load();
    require(!saved.startWithWindows && !saved.startMinimized && !saved.setupComplete && saved.gatewayPort == 8000, "defaults");
    require(!settings.registered(), "no autostart entry yet");
    settings.save({true, true, true, 8123});
    saved = settings.load();
    require(saved.startWithWindows && saved.startMinimized && saved.setupComplete && saved.gatewayPort == 8123, "saved values come back");
    require(settings.registered(), "autostart entry written");
    const std::string name(settings.valueName().begin(), settings.valueName().end());
    const auto entry = readFile(folder.path / "config" / "autostart" / (name + ".desktop"));
    require(entry.find("Exec=\"/opt/vibelight/Gateway App.AppImage\" --manage --startup \"--data-dir=" + root.string() + "\"") != std::string::npos,
        "the entry starts this program in the managed way with its data folder: " + entry);
    require(entry.find("Type=Application") != std::string::npos && entry.find("Terminal=false") != std::string::npos, "desktop entry keys");
    settings.save({false, true, true, 8123});
    require(!settings.registered() && !settings.load().startWithWindows, "turning startup off removes the entry");
    // Damaged saved options are reported, not replaced.
    { std::ofstream out(root / "startup.private", std::ios::trunc); out << "{broken"; }
    bool refused = false;
    try { (void)settings.load(); } catch (const std::exception&) { refused = true; }
    require(refused, "damaged options are refused");
    refused = false;
    try { settings.save({true, false, false, 8000}); } catch (const std::exception&) { refused = true; }
    require(refused && !settings.registered(), "and never overwritten");
    // Another folder is another profile.
    require(LinuxStartupSettings::profileName(root) != LinuxStartupSettings::profileName(folder.path / "other"), "profile names differ per folder");
    require(LinuxStartupSettings::profileName(root) == settings.valueName(), "profile name is stable");
    ::unsetenv("XDG_CONFIG_HOME");
}

void policies()
{
    auto api = platform::makeProcessPolicyApi();
    const auto before = api->priority();
    require(before.has_value(), "the priority can be read");
    require(api->setPriority(*before), "the same priority can always be set");
    require(api->setThrottlingOptOut(true) && api->setThrottlingOptOut(false), "no power throttling to manage");
    require(api->setHighResolutionTimer(true) && api->setHighResolutionTimer(false), "timer slack can be set and given back");
    require(api->setThrottlingOptOut(true) && api->setThrottlingOptOut(false), "throttling opt-out succeeds on Linux");
    const auto selfExe = currentExecutable();
    require(selfExe.is_absolute(), "currentExecutable resolves /proc/self/exe");
    ::setenv("APPIMAGE", "/tmp/VibeLight-Gateway.AppImage", 1);
    require(currentExecutable() == std::filesystem::path("/tmp/VibeLight-Gateway.AppImage"), "APPIMAGE overrides executable path");
    ::unsetenv("APPIMAGE");
    const auto initialPrio = api->priority();
    require(initialPrio.has_value(), "current process priority readable");
    // Exercise lowering nice values (always permitted without CAP_SYS_NICE) and logger wiring.
    (void)api->setPriority(platform::ProcessPriority::Normal);
    (void)api->setPriority(platform::ProcessPriority::AboveNormal);
    (void)api->setPriority(platform::ProcessPriority::High);
    (void)api->setPriority(platform::ProcessPriority::Realtime);
    std::vector<std::string> qosLogs;
    platform::setStreamNetworkPriorityLogger([&](const std::string& msg) { qosLogs.push_back(msg); });
    // The media socket is marked as audio and video when the peer is approved.
    const int fd = ::socket(AF_INET, SOCK_DGRAM, 0);
    auto& priority = platform::streamNetworkPriority();
    const auto destination = platform::parseFlowDestination("192.0.2.9", 5004);
    require(destination.has_value(), "a destination parses");
    priority.setDestination(destination);
    require(priority.armed(), "approved peer arms the marking");
    priority.onSend(static_cast<std::uintptr_t>(fd), *destination);
    int tos = 0;
    socklen_t size = sizeof tos;
    ::getsockopt(fd, IPPROTO_IP, IP_TOS, &tos, &size);
    require(tos == 0xa0, "the socket carries the audio/video class: " + std::to_string(tos));
    priority.setDestination(std::nullopt);
    require(!priority.armed(), "the marking is disarmed with the peer");
    ::close(fd);
}
}

int main()
{
    try {
        mainLoopServesTheDefaultContext();
        firstRunFolder();
        looseFolderIsRepaired();
        lanAddressComesFirst();
        macLookupAsksOnlyRealNetworks();
        startupSettings();
        policies();
        std::cout << "LinuxPlatformTest: startup settings and autostart entry, the window loop, process priority and media socket marking OK\n";
    } catch (const std::exception& error) {
        std::cerr << "LinuxPlatformTest: " << error.what() << "\n";
        return 1;
    }
}
