// Network priority: when the media peer is known, the UDP socket that carries audio and video is added to an
// audio/video flow once per socket and destination, with an injected operating-system surface (no Windows).
#include "platform/NetworkPriority.h"

#include <atomic>
#include <iostream>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>

namespace {
using gateway::platform::FlowDestination;
using gateway::platform::NetworkPriority;
using gateway::platform::parseFlowDestination;

void require(bool condition, const std::string& message)
{
    if (!condition) throw std::runtime_error(message);
}

class FakeApi final : public gateway::platform::NetworkPriorityApi {
public:
    bool addFlow(std::uintptr_t socket, const FlowDestination& destination, const void* native) override
    {
        const std::lock_guard lock(mutex);
        added.push_back({socket, destination});
        lastNative = native;
        return accept;
    }
    void removeFlows() override
    {
        const std::lock_guard lock(mutex);
        ++removals;
    }
    struct Added { std::uintptr_t socket; FlowDestination destination; };
    std::mutex mutex;
    std::vector<Added> added;
    int removals = 0;
    bool accept = true;
    const void* lastNative = nullptr;
};

FlowDestination tv() { return *parseFlowDestination("192.168.50.31", 51234); }
FlowDestination other() { return *parseFlowDestination("192.168.50.99", 51234); }

void parsing()
{
    const auto v4 = parseFlowDestination("192.168.50.31", 51234);
    require(v4 && v4->ipv6 == false && v4->port == 51234 && v4->address[0] == 192 && v4->address[3] == 31, "IPv4 text was not parsed");
    const auto v6 = parseFlowDestination("fe80::1", 9);
    require(v6 && v6->ipv6 == true && v6->address[0] == 0xfe && v6->address[1] == 0x80 && v6->address[15] == 1, "IPv6 text was not parsed");
    for (const char* bad : {"", "tv.local", "999.1.1.1", "192.168.50", "192.168.50.31:80", "::g", " 192.168.50.31"})
        require(!parseFlowDestination(bad, 80), std::string("Accepted an invalid address: ") + bad);
    require(!parseFlowDestination("192.168.50.31", 0), "Accepted port 0");
    require(tv() == tv() && !(tv() == other()), "Destination comparison is wrong");
}

void nothingBeforeAPeerIsKnown()
{
    FakeApi api;
    NetworkPriority priority(api);
    for (int i = 0; i < 5; ++i) priority.onSend(7, tv());
    require(api.added.empty() && api.removals == 0, "A flow was added before any peer was approved");
}

void oneFlowPerSocketAndDestination()
{
    FakeApi api;
    std::vector<std::string> log;
    NetworkPriority priority(api, [&](const std::string& m) { log.push_back(m); });
    priority.setDestination(tv());
    priority.onSend(7, other());
    require(api.added.empty(), "A destination that is not the media peer was marked");
    for (int i = 0; i < 100; ++i) priority.onSend(7, tv());
    require(api.added.size() == 1 && api.added[0].socket == 7 && api.added[0].destination == tv(), "The media peer was not added exactly once");
    priority.onSend(9, tv());
    require(api.added.size() == 2 && api.added[1].socket == 9, "A second socket to the same peer needs its own flow");
    int marked = 0;
    for (const auto& m : log) if (m.find("marked") != std::string::npos) ++marked;
    require(marked == 2, "Each added flow is logged once");
}

void aRefusedFlowIsLoggedOnceAndNotRetried()
{
    FakeApi api;
    api.accept = false;
    std::vector<std::string> log;
    NetworkPriority priority(api, [&](const std::string& m) { log.push_back(m); });
    priority.setDestination(tv());
    for (int i = 0; i < 50; ++i) priority.onSend(7, tv());
    require(api.added.size() == 1, "A refused flow was retried on every datagram");
    require(log.size() == 1 && log[0].find("refused") != std::string::npos, "A refusal must be logged once");
    priority.onSend(8, tv());
    require(api.added.size() == 2, "A new socket gets one attempt of its own");
}

void changingOrClearingThePeerRemovesTheFlows()
{
    FakeApi api;
    NetworkPriority priority(api);
    priority.setDestination(tv());
    priority.onSend(7, tv());
    priority.setDestination(tv());
    require(api.removals == 0 && api.added.size() == 1, "Approving the same peer again must change nothing");
    priority.setDestination(other());
    require(api.removals == 1, "A new peer must drop the old flows");
    priority.onSend(7, tv());
    require(api.added.size() == 1, "The former peer is no longer marked");
    priority.onSend(7, other());
    require(api.added.size() == 2, "The new peer is marked from the same socket");
    priority.setDestination(std::nullopt);
    require(api.removals == 2, "Clearing the peer must drop the flows");
    priority.onSend(7, other());
    require(api.added.size() == 2, "Nothing is marked after the peer is cleared");
    priority.setDestination(std::nullopt);
    require(api.removals == 2, "Clearing twice must not touch the system twice");
}

void destroyingTheMarkerReleasesTheFlows()
{
    FakeApi api;
    {
        NetworkPriority priority(api);
        priority.setDestination(tv());
        priority.onSend(7, tv());
    }
    require(api.removals == 1, "Flows were left behind when the marker was destroyed");
}

void theNativeAddressReachesTheApi()
{
    FakeApi api;
    NetworkPriority priority(api);
    priority.setDestination(tv());
    int native = 0;
    priority.onSend(7, tv(), &native);
    require(api.lastNative == &native, "The system address was not passed through");
}

void theOutcomeIsReportedOncePerPeer()
{
    FakeApi api;
    NetworkPriority priority(api);
    std::vector<bool> outcomes;
    priority.setOutcomeHandler([&](bool marked) { outcomes.push_back(marked); });
    priority.onSend(7, tv());
    require(outcomes.empty(), "An outcome was reported before any peer was approved");
    priority.setDestination(tv());
    for (int i = 0; i < 20; ++i) priority.onSend(7, tv());
    priority.onSend(9, tv());
    require(outcomes.size() == 1 && outcomes[0] == true, "The first result of a peer must be reported exactly once");
    priority.setDestination(other());
    api.accept = false;
    priority.onSend(7, other());
    priority.onSend(7, other());
    require(outcomes.size() == 2 && outcomes[1] == false, "A refusal must be reported once for the next peer");
    priority.setDestination(std::nullopt);
    priority.onSend(7, other());
    require(outcomes.size() == 2, "Nothing is reported after the peer is cleared");
}

void concurrentSendsAddOneFlow()
{
    FakeApi api;
    NetworkPriority priority(api);
    priority.setDestination(tv());
    std::vector<std::thread> threads;
    for (int t = 0; t < 4; ++t)
        threads.emplace_back([&] { for (int i = 0; i < 2000; ++i) priority.onSend(7, tv()); });
    for (auto& thread : threads) thread.join();
    require(api.added.size() == 1, "Concurrent senders added more than one flow");
}
} // namespace

int main()
{
    try {
        parsing();
        nothingBeforeAPeerIsKnown();
        oneFlowPerSocketAndDestination();
        aRefusedFlowIsLoggedOnceAndNotRetried();
        changingOrClearingThePeerRemovesTheFlows();
        destroyingTheMarkerReleasesTheFlows();
        theNativeAddressReachesTheApi();
        theOutcomeIsReportedOncePerPeer();
        concurrentSendsAddOneFlow();
    } catch (const std::exception& error) {
        std::cerr << "NetworkPriorityTest failed: " << error.what() << '\n';
        return 1;
    }
    std::cout << "NetworkPriorityTest passed\n";
    return 0;
}
