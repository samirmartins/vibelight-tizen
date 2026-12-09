#pragma once

#include <regex>
#include <string>
#include <string_view>

namespace gateway {

// A log line as it may be written to disk: addresses, MAC addresses and long hexadecimal identifiers (tokens,
// fingerprints, device ids) are replaced, and line breaks become spaces so one call stays one line. Counters,
// versions, sizes and times stay readable.
inline std::string redactLogLine(std::string_view line)
{
    std::string text(line);
    for (auto& character : text) {
        if (character == '\r' || character == '\n') character = ' ';
    }
    static const std::regex mac(R"(\b[0-9A-Fa-f]{2}([:-])[0-9A-Fa-f]{2}(\1[0-9A-Fa-f]{2}){4}\b)");
    static const std::regex bracketed(R"(\[[0-9A-Fa-f:.%]+\](:[0-9]+)?)");
    static const std::regex ipv4(R"(\b[0-9]{1,3}(\.[0-9]{1,3}){3}(:[0-9]+)?\b)");
    static const std::regex compressed(R"([0-9A-Fa-f]*::[0-9A-Fa-f:]*(%[0-9A-Za-z]+)?)");
    static const std::regex full(R"(\b([0-9A-Fa-f]{1,4}:){7}[0-9A-Fa-f]{1,4}\b)");
    static const std::regex identifier(R"(\b[0-9A-Fa-f]{16,}\b)");
    text = std::regex_replace(text, mac, "[mac]");
    text = std::regex_replace(text, bracketed, "[address]");
    text = std::regex_replace(text, ipv4, "[address]");
    text = std::regex_replace(text, full, "[address]");
    text = std::regex_replace(text, compressed, "[address]");
    text = std::regex_replace(text, identifier, "[id]");
    return text;
}

} // namespace gateway
