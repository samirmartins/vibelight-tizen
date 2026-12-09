#include "moonlight/control/HostMacLookup.h"

#include <iostream>
#include <stdexcept>
#include <string>
#include <vector>

namespace {
void require(bool value, const char* message) {
    if (!value) throw std::runtime_error(message);
}
}

int main() {
    using namespace gateway::moonlight;
    try {
        require(isLoopbackAddress("127.0.0.1") && isLoopbackAddress("127.1.2.3") && isLoopbackAddress("::1")
                    && isLoopbackAddress("localhost"),
                "Loopback addresses must be recognized");
        require(!isLoopbackAddress("192.168.3.167") && !isLoopbackAddress("10.0.0.5") && !isLoopbackAddress("1270.0.0.1"),
                "LAN addresses are not loopback");

        // Sunshine reports the MAC of the adapter that owns the address the request arrived on: loopback has none.
        std::vector<std::string> asked;
        auto mac = lookupHostMac({"127.0.0.1", "192.168.3.167", "10.0.0.5"}, [&](const std::string& address) {
            asked.push_back(address);
            return std::optional<std::string>("aa:bb:cc:dd:ee:ff");
        });
        require(mac && *mac == "aa:bb:cc:dd:ee:ff", "The MAC must come from a LAN address");
        require(asked.size() == 1 && asked[0] == "192.168.3.167", "Loopback must be skipped and the first LAN address used");

        // An address that fails or has no MAC does not stop the next one.
        asked.clear();
        mac = lookupHostMac({"127.0.0.1", "192.168.3.10", "192.168.3.11", "192.168.3.12"}, [&](const std::string& address) {
            asked.push_back(address);
            if (address == "192.168.3.10") throw std::runtime_error("timeout");
            if (address == "192.168.3.11") return std::optional<std::string>();
            return std::optional<std::string>("11:22:33:44:55:66");
        });
        require(mac && *mac == "11:22:33:44:55:66" && asked.size() == 3, "A failing or empty address must be skipped");

        // Nothing usable: no MAC, no exception.
        mac = lookupHostMac({"127.0.0.1"}, [&](const std::string&) { return std::optional<std::string>("aa:bb:cc:dd:ee:ff"); });
        require(!mac, "Only loopback candidates must give no MAC");
        mac = lookupHostMac({}, [&](const std::string&) { return std::optional<std::string>("aa:bb:cc:dd:ee:ff"); });
        require(!mac, "No candidates must give no MAC");
    } catch (const std::exception& error) {
        std::cerr << "HostMacTest failed: " << error.what() << '\n';
        return 1;
    }
    std::cout << "HostMacTest passed\n";
    return 0;
}
