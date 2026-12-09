#pragma once

#include <functional>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace gateway::moonlight {

// Sunshine reports the MAC of the adapter that owns the address a request arrived on. A request over loopback
// reaches no adapter, so the MAC comes back empty or all zeros and Wake-on-LAN would never learn it. The gateway
// asks over loopback first, so the MAC is looked up again through the PC's own LAN addresses.
inline bool isLoopbackAddress(std::string_view address)
{
    return address.rfind("127.", 0) == 0 || address == "::1" || address == "localhost";
}

// Returns the MAC for an address, or nothing. A failing address does not stop the lookup.
using MacFetch = std::function<std::optional<std::string>(const std::string& address)>;

inline std::optional<std::string> lookupHostMac(const std::vector<std::string>& candidates, const MacFetch& fetch)
{
    for (const auto& address : candidates) {
        if (isLoopbackAddress(address)) continue;
        try {
            if (auto mac = fetch(address); mac && !mac->empty()) return mac;
        } catch (...) {
        }
    }
    return std::nullopt;
}

} // namespace gateway::moonlight
