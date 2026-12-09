#pragma once
#include <winsock2.h>
#include <windows.h>
#include <chrono>
#include <cstdint>
#include <functional>
#include <string>
#include <thread>

namespace gateway {
// Exists only during explicit TV enrollment; blocks on network/stop/deadline events.
class WindowsGatewayDiscovery {
public:
    ~WindowsGatewayDiscovery(){stop();}
    bool start(std::string name,std::chrono::milliseconds lifetime,std::function<bool()> available,std::uint16_t gatewayPort=8000);
    void stop();
private:
    SOCKET socket_=INVALID_SOCKET;WSAEVENT network_=WSA_INVALID_EVENT;
    HANDLE stopping_=nullptr;std::thread thread_;bool winsock_=false;
};
}
