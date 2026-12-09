#include "gateway/TvPairing.h"
#include "gateway/PrivateRuntimeFile.h"
#include <nlohmann/json.hpp>
#include <openssl/rand.h>
#include <array>
#include <stdexcept>

namespace gateway {
namespace {
bool hex32(std::string_view text) {
    return text.size() == 32 && text.find_first_not_of("0123456789abcdef") == std::string_view::npos;
}
std::string randomHex(std::size_t size) {
    std::array<unsigned char, 32> bytes{};
    if (size > bytes.size() || RAND_priv_bytes(bytes.data(), static_cast<int>(size)) != 1)
        throw std::runtime_error("Unable to generate a TV pairing credential");
    constexpr char hex[] = "0123456789abcdef";
    std::string result;
    for (std::size_t i = 0; i < size; ++i) { result += hex[bytes[i] >> 4]; result += hex[bytes[i] & 15]; }
    return result;
}
}
TvPairing::TvPairing(std::filesystem::path path) : path_(std::move(path)) {
    if (path_.empty()) throw std::invalid_argument("A private TV trust path is required");
    const auto data = readPrivateRuntimeFile(path_);
    if (!data) return;
    try {
        if (data->size() > 16384) throw std::runtime_error("Oversized trust store");
        const auto root = nlohmann::json::parse(*data);
        if (!root.is_object() || root.size() != 2 || root.at("version") != 1 ||
            !root.at("devices").is_array() || root.at("devices").size() > 16) throw std::runtime_error("Invalid store");
        for (const auto& device : root.at("devices")) {
            const auto id = device.at("id").get<std::string>();
            if (!device.is_object() || device.size() != 2 || !hex32(id) ||
                !devices_.emplace(id, ClientAuthorization::fromDigest(device.at("digest").get<std::string>())).second)
                throw std::runtime_error("Invalid device");
        }
    } catch (...) { throw std::runtime_error("Invalid private TV trust store; no authorization was loaded"); }
}
void TvPairing::open(Clock::time_point now) {
    const std::lock_guard lock(mutex_);
    window_ = now + EnrollmentDuration;
    pending_.reset(); granted_ = false; attempts_ = 0;
}
void TvPairing::close(){const std::lock_guard lock(mutex_);window_=Clock::time_point{};pending_.reset();}
std::chrono::milliseconds TvPairing::remaining(Clock::time_point now) const {
    const std::lock_guard lock(mutex_);
    return now<window_?std::chrono::duration_cast<std::chrono::milliseconds>(window_-now):std::chrono::milliseconds(0);
}
std::vector<std::string> TvPairing::devices()const{const std::lock_guard lock(mutex_);std::vector<std::string> result;
    for(const auto& [id,authorization]:devices_)result.push_back(id);return result;}
std::optional<TvPairing::Request> TvPairing::begin(std::uint64_t client, std::string_view nonce, Clock::time_point now) {
    const std::lock_guard lock(mutex_);
    if (!client || !hex32(nonce) || now >= window_ || devices_.size() >= 16 || attempts_ >= 8) return {};
    if (pending_ && now < pending_->deadline) return {};
    const auto id = randomHex(16);
    pending_ = Request{client, id, std::string(nonce), id.substr(0,4) + "-" + id.substr(4,4), window_};
    granted_ = false; ++attempts_;
    return pending_;
}
bool TvPairing::waiting(std::uint64_t client, std::string_view id, Clock::time_point now) const {
    const std::lock_guard lock(mutex_);
    return pending_ && pending_->client == client && pending_->id == id && !granted_ && now < pending_->deadline;
}
bool TvPairing::active(std::uint64_t client, Clock::time_point now) const {
    const std::lock_guard lock(mutex_);
    return pending_ && pending_->client == client && now < pending_->deadline;
}
std::optional<TvPairing::Credential> TvPairing::approve(std::uint64_t client, std::string_view id, Clock::time_point now) {
    const std::lock_guard lock(mutex_);
    if (!pending_ || pending_->client != client || pending_->id != id || granted_ ||
        now >= pending_->deadline || now >= window_ || devices_.size() >= 16) return {};
    Credential result{randomHex(16), randomHex(32)};
    auto next = devices_;
    if (!next.emplace(result.deviceId, ClientAuthorization(result.token)).second)
        throw std::runtime_error("Duplicate TV identity");
    persist(next); // Commit to private storage before sending anything to the TV.
    devices_ = std::move(next);
    granted_ = true;
    pending_->deadline = now + std::chrono::seconds(10);
    // Keep enrollment open until its original deadline or an explicit close.
    return result;
}
void TvPairing::cancel(std::uint64_t client) {
    const std::lock_guard lock(mutex_);
    if (pending_ && pending_->client == client) pending_.reset();
}
bool TvPairing::accepts(std::string_view id, std::string_view token) const {
    const std::lock_guard lock(mutex_);
    const auto device = devices_.find(std::string(id));
    return device != devices_.end() && device->second.accepts(token);
}
void TvPairing::revoke(std::string_view id) {
    const std::lock_guard lock(mutex_);
    if(!hex32(id)||!devices_.contains(std::string(id)))throw std::invalid_argument("Select an authorized TV to revoke");
    auto next = devices_;
    next.erase(std::string(id));
    persist(next); devices_ = std::move(next);
}
void TvPairing::persist(const std::map<std::string, ClientAuthorization>& devices) {
    auto list = nlohmann::json::array();
    for (const auto& [id, authorization] : devices)
        list.push_back({{"id", id}, {"digest", authorization.digestHex()}});
    writePrivateRuntimeFile(path_, nlohmann::json{{"version", 1}, {"devices", list}}.dump());
}
}
