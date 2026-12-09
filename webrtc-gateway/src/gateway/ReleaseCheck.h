#pragma once

#include <nlohmann/json.hpp>

#include <optional>
#include <string>

namespace gateway {

// The opt-in check for a newer release of this product, with the same rules as the TV's release notice
// (client/gateway/src/release-update.mjs): a strictly greater stable release of this repository whose own assets
// include this product's PC gateway. Only public release metadata is read; nothing is downloaded.
struct ReleaseIdentity {
    std::string installed;  // e.g. 0.1.0
    std::string repository; // owner/name
    std::string label;      // the candidate label in the file names
};

std::string releaseEndpoint(const ReleaseIdentity& identity);
std::optional<std::string> newerRelease(const ReleaseIdentity& identity, const nlohmann::json& latest);

} // namespace gateway
