#pragma once
#include <atomic>
#include <chrono>
#include <cstdint>
#include <functional>
#include <string>
#include <thread>

namespace gateway {
// Exists only during explicit TV enrollment; blocks on the network, a stop request or the deadline. Same use as the
// Windows gateway's discovery responder.
class LinuxGatewayDiscovery {
public:
    ~LinuxGatewayDiscovery() { stop(); }
    bool start(std::string name, std::chrono::milliseconds lifetime, std::function<bool()> available, std::uint16_t gatewayPort = 8000);
    void stop();
private:
    int socket_ = -1, stopPipe_[2] = {-1, -1};
    std::thread thread_;
};
}
