#include "gateway/ClientAuthorization.h"
#include "gateway/LanSignaling.h"
#include "gateway/SessionLease.h"
#include "gateway/WindowsStartupPreferences.h"
#include "gateway/SignalingConfiguration.h"
#include "gateway/GatewayArguments.h"
#include "../../shared/discovery.hpp"

#include <atomic>
#include <iostream>
#include <fstream>
#include <stdexcept>
#include <thread>
#include <vector>

void require(bool value, const char* message) {
    if (!value) throw std::runtime_error(message);
}

int main() {
    try {
        const char* portOnly[]={"gateway","--port=8123"};
        const char* portFirst[]={"gateway","--port=8123","--source=moonlight","--console"};
        const char* managedLast[]={"gateway","--port=8123","--manage"};
        require(gateway::managedGatewayInvocation(2,portOnly)&&gateway::managedGatewayInvocation(3,managedLast),"Port-only or reordered managed invocation lost its UI");
        require(!gateway::managedGatewayInvocation(4,portFirst),"Port-first console invocation was treated as managed UI");
        for(const auto* peer:{"[::1]:8123","::1:8000","fd12:3456::10:8123","::ffff:192.168.1.10:8123","[fd12:3456::10]:8123","[fc00::10]:8000",
                "[fe80::1%12]:8123","[::ffff:192.168.1.10]:8123","[::ffff:c0a8:10a]:8000"})
            require(gateway::localSignalingPeer(peer),"Local IPv6 or mapped IPv4 peer rejected");
        for(const auto* peer:{"[::]:8000","[ff02::1]:8000","[2001:4860::8888]:8000","[::ffff:8.8.8.8]:8000",
                "[::ffff:0.0.0.0]:8000","[fd12::1::2]:8000","[fe80::1%]:8000","[::1]:0","[::1]:65536","[::1]junk"})
            require(!gateway::localSignalingPeer(peer),"Public or malformed IPv6 peer accepted");
        require(gateway::gatewayPort("8123")==8123,"Chosen port changed");
        for(const auto* port:{"","0","65536","-1","+80","80x","1e3"," 80"}){
            bool invalid=false;try{(void)gateway::gatewayPort(port);}catch(const std::invalid_argument&){invalid=true;}
            require(invalid,"Malformed gateway port accepted");
        }
        const auto legacy=nlohmann::json{{"version",1},{"startWithWindows",true},{"startMinimized",false},{"setupComplete",true}};
        auto preferences=gateway::decodeStartupPreferences(legacy);
        require(preferences.gatewayPort==8000,"Legacy preferences lost the default port");
        preferences.gatewayPort=8123;
        require(gateway::decodeStartupPreferences(gateway::encodeStartupPreferences(preferences))==preferences,"Saved port did not survive restart");
        auto invalidPreferences=legacy;invalidPreferences["gatewayPort"]=65536;
        bool rejectedPort=false;try{(void)gateway::decodeStartupPreferences(invalidPreferences);}catch(const std::exception&){rejectedPort=true;}
        require(rejectedPort,"Invalid saved port accepted");
        const std::string discoveryNonce(32,'d');
        require(vibelight::discovery::readReply(vibelight::discovery::reply(discoveryNonce,"Local PC",8123),discoveryNonce,8123)=="Local PC",
            "Discovery discarded the configured gateway port");
        require(vibelight::discovery::readReply(vibelight::discovery::reply(discoveryNonce,"Local PC",8123),discoveryNonce).empty(),
            "Discovery silently substituted the default port");
        require(vibelight::discovery::readReply(vibelight::discovery::reply(discoveryNonce,"Local PC"),discoveryNonce)=="Local PC",
            "Default discovery compatibility regressed");
        const auto identityFixture=std::filesystem::current_path()/"synthetic-identity.pem";
        {std::ofstream output(identityFixture);output<<"Synthetic fixture, not a certificate";}
        const auto lan=gateway::signalingConfiguration(8123,true,identityFixture,identityFixture,"",1048576);
        require(lan.port==8123&&!lan.bindAddress&&!lan.enableTls,"Listener ignored port or forced IPv4-only binding");
        require(lan.connectionTimeout==std::chrono::seconds(10)&&lan.maxMessageSize==1048576,"Listener limits changed");
        const auto tls=gateway::signalingConfiguration(8000,false,identityFixture,identityFixture,"fixture",1048576);
        require(tls.enableTls&&tls.certificatePemFile==identityFixture.string()&&tls.keyPemPass=="fixture","TLS configuration regressed");
        std::filesystem::remove(identityFixture);
        for(const auto* peer:{"127.0.0.1:8000","10.0.0.1:49152","172.16.0.1:1","172.31.255.254:65535",
                "192.168.1.1:1234","169.254.1.2:8000"})
            require(gateway::localSignalingPeer(peer),"Local signaling peer rejected");
        for(const auto* peer:{"8.8.8.8:8000","192.0.2.1:8000","172.32.0.1:8000","172.15.0.1:8000",
                "0.0.0.0:8000","10.1.2.999:8000","010.1.2.3:8000","10.1.2.3:0",
                "10.1.2.3:65536","10.1.2.3:","10.1.2.3:80x","10.1.2.3:80:90","10.1.2",
                "10.1.2.3.4:8000","gateway.test:8000","169.254.0.1:8000","169.254.255.1:8000"})
            require(!gateway::localSignalingPeer(peer),"Non-local or malformed signaling peer accepted");
        const std::string fixture(64, 'a'); // Synthetic test material, never runtime credentials.
        gateway::ClientAuthorization authorization(fixture);
        const auto digestAuthorization = gateway::ClientAuthorization::fromDigest(authorization.digestHex());
        require(digestAuthorization.accepts(fixture), "Stored digest could not authenticate the original token");
        bool badDigest = false;
        try { (void)gateway::ClientAuthorization::fromDigest(std::string(64, 'g')); }
        catch (const std::invalid_argument&) { badDigest = true; }
        require(badDigest, "Invalid stored digest accepted");
        require(authorization.accepts(fixture), "Valid token rejected");
        for (std::size_t index = 0; index < fixture.size(); ++index) {
            auto wrong = fixture;
            wrong[index] = 'b';
            require(!authorization.accepts(wrong), "Modified token accepted");
        }
        require(!authorization.accepts(""), "Empty token accepted");
        require(!authorization.accepts(fixture + "a"), "Oversized token accepted");
        require(!authorization.accepts(std::string(64, 'g')), "Malformed token accepted");
        bool rejected = false;
        try { gateway::ClientAuthorization invalid("1234"); }
        catch (const std::invalid_argument&) { rejected = true; }
        require(rejected, "A short PIN was accepted as a bearer token");
        const auto tokenPath = std::filesystem::current_path() / "synthetic-token-fixture.txt";
        for (const std::string ending : {std::string{}, std::string("\n"), std::string("\r\n")}) {
            { std::ofstream output(tokenPath, std::ios::binary); output << fixture << ending; }
            const auto loaded = gateway::ClientAuthorization::fromFile(tokenPath);
            require(loaded.accepts(fixture), "Valid token file or line ending was rejected");
        }
        { std::ofstream output(tokenPath, std::ios::binary); output << fixture << "EXTRA"; }
        rejected = false;
        try { (void)gateway::ClientAuthorization::fromFile(tokenPath); }
        catch (const std::exception&) { rejected = true; }
        std::filesystem::remove(tokenPath);
        require(rejected, "Oversized token file was accepted");

        gateway::SessionLease lease;
        require(!lease.owner(), "A status query acquired a session");
        require(!lease.acquire(0), "Zero client identity accepted");
        require(lease.acquire(1), "First client could not acquire a session");
        require(lease.acquire(1), "Owner acquire must be idempotent");
        require(!lease.acquire(2), "Second client evicted the first");
        lease.release(2);
        require(lease.owner() == 1, "Foreign close released the active lease");
        lease.release(1);
        require(lease.acquire(2), "Lease was not reusable after teardown");
        lease.release(2);

        std::atomic<int> winners = 0;
        std::atomic<bool> go = false;
        std::vector<std::jthread> threads;
        for (std::uint64_t id = 1; id <= 16; ++id) {
            threads.emplace_back([&, id] {
                while (!go.load(std::memory_order_acquire)) std::this_thread::yield();
                if (lease.acquire(id)) ++winners;
            });
        }
        go.store(true, std::memory_order_release);
        threads.clear();
        require(winners == 1, "Concurrent clients acquired more than one media lease");
        std::cout << "Core authorization and session ownership checks passed\n";
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
