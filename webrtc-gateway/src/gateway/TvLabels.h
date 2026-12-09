#pragma once

#include <cstdint>
#include <filesystem>
#include <map>
#include <mutex>
#include <string>
#include <string_view>

namespace gateway {

// The name the user gives each authorized TV and when it was paired and last seen. It lives beside the TV trust
// store, never inside it: losing it loses only labels, never an authorization.
struct TvLabel {
    std::string name;
    std::int64_t pairedAt = 0; // Unix seconds, 0 when the TV was paired before labels existed
    std::int64_t lastSeen = 0;
    bool operator==(const TvLabel&) const = default;
};

class TvLabels {
public:
    explicit TvLabels(std::filesystem::path file);
    std::map<std::string, TvLabel> all() const;
    void rename(std::string_view id, std::string_view name);
    void paired(std::string_view id, std::int64_t now);
    // A connection from the TV. Written at most once a minute per TV; returns whether it was written.
    bool seen(std::string_view id, std::int64_t now);
    void forget(std::string_view id);
    // 1 to 32 bytes of UTF-8 after trimming, without control characters.
    static std::string validName(std::string_view name);

private:
    void persist();
    std::filesystem::path file_;
    mutable std::mutex mutex_;
    std::map<std::string, TvLabel> labels_;
};

} // namespace gateway
