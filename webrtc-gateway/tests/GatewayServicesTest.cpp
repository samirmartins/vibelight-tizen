#include "gateway/ArtworkTransfer.h"
#include "gateway/ApplicationArtworkCache.h"
#include "gateway/ServiceIpcProtocol.h"
#include "gateway/ManagementIpcProtocol.h"

#include <algorithm>
#include <array>
#include <iostream>
#include <stdexcept>
#include <openssl/evp.h>

namespace {
using Json = nlohmann::json;
void require(bool value, const char* message) {
    if (!value) throw std::runtime_error(message);
}
template<class Callback> void rejects(Callback&& callback) {
    try { callback(); } catch (const std::exception&) { return; }
    throw std::runtime_error("Invalid service input was accepted");
}

void artwork() {
    // Legacy clients receive a single response, newer ones request chunks.
    const gateway::ApplicationArtwork image{true, "image/png", {1, 2, 3}};
    std::vector<Json> replies;
    const auto collect = [&](const Json& message) { replies.push_back(message); };
    gateway::sendApplicationArtwork({"7"}, image, collect);
    gateway::sendApplicationArtwork({"7", 42}, image, collect);
    gateway::sendApplicationArtwork({"7"}, {}, collect);
    gateway::sendApplicationArtwork({"7", 43}, {}, collect);
    require(replies.size() == 4, "Unexpected artwork response count");
    for (std::size_t i = 0; i < replies.size(); ++i) {
        const auto& reply = replies[i];
        require(reply.at("appId") == "7" && reply.at("available") == (i < 2)
                && reply.value("data", "") == (i < 2 ? "AQID" : "")
                && reply.value("mimeType", "") == (i < 2 ? "image/png" : ""), "Artwork payload changed");
        if (i % 2) {
            require(reply.at("requestId") == 42 + i / 2 && reply.at("last") == true,
                    "Lost the artwork request ID");
        } else {
            require(!reply.contains("requestId") && !reply.contains("last"), "Chunk sent to legacy client");
            require(reply.contains("data") == (i < 2) && reply.contains("mimeType") == (i < 2),
                    "Unexpected legacy artwork fields");
        }
    }
    for (const auto size : std::array<std::size_t, 6>{0, 1, gateway::ArtworkChunkBytes - 1,
            gateway::ArtworkChunkBytes, gateway::ArtworkChunkBytes + 1, 3 * gateway::ArtworkChunkBytes + 2}) {
        std::vector<std::uint8_t> original(size), restored;
        for (std::size_t i = 0; i < size; ++i) original[i] = static_cast<std::uint8_t>(i);
        std::size_t messages = 0, finalMessages = 0;
        gateway::sendArtworkChunks("7", 42, "image/png", original, [&](const Json& message) {
            require(message.at("version") == 1 && message.at("type") == "app-artwork"
                    && message.at("appId") == "7" && message.at("requestId") == 42
                    && message.at("mimeType") == "image/png", "Artwork identity changed");
            require(message.at("offset") == restored.size() && message.at("totalBytes") == size
                    && message.at("available") == !original.empty(), "Artwork chunk metadata changed");
            const auto encoded = message.at("data").get<std::string>();
            std::vector<unsigned char> decoded(3 * encoded.size() / 4 + 1);
            int count = 0;
            if (!encoded.empty()) {
                count = EVP_DecodeBlock(decoded.data(),
                    reinterpret_cast<const unsigned char*>(encoded.data()), encoded.size());
                require(count >= 0, "Artwork is not valid base64");
                if (encoded.back() == '=') --count;
                if (encoded.size() > 1 && encoded[encoded.size() - 2] == '=') --count;
            }
            require(static_cast<std::size_t>(count) <= gateway::ArtworkChunkBytes,
                    "Artwork exceeded the bounded control-message payload");
            restored.insert(restored.end(), decoded.begin(), decoded.begin() + count);
            require(message.at("last") == (restored.size() == size), "Incorrect final artwork chunk");
            ++messages;
            if (message.at("last").get<bool>()) ++finalMessages;
        });
        require(restored == original && messages > 0 && finalMessages == 1,
                "Artwork bytes or empty/unavailable result changed");
    }
    int emitted = 0;
    const auto emit = [&](const Json&) { ++emitted; };
    rejects([&] { gateway::sendArtworkChunks("", 42, "image/png", {}, emit); });
    rejects([&] { gateway::sendArtworkChunks("7", 0, "image/png", {}, emit); });
    rejects([&] { gateway::sendArtworkChunks("7", 42, std::string(129, 'x'), {}, emit); });
    rejects([&] { gateway::sendArtworkChunks("7", 42, "image/png",
        std::vector<std::uint8_t>(gateway::MaxArtworkBytes + 1), emit); });
    require(emitted == 0, "Rejected artwork emitted a partial transfer");

    gateway::ApplicationArtworkCache cache;
    require(!cache.find("host-a", "7"), "Missing artwork was reported as cached");
    cache.store("host-a", "7", {true, "image/png", {1, 2, 3}});
    cache.store("host-b", "7", {true, "image/jpeg", {4, 5}});
    auto copy = cache.find("host-a", "7");
    require(copy && copy->available && copy->mimeType == "image/png"
            && copy->bytes == std::vector<std::uint8_t>{1, 2, 3}, "Cached artwork changed");
    copy->bytes[0] = 9;
    require(cache.find("host-a", "7")->bytes.front() == 1
            && cache.find("host-b", "7")->bytes == std::vector<std::uint8_t>{4, 5}
            && !cache.find("host-a", "8"), "Artwork cache leaked mutable data or crossed host/app IDs");
    cache.store("host-a", "7", {false, {}, {}});
    require(cache.find("host-a", "7") && !cache.find("host-a", "7")->available,
            "Unavailable artwork could not replace a cached image");
}

void serviceProtocol() {
    namespace ipc = gateway::serviceipc;
    require(ipc::parseRequest(R"({"version":1,"type":"status"})") == ipc::RequestType::Status,
            "Status request was rejected");
    for (const auto* payload : {"{", "[]", R"({"type":"status"})",
            R"({"version":2,"type":"status"})", R"({"version":1,"type":"quit"})"}) {
        rejects([&] { (void)ipc::parseRequest(payload); });
    }
    const auto empty = Json::parse(ipc::makeStatusResponse({}));
    require(empty.size() == 3 && empty.at("serviceRunning") == true,
            "Absent service observations were fabricated");
    ipc::StatusSnapshot status;
    status.serviceRunning = false; status.sunshineConnected = false; status.sunshinePaired = false;
    status.sunshineHost = "host.example"; status.runningApplicationId = "7";
    status.runningApplicationName = "Fixture game"; status.sessionActive = false;
    status.connectedTvClients = 0;
    const auto result = Json::parse(ipc::makeStatusResponse(status));
    require(result.at("serviceRunning") == false && result.at("sunshineConnected") == false
            && result.at("sunshinePaired") == false && result.at("sessionActive") == false
            && result.at("connectedTvClients") == 0 && result.at("sunshineHost") == "host.example"
            && result.at("runningApplicationId") == "7"
            && result.at("runningApplicationName") == "Fixture game", "False/zero service observations were lost");
    const auto error = Json::parse(ipc::makeErrorResponse("fixture", "Fixture error"));
    require(error.at("version") == 1 && error.at("type") == "error"
            && error.at("code") == "fixture" && error.at("message") == "Fixture error",
            "Service error response changed");
}

void managementProtocol() {
    namespace ipc = gateway::managementipc;
    for (const auto type : {ipc::CommandType::SetHost, ipc::CommandType::Test,
            ipc::CommandType::Pair, ipc::CommandType::PairStatus, ipc::CommandType::Unpair}) {
        const ipc::Command request{type, type == ipc::CommandType::SetHost ? "host.example" : ""};
        const auto accepted = ipc::parseCommand(ipc::makeCommand(request));
        require(accepted.type == type && accepted.host == request.host, "Management command round trip failed");
        ipc::Result response{false, "fixture", "Fixture failure"};
        if (type == ipc::CommandType::Pair) response.pin = "1234"; // Synthetic test PIN only.
        const auto encoded = ipc::makeResult(type, response);
        const auto decoded = ipc::parseResult(encoded, type);
        require(!decoded.ok && decoded.code == response.code && decoded.message == response.message
                && decoded.pin == response.pin, "Management result round trip failed");
        rejects([&] { (void)ipc::parseResult(encoded, type == ipc::CommandType::Test
            ? ipc::CommandType::Pair : ipc::CommandType::Test); });
    }
    for (const auto* payload : {"{", "[]", R"({"version":2,"type":"test"})",
            R"({"version":1,"type":"set-host"})", R"({"version":1,"type":"set-host","host":3})",
            R"({"version":1,"type":"test","extra":true})"}) {
        rejects([&] { (void)ipc::parseCommand(payload); });
    }
    rejects([&] { (void)ipc::parseCommand(std::string(ipc::MaximumMessageBytes + 1, 'x')); });
    rejects([&] { (void)ipc::parseResult(std::string(ipc::MaximumMessageBytes + 1, 'x'), ipc::CommandType::Test); });
    rejects([&] { (void)ipc::parseResult(R"({"version":1,"type":"result","command":"test","ok":"false","code":"x","message":"x"})", ipc::CommandType::Test); });
    rejects([&] { (void)ipc::parseResult(R"({"version":1,"type":"result","command":"pair","ok":true,"code":"x","message":"x","pin":"1"})", ipc::CommandType::Pair); });
}
}

int main() {
    try {
        artwork(); serviceProtocol(); managementProtocol();
        std::cout << "Artwork transfer/cache and local service/management protocols passed\n";
    } catch (const std::exception& error) { std::cerr << error.what() << '\n'; return 1; }
}
