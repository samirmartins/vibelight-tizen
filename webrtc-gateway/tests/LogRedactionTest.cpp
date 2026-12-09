#include "gateway/LogRedaction.h"

#include <iostream>
#include <stdexcept>
#include <string>

namespace {
void require(bool value, const std::string& message) {
    if (!value) throw std::runtime_error(message);
}
void same(const std::string& input, const std::string& expected) {
    const auto actual = gateway::redactLogLine(input);
    require(actual == expected, "redact(\"" + input + "\") = \"" + actual + "\", expected \"" + expected + "\"");
}
}

int main() {
    try {
        // The gateway's log lines carry addresses, MACs and identifiers that must never reach a file on disk.
        same("Sunshine detected: 192.168.3.172", "Sunshine detected: [address]");
        same("peer 10.0.0.5:47989 ready", "peer [address] ready");
        same("listening on [fd12:3456::10]:8000", "listening on [address]");
        same("listening on fe80::1%12 and ::1", "listening on [address] and [address]");
        same("MAC aa:bb:cc:dd:ee:ff found", "MAC [mac] found");
        same("MAC AA-BB-CC-DD-EE-FF found", "MAC [mac] found");
        same("token 0123456789abcdef0123456789abcdef", "token [id]");
        same("device 0123456789ABCDEF ok", "device [id] ok");
        // Ordinary numbers, versions, sizes and times stay readable.
        same("Moonlight video: 3600 frames, 1048576 bytes, last RTP=90000", "Moonlight video: 3600 frames, 1048576 bytes, last RTP=90000");
        same("Validated session settings: video=1920x1080@60, codec=h264, bitrate=30000 kbps", "Validated session settings: video=1920x1080@60, codec=h264, bitrate=30000 kbps");
        same("Sunshine app version: 2025.122.141614", "Sunshine app version: 2025.122.141614");
        same("at 12:30:45", "at 12:30:45");
        same("", "");
        // One line in, one line out: line breaks cannot forge entries.
        same("a\r\nb", "a  b");
    } catch (const std::exception& error) {
        std::cerr << "LogRedactionTest failed: " << error.what() << '\n';
        return 1;
    }
    std::cout << "LogRedactionTest passed\n";
    return 0;
}
