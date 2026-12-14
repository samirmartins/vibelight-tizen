// The order of this PC's addresses as offered to the TV.
#pragma once

#include <algorithm>
#include <istream>
#include <sstream>
#include <string>
#include <tuple>
#include <vector>

namespace gateway {

struct InterfaceAddress { std::string interfaceName, address; bool ipv6 = false; };

// Container, virtual machine and tunnel interfaces: a TV on the home network does not reach them.
inline bool virtualInterface(const std::string& name)
{
    for (const char* prefix : {"docker", "br-", "veth", "virbr", "vmnet", "vboxnet", "podman", "cni", "flannel", "lxc", "lxd", "tun", "tap", "wg", "tailscale", "zt"})
        if (name.rfind(prefix, 0) == 0) return true;
    return false;
}

// The interface of the IPv4 default route with the lowest metric, from /proc/net/route; empty without one.
inline std::string defaultRouteInterface(std::istream& routes)
{
    std::string line, best;
    long bestMetric = 0;
    std::getline(routes, line); // header
    while (std::getline(routes, line)) {
        std::istringstream fields(line);
        std::string name, destination, gatewayAddress, flags, references, uses;
        long metric = 0;
        if (!(fields >> name >> destination >> gatewayAddress >> flags >> references >> uses >> metric) || destination != "00000000") continue;
        if (best.empty() || metric < bestMetric) { best = name; bestMetric = metric; }
    }
    return best;
}

// Real networks before virtual ones, the default route first among them, IPv4 before IPv6. Nothing is left out.
inline std::vector<std::string> orderAddresses(std::vector<InterfaceAddress> entries, const std::string& defaultInterface)
{
    const auto rank = [&](const InterfaceAddress& entry) {
        return std::make_tuple(virtualInterface(entry.interfaceName), entry.interfaceName != defaultInterface, entry.ipv6, entry.address);
    };
    std::sort(entries.begin(), entries.end(), [&](const auto& a, const auto& b) { return rank(a) < rank(b); });
    std::vector<std::string> ordered;
    for (const auto& entry : entries)
        if (std::find(ordered.begin(), ordered.end(), entry.address) == ordered.end()) ordered.push_back(entry.address);
    return ordered;
}


// The addresses Sunshine is asked about for the PC's MAC: real networks only. A container bridge or a tunnel has its own
// MAC (or none), and a wake packet sent to it never reaches the PC.
inline std::vector<std::string> lanAddresses(std::vector<InterfaceAddress> entries, const std::string& defaultInterface)
{
    entries.erase(std::remove_if(entries.begin(), entries.end(),
        [](const auto& entry) { return virtualInterface(entry.interfaceName); }), entries.end());
    return orderAddresses(std::move(entries), defaultInterface);
}
} // namespace gateway
