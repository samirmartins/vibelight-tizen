// Link-time interception of libjuice's datagram send (-Wl,--wrap=udp_sendto), so the media socket can be put
// into an audio/video flow without editing the vendored library. The hook only reports the socket and the
// destination to the network priority policy and then calls the real function unchanged.
#include "platform/PlatformPolicy.h"
#include "platform/SocketBufferPolicy.h"

#include <atomic>
#ifdef _WIN32
#include <winsock2.h>
#include <ws2tcpip.h>
#else
#include <arpa/inet.h>
#include <netinet/in.h>
#include <sys/socket.h>
#endif

#include <cstdint>
#include <cstring>

namespace {

// addr_record_t of libjuice (udp.h/addr.h) starts with a struct sockaddr_storage; only that member is read.
std::optional<gateway::platform::FlowDestination> destinationOf(const void* record)
{
    if (!record) return std::nullopt;
    const auto* storage = static_cast<const sockaddr_storage*>(record);
    gateway::platform::FlowDestination destination;
    if (storage->ss_family == AF_INET) {
        const auto* v4 = reinterpret_cast<const sockaddr_in*>(storage);
        destination.port = ntohs(v4->sin_port);
        std::memcpy(destination.address.data(), &v4->sin_addr, 4);
        return destination;
    }
    if (storage->ss_family == AF_INET6) {
        const auto* v6 = reinterpret_cast<const sockaddr_in6*>(storage);
        destination.port = ntohs(v6->sin6_port);
        const auto* bytes = reinterpret_cast<const std::uint8_t*>(&v6->sin6_addr);
        static const std::uint8_t mapped[12] = {0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff};
        if (std::memcmp(bytes, mapped, 12) == 0) { // an IPv4 peer reached through an IPv6 socket
            std::memcpy(destination.address.data(), bytes + 12, 4);
            return destination;
        }
        destination.ipv6 = true;
        std::memcpy(destination.address.data(), bytes, 16);
        return destination;
    }
    return std::nullopt;
}

} // namespace

extern "C" int __real_udp_sendto(std::uintptr_t socket, const char* data, std::size_t size, const void* destination);

extern "C" int __wrap_udp_sendto(std::uintptr_t socket, const char* data, std::size_t size, const void* destination)
{
    // One atomic read per datagram while no media peer is approved.
    static std::atomic<std::uintptr_t> lastBufferedSocket{0};
    if (socket != 0 && lastBufferedSocket.load(std::memory_order_relaxed) != socket) {
        if (lastBufferedSocket.exchange(socket, std::memory_order_relaxed) != socket) {
            ::platform::applyMediaUdpSocketBuffers(static_cast<int>(socket));
        }
    }
    auto& priority = gateway::platform::streamNetworkPriority();
    if (priority.armed()) {
        if (const auto parsed = destinationOf(destination)) priority.onSend(socket, *parsed, destination);
    }
    return __real_udp_sendto(socket, data, size, destination);
}
