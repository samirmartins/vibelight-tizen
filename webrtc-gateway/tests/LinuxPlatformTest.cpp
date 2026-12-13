// The pieces the Linux gateway adds under the names the gateway code uses: startup settings with the autostart entry, the
// discovery responder of an open pairing, the process priority and the network marking of the media socket.
#include "gateway/LinuxGatewayDiscovery.h"
#include "gateway/LinuxMainLoop.h"
#include "gateway/LinuxStartupSettings.h"
#include "gateway/PrivateRuntimeFile.h"
#include "platform/PlatformPolicy.h"
#include "discovery.hpp"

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

std::string ask(const std::string& datagram, bool expectAnswer)
{
    const int fd = ::socket(AF_INET, SOCK_DGRAM, 0);
    sockaddr_in to{};
    to.sin_family = AF_INET;
    to.sin_port = htons(vibelight::discovery::Port);
    ::inet_pton(AF_INET, "127.0.0.1", &to.sin_addr);
    timeval timeout{expectAnswer ? 2 : 0, expectAnswer ? 0 : 400000};
    ::setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, sizeof timeout);
    ::sendto(fd, datagram.data(), datagram.size(), 0, reinterpret_cast<sockaddr*>(&to), sizeof to);
    char buffer[512]{};
    const auto count = ::recv(fd, buffer, sizeof buffer, 0);
    ::close(fd);
    return count > 0 ? std::string(buffer, static_cast<std::size_t>(count)) : std::string();
}

void discovery()
{
    const std::string token(32, 'a');
    LinuxGatewayDiscovery responder;
    require(!responder.start("PC", std::chrono::milliseconds(0), [] { return true; }), "a lifetime is required");
    require(!responder.start("PC", std::chrono::minutes(16), [] { return true; }), "a pairing lasts at most 15 minutes");
    bool open = true;
    require(responder.start("Gaming PC", std::chrono::seconds(20), [&open] { return open; }, 8123), "the responder starts");
    const auto answer = ask(vibelight::discovery::query(token), true);
    require(vibelight::discovery::readReply(answer, token, 8123) == "Gaming PC", "a query is answered with the name and the port: " + answer);
    require(ask("not a query", false).empty(), "anything else is ignored");
    open = false;
    std::this_thread::sleep_for(std::chrono::milliseconds(300)); // past the per-address interval
    require(ask(vibelight::discovery::query(std::string(32, 'b')), false).empty(), "a closed pairing does not answer");
    const auto before = std::chrono::steady_clock::now();
    responder.stop();
    require(std::chrono::steady_clock::now() - before < std::chrono::seconds(1), "stopping is immediate");
    require(ask(vibelight::discovery::query(token), false).empty(), "and nothing answers afterwards");
    // A second responder can take the port again.
    LinuxGatewayDiscovery second;
    require(second.start("Again", std::chrono::seconds(5), [] { return true; }), "the port is free again");
}

void policies()
{
    auto api = platform::makeProcessPolicyApi();
    const auto before = api->priority();
    require(before.has_value(), "the priority can be read");
    require(api->setPriority(*before), "the same priority can always be set");
    require(api->setThrottlingOptOut(true) && api->setThrottlingOptOut(false), "no power throttling to manage");
    require(api->setHighResolutionTimer(true) && api->setHighResolutionTimer(false), "timer slack can be set and given back");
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
        startupSettings();
        discovery();
        policies();
        std::cout << "LinuxPlatformTest: startup settings and autostart entry, discovery responder, process priority and media socket marking OK\n";
    } catch (const std::exception& error) {
        std::cerr << "LinuxPlatformTest: " << error.what() << "\n";
        return 1;
    }
}
