#include "platform/WindowsNetworkPriority.h"

#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>

#include <cstring>
#include <mutex>

namespace gateway::platform {
namespace {

// Declarations of the qWAVE entry points (qos2.h), kept here so the library is only a run-time dependency.
struct QosVersion {
    USHORT majorVersion;
    USHORT minorVersion;
};
using QosCreateHandle = BOOL(WINAPI*)(QosVersion*, HANDLE*);
using QosCloseHandle = BOOL(WINAPI*)(HANDLE);
using QosAddSocketToFlow = BOOL(WINAPI*)(HANDLE, SOCKET, PSOCKADDR, int, DWORD, ULONG*);
constexpr int QosTrafficTypeAudioVideo = 3;
constexpr DWORD QosNonAdaptiveFlow = 0x00000002;

std::mutex& loggerMutex()
{
    static std::mutex mutex;
    return mutex;
}
NetworkPriority::Logger& loggerSlot()
{
    static NetworkPriority::Logger logger;
    return logger;
}

} // namespace

WindowsNetworkPriorityApi::~WindowsNetworkPriorityApi()
{
    removeFlows();
    if (library_) FreeLibrary(static_cast<HMODULE>(library_));
}

bool WindowsNetworkPriorityApi::load()
{
    if (library_) return true;
    if (loadFailed_) return false;
    HMODULE module = LoadLibraryExW(L"qwave.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (!module) {
        loadFailed_ = true;
        return false;
    }
    create_ = reinterpret_cast<void*>(GetProcAddress(module, "QOSCreateHandle"));
    close_ = reinterpret_cast<void*>(GetProcAddress(module, "QOSCloseHandle"));
    add_ = reinterpret_cast<void*>(GetProcAddress(module, "QOSAddSocketToFlow"));
    if (!create_ || !close_ || !add_) {
        FreeLibrary(module);
        create_ = close_ = add_ = nullptr;
        loadFailed_ = true;
        return false;
    }
    library_ = module;
    return true;
}

bool WindowsNetworkPriorityApi::addFlow(std::uintptr_t socket, const FlowDestination& destination, const void* native)
{
    if (!load()) return false;
    if (!handle_) {
        QosVersion version{1, 0};
        HANDLE handle = nullptr;
        if (!reinterpret_cast<QosCreateHandle>(create_)(&version, &handle) || !handle) return false;
        handle_ = handle;
    }
    sockaddr_storage address{};
    if (native) {
        // The address exactly as the sending socket uses it (an IPv6 socket carries IPv4 peers as mapped addresses).
        std::memcpy(&address, native, sizeof(address));
    } else if (destination.ipv6) {
        auto* v6 = reinterpret_cast<sockaddr_in6*>(&address);
        v6->sin6_family = AF_INET6;
        v6->sin6_port = htons(destination.port);
        std::memcpy(&v6->sin6_addr, destination.address.data(), 16);
    } else {
        auto* v4 = reinterpret_cast<sockaddr_in*>(&address);
        v4->sin_family = AF_INET;
        v4->sin_port = htons(destination.port);
        std::memcpy(&v4->sin_addr, destination.address.data(), 4);
    }
    ULONG flowId = 0; // 0 asks for a new flow
    return reinterpret_cast<QosAddSocketToFlow>(add_)(static_cast<HANDLE>(handle_), static_cast<SOCKET>(socket),
                                                        reinterpret_cast<PSOCKADDR>(&address), QosTrafficTypeAudioVideo,
                                                        QosNonAdaptiveFlow, &flowId) != FALSE;
}

void WindowsNetworkPriorityApi::removeFlows()
{
    // Closing the handle releases every flow created through it.
    if (handle_ && close_) reinterpret_cast<QosCloseHandle>(close_)(static_cast<HANDLE>(handle_));
    handle_ = nullptr;
}

NetworkPriority& windowsNetworkPriority()
{
    static WindowsNetworkPriorityApi* api = new WindowsNetworkPriorityApi();
    static NetworkPriority* priority = new NetworkPriority(*api, [](const std::string& message) {
        const std::lock_guard lock(loggerMutex());
        if (loggerSlot()) loggerSlot()(message);
    });
    return *priority;
}

void setWindowsNetworkPriorityLogger(NetworkPriority::Logger logger)
{
    const std::lock_guard lock(loggerMutex());
    loggerSlot() = std::move(logger);
}

} // namespace gateway::platform
