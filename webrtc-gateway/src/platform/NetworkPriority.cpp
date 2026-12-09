#include "platform/NetworkPriority.h"

#include <algorithm>
#include <cstring>
#include <sstream>

#ifdef _WIN32
#include <winsock2.h>
#include <ws2tcpip.h>
#else
#include <arpa/inet.h>
#include <sys/socket.h>
#endif

namespace gateway::platform {

std::optional<FlowDestination> parseFlowDestination(const std::string& address, std::uint16_t port)
{
    if (port == 0 || address.empty() || address.size() > 45) return std::nullopt;
    FlowDestination destination;
    destination.port = port;
    unsigned char bytes[16]{};
    if (inet_pton(AF_INET, address.c_str(), bytes) == 1) {
        std::memcpy(destination.address.data(), bytes, 4);
        return destination;
    }
    if (inet_pton(AF_INET6, address.c_str(), bytes) == 1) {
        destination.ipv6 = true;
        std::memcpy(destination.address.data(), bytes, 16);
        return destination;
    }
    return std::nullopt;
}

NetworkPriority::NetworkPriority(NetworkPriorityApi& api, Logger logger) : api_(api), logger_(std::move(logger)) {}

NetworkPriority::~NetworkPriority() { setDestination(std::nullopt); }

void NetworkPriority::log(const std::string& message) const
{
    if (logger_) logger_(message);
}

void NetworkPriority::setDestination(std::optional<FlowDestination> destination)
{
    const std::lock_guard lock(mutex_);
    if (destination == destination_) return;
    const bool hadFlows = destination_.has_value();
    destination_ = destination;
    attempted_.clear();
    outcomeReported_ = false;
    armed_.store(destination_.has_value(), std::memory_order_release);
    if (hadFlows) api_.removeFlows();
}

void NetworkPriority::setOutcomeHandler(OutcomeHandler handler)
{
    const std::lock_guard lock(mutex_);
    outcome_ = std::move(handler);
}

void NetworkPriority::onSend(std::uintptr_t socket, const FlowDestination& destination, const void* native)
{
    if (!armed_.load(std::memory_order_acquire)) return;
    const std::lock_guard lock(mutex_);
    if (!destination_ || !(*destination_ == destination)) return;
    if (std::find(attempted_.begin(), attempted_.end(), socket) != attempted_.end()) return;
    attempted_.push_back(socket);
    std::ostringstream text;
    text << "Network priority: audio/video flow ";
    const bool marked = api_.addFlow(socket, destination, native);
    if (marked) {
        text << "marked for the media peer";
    } else {
        text << "refused for the media peer (the system keeps the default class)";
    }
    log(text.str());
    if (!outcomeReported_) {
        outcomeReported_ = true;
        if (outcome_) outcome_(marked);
    }
}

} // namespace gateway::platform
