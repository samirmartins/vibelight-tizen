#include "gateway/LinuxGatewayDiscovery.h"
#include "discovery.hpp"

#include <arpa/inet.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>

#include <array>
#include <map>

namespace gateway {
namespace {
std::uint64_t nowMs() { return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now().time_since_epoch()).count(); }
}

bool LinuxGatewayDiscovery::start(std::string name, std::chrono::milliseconds lifetime, std::function<bool()> available, std::uint16_t gatewayPort)
{
    stop();
    if (!vibelight::discovery::validName(name)) name = "VibeLight PC";
    if (!gatewayPort || lifetime.count() < 1 || lifetime > std::chrono::minutes(15) || !available) return false;
    socket_ = ::socket(AF_INET, SOCK_DGRAM | SOCK_CLOEXEC, IPPROTO_UDP);
    if (socket_ < 0 || ::pipe2(stopPipe_, O_CLOEXEC) != 0) { stop(); return false; }
    sockaddr_in address{};
    address.sin_family = AF_INET;
    address.sin_port = htons(vibelight::discovery::Port);
    // One responder per port, like Windows' exclusive address use: no address reuse.
    if (::bind(socket_, reinterpret_cast<sockaddr*>(&address), sizeof(address)) != 0) { stop(); return false; }
    try {
        thread_ = std::thread([this, name = std::move(name), lifetime, available = std::move(available), gatewayPort] {
            const auto deadline = nowMs() + static_cast<std::uint64_t>(lifetime.count());
            std::map<std::uint32_t, std::uint64_t> recent;
            std::uint64_t window = 0;
            unsigned sent = 0;
            while (true) {
                const auto before = nowMs();
                if (before >= deadline) break;
                pollfd events[2] = {{stopPipe_[0], POLLIN, 0}, {socket_, POLLIN, 0}};
                const int ready = ::poll(events, 2, static_cast<int>(std::min<std::uint64_t>(deadline - before, 1000000)));
                if (ready < 0) { if (errno == EINTR) continue; break; }
                if (events[0].revents) break;
                if (!(events[1].revents & POLLIN)) continue;
                std::array<char, vibelight::discovery::QueryBytes + 1> bytes{};
                sockaddr_in peer{};
                socklen_t size = sizeof(peer);
                const auto count = ::recvfrom(socket_, bytes.data(), bytes.size(), 0, reinterpret_cast<sockaddr*>(&peer), &size);
                if (count <= 0 || size != sizeof(peer) || peer.sin_family != AF_INET) continue;
                const auto ip = ntohl(peer.sin_addr.s_addr);
                if (!ip || (ip >> 24) >= 224) continue;
                const auto token = vibelight::discovery::readQuery(std::string(bytes.data(), static_cast<std::size_t>(count)));
                if (token.empty()) continue;
                const auto now = nowMs();
                if (now - window >= 1000) { window = now; sent = 0; recent.clear(); }
                if (sent >= 32 || (recent.count(ip) && now - recent[ip] < 250) || !available()) continue;
                const auto response = vibelight::discovery::reply(token, name, gatewayPort);
                (void)::sendto(socket_, response.data(), response.size(), 0, reinterpret_cast<sockaddr*>(&peer), sizeof(peer));
                recent[ip] = now;
                ++sent;
            }
        });
    } catch (...) { stop(); return false; }
    return true;
}

void LinuxGatewayDiscovery::stop()
{
    if (stopPipe_[1] >= 0) { const char byte = 0; const ssize_t written = ::write(stopPipe_[1], &byte, 1); (void)written; }
    if (thread_.joinable()) thread_.join();
    for (int* descriptor : {&socket_, &stopPipe_[0], &stopPipe_[1]})
        if (*descriptor >= 0) { ::close(*descriptor); *descriptor = -1; }
}
}
