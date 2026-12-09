#include "gateway/TvPairing.h"
#include "gateway/PrivateRuntimeFile.h"
#include <iostream>
#include <fstream>
#include <stdexcept>
#include <thread>
#include <atomic>
#include <vector>

namespace {
void require(bool value, const char* message) { if (!value) throw std::runtime_error(message); }
template<class F> void rejects(F action, const char* message) {
    bool rejected = false; try { action(); } catch (const std::exception&) { rejected = true; }
    require(rejected, message);
}
}
int main() {
    const auto root = std::filesystem::current_path() / "synthetic-tv-pairing-fixture";
    try {
        require(!std::filesystem::exists(root), "Fixture already exists; refusing to overwrite it");
        std::filesystem::create_directory(root);
        std::filesystem::permissions(root, std::filesystem::perms::owner_all);
        const auto path = root / "trust.private";
        using namespace std::chrono_literals;
        using Pairing = gateway::TvPairing;
        const auto now = Pairing::Clock::now();
        const std::string nonce(32, 'b');
        Pairing pairing(path);
        require(!pairing.begin(1, nonce, now), "Enrollment was not closed by default");
        pairing.open(now);
        require(!pairing.begin(0, nonce, now), "Invalid client accepted");
        require(!pairing.begin(1, "not-random-hex", now), "Invalid nonce accepted");
        const auto request = pairing.begin(1, nonce, now);
        require(request && request->id.size() == 32 && request->code.size() == 9, "No pairing request");
        require(!pairing.begin(2, nonce, now), "A second TV replaced the pending request");
        require(!pairing.approve(2, request->id, now), "Another socket approved this request");
        require(!pairing.approve(1, std::string(32, '0'), now), "Wrong request approved");
        require(!pairing.accepts(request->id, std::string(64, 'a')), "Pending TV was authorized");
        pairing.cancel(2);
        require(pairing.waiting(1, request->id, now), "A foreign close cancelled pairing");
        require(request->deadline==now+15min,"Enrollment deadline is not fifteen minutes");
        require(!pairing.approve(1, request->id, now + 15min), "Expired approval was accepted");
        const auto credential = pairing.approve(1, request->id, now + 1s);
        require(credential.has_value(), "Local approval failed");
        require(pairing.accepts(credential->deviceId, credential->token), "Approved TV not accepted");
        require(!pairing.accepts(credential->deviceId, std::string(64, '0')), "Wrong token accepted");
        require(!pairing.accepts(std::string(32, '0'), credential->token), "Wrong device accepted");
        require(!pairing.approve(1, request->id, now + 2s), "Approval replay was accepted");
        require(!pairing.begin(2, nonce, now + 2s), "A pending receipt was replaced");
        require(pairing.active(1, now + 2s) && !pairing.active(1, now + 12s), "Receipt lifetime is unbounded");
        const auto stored = gateway::readPrivateRuntimeFile(path);
        require(stored && stored->find(credential->token) == std::string::npos, "Raw bearer token was persisted on PC");
        auto occupied = path; occupied += ".pending";
        { std::ofstream existing(occupied); existing << "synthetic occupied sibling"; }
        rejects([&] { gateway::writePrivateRuntimeFile(path, "replacement"); }, "Existing sibling was overwritten");
        require(gateway::readPrivateRuntimeFile(path) == stored && std::filesystem::exists(occupied),
                "Failed replacement changed existing trust or another writer's sibling");
        std::filesystem::remove(occupied);
        Pairing restart(path);
        require(restart.devices()==std::vector<std::string>{credential->deviceId},"TV list does not match authorization");
        require(restart.accepts(credential->deviceId, credential->token), "Trust lost on restart");
        require(!restart.begin(1, nonce, now), "Restart opened enrollment automatically");
        restart.revoke(credential->deviceId);
        require(restart.devices().empty(),"TV list retained revoked access");
        rejects([&]{restart.revoke(credential->deviceId);},"Unknown TV revocation was silently accepted");
        Pairing revoked(path);
        require(!revoked.accepts(credential->deviceId, credential->token), "Revoked trust persisted");
        pairing.open(now);
        pairing.close();require(!pairing.begin(3,nonce,now),"Closing enrollment left it open");pairing.open(now);
        const auto cancelled = pairing.begin(3, nonce, now);
        pairing.cancel(3);
        require(!pairing.approve(3, cancelled->id, now), "Disconnected TV was approved");
        for (unsigned i = 1; i < 8; ++i) { require(pairing.begin(3, nonce, now).has_value(), "Premature attempt limit"); pairing.cancel(3); }
        require(!pairing.begin(3, nonce, now), "No enrollment attempt limit");
        pairing.open(now);
        std::atomic<unsigned> winners = 0;
        std::vector<std::jthread> threads;
        for (unsigned i = 1; i <= 12; ++i) threads.emplace_back([&, i] { if (pairing.begin(i, nonce, now)) ++winners; });
        threads.clear(); require(winners == 1, "Concurrent requests were not serialized");
        const auto limitPath = root / "limit.private";
        const auto windowPath=root/"window.private";
        Pairing window(windowPath);window.open(now);
        const auto early=window.begin(21,nonce,now+3min);
        require(early.has_value(),"Enrollment closed after two minutes");
        const auto earlyCredential=window.approve(21,early->id,now+4min);
        require(earlyCredential.has_value(),"Approval after two minutes failed");window.cancel(21);
        const auto later=window.begin(22,nonce,now+14min);
        require(later.has_value(),"Enrollment closed after first successful approval");
        require(!window.begin(23,nonce,now+15min),"Expired enrollment remained open");
        window.close();require(!window.approve(22,later->id,now+14min),"Explicit close left approval active");
        require(window.accepts(earlyCredential->deviceId,earlyCredential->token),"Closing enrollment revoked an authorized TV");
        window.open(now);require(window.begin(24,nonce,now+899s).has_value(),"Window closed before fifteen minutes");
        require(window.remaining(now+899s)==1s,"UI remaining time did not match the enrollment deadline");
        require(window.remaining(now+900s)==0ms,"Expired enrollment remained open in the UI");
        window.close();require(window.remaining(now)==0ms,"Explicit close did not clear remaining time");std::filesystem::remove(windowPath);
        Pairing limited(limitPath);
        for (unsigned i = 1; i <= 16; ++i) {
            limited.open(now); const auto next = limited.begin(i, nonce, now);
            require(next && limited.approve(i, next->id, now).has_value(), "TV registry filled prematurely");
        }
        limited.open(now);
        require(!limited.begin(17, nonce, now), "TV registry growth is unbounded");
        Pairing limitRestart(limitPath);
        std::filesystem::remove(limitPath);
        Pairing unwritable(root / "missing" / "trust.private");
        unwritable.open(now); const auto failed = unwritable.begin(1, nonce, now);
        rejects([&] { unwritable.approve(1, failed->id, now); }, "I/O failure did not fail closed");
        gateway::writePrivateRuntimeFile(path, "{\"version\":1,\"devices\":[{\"id\":\"bad\",\"digest\":\"bad\"}]}");
        rejects([&] { Pairing invalid(path); }, "Corrupt trust store accepted");
        gateway::writePrivateRuntimeFile(path, "{\"version\":2,\"devices\":[]}");
        rejects([&] { Pairing invalid(path); }, "Unsupported trust version accepted");
        { std::ofstream tampered(path, std::ios::binary | std::ios::trunc); tampered << "synthetic tampering"; }
        rejects([&] { Pairing invalid(path); }, "Tampered private storage accepted");
#ifndef _WIN32
        std::filesystem::permissions(path, std::filesystem::perms::others_read, std::filesystem::perm_options::add);
        rejects([&] { Pairing invalid(path); }, "Publicly readable trust file accepted");
        std::filesystem::permissions(path, std::filesystem::perms::owner_read | std::filesystem::perms::owner_write);
        const auto link = root / "link.private";
        std::filesystem::create_symlink(path, link);
        rejects([&] { Pairing invalid(link); }, "Symlink trust file accepted");
        std::filesystem::remove(link);
#endif
        std::filesystem::remove(path);
        std::filesystem::remove(root);
        std::cout << "TV pairing: explicit approval, binding, deadlines, concurrency, persistence and fail-closed checks passed\n";
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n'; return 1;
    }
}
