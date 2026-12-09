#include "webrtc/SrtpProfiles.h"

#include <cstring>
#include <iostream>
#include <stdexcept>
#include <string>

namespace {
void require(bool value, const char* message) {
    if (!value) throw std::runtime_error(message);
}
}

int main() {
    using gateway::preferredSrtpProfiles;
    try {
        // libdatachannel 0.24.5 asks OpenSSL for these, AES-256-GCM first; as DTLS server the gateway's order decides.
        const char* pinned = "SRTP_AEAD_AES_256_GCM:SRTP_AEAD_AES_128_GCM:SRTP_AES128_CM_SHA1_80";
        require(std::string(preferredSrtpProfiles(pinned)) ==
                    "SRTP_AEAD_AES_128_GCM:SRTP_AEAD_AES_256_GCM:SRTP_AES128_CM_SHA1_80",
                "AES-128-GCM must come first, with the same three profiles");
        // Anything else (the plain fallback, a future library order, nothing) passes unchanged.
        const char* fallback = "SRTP_AES128_CM_SHA1_80";
        require(preferredSrtpProfiles(fallback) == fallback, "The fallback profile must pass unchanged");
        const char* other = "SRTP_AEAD_AES_256_GCM:SRTP_AES128_CM_SHA1_80";
        require(preferredSrtpProfiles(other) == other, "An unknown list must pass unchanged");
        require(preferredSrtpProfiles(nullptr) == nullptr, "No list stays no list");
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
    std::cout << "SrtpProfiles passed\n";
    return 0;
}
