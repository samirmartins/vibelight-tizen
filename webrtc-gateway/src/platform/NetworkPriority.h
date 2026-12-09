#pragma once

#include <array>
#include <atomic>
#include <cstdint>
#include <functional>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

namespace gateway::platform {

// The remote end of the media path, as the operating system sees it.
struct FlowDestination {
    bool ipv6 = false;
    std::array<std::uint8_t, 16> address{}; // IPv4 uses the first four bytes
    std::uint16_t port = 0;
    bool operator==(const FlowDestination&) const = default;
};

// IPv4 or IPv6 literal (no zone, no brackets) plus a non-zero port; nothing is resolved.
std::optional<FlowDestination> parseFlowDestination(const std::string& address, std::uint16_t port);

// The operating-system surface that prioritizes a socket. Injected so the policy is tested without Windows;
// WindowsNetworkPriorityApi implements it with qWAVE.
class NetworkPriorityApi {
public:
    virtual ~NetworkPriorityApi() = default;
    // Ask the system to treat traffic from this socket to this destination as audio/video.
    // native is the operating system's own address of the destination when the caller has it, else null.
    virtual bool addFlow(std::uintptr_t socket, const FlowDestination& destination, const void* native) = 0;
    // Give every flow back.
    virtual void removeFlows() = 0;
};

// Windows ignores IP_TOS set on a socket, so the DSCP/WMM class of audio and video has to be requested through
// the system's flow API. Only the media peer that the connection selected is marked, once per socket, and a
// refusal (no QoS service, policy, another network) is logged once and never retried per datagram or allowed
// to fail the session. onSend is called for every outgoing datagram and costs one atomic read while no peer
// is approved.
class NetworkPriority {
public:
    using Logger = std::function<void(const std::string&)>;
    // Called once per approved peer with the result of its first flow request (true: the system marked it).
    // It runs on the sending thread under the policy's lock: it must only record and signal, never block.
    using OutcomeHandler = std::function<void(bool marked)>;
    explicit NetworkPriority(NetworkPriorityApi& api, Logger logger = {});
    NetworkPriority(const NetworkPriority&) = delete;
    NetworkPriority& operator=(const NetworkPriority&) = delete;
    ~NetworkPriority();

    // The selected media peer, or nullopt when the connection ends. A different peer drops the old flows.
    void setDestination(std::optional<FlowDestination> destination);
    void setOutcomeHandler(OutcomeHandler handler);
    // True while a media peer is approved; the send hook skips its work otherwise.
    bool armed() const { return armed_.load(std::memory_order_acquire); }
    void onSend(std::uintptr_t socket, const FlowDestination& destination, const void* native = nullptr);

private:
    void log(const std::string& message) const;
    NetworkPriorityApi& api_;
    Logger logger_;
    OutcomeHandler outcome_;
    bool outcomeReported_ = false;
    std::atomic<bool> armed_{false};
    std::mutex mutex_;
    std::optional<FlowDestination> destination_;
    std::vector<std::uintptr_t> attempted_;
};

} // namespace gateway::platform
