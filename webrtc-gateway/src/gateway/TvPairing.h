#pragma once
#include "gateway/ClientAuthorization.h"
#include <chrono>
#include <cstdint>
#include <filesystem>
#include <map>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

namespace gateway {
class TvPairing {
public:
    using Clock = std::chrono::steady_clock;
    static constexpr auto EnrollmentDuration = std::chrono::minutes(15);
    struct Request { std::uint64_t client; std::string id, nonce, code; Clock::time_point deadline; };
    struct Credential { std::string deviceId, token; };
    explicit TvPairing(std::filesystem::path privatePath);
    void open(Clock::time_point now);
    void close();
    std::chrono::milliseconds remaining(Clock::time_point now) const;
    std::vector<std::string> devices() const;
    std::optional<Request> begin(std::uint64_t client, std::string_view nonce, Clock::time_point now);
    bool waiting(std::uint64_t client, std::string_view id, Clock::time_point now) const;
    bool active(std::uint64_t client, Clock::time_point now) const;
    std::optional<Credential> approve(std::uint64_t client, std::string_view id, Clock::time_point now);
    void cancel(std::uint64_t client);
    bool accepts(std::string_view deviceId, std::string_view token) const;
    void revoke(std::string_view deviceId);
private:
    void persist(const std::map<std::string, ClientAuthorization>& devices);
    std::filesystem::path path_;
    mutable std::mutex mutex_;
    std::map<std::string, ClientAuthorization> devices_;
    Clock::time_point window_{};
    std::optional<Request> pending_;
    bool granted_ = false;
    unsigned attempts_ = 0;
};
}
