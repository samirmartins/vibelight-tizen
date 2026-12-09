#pragma once

#include <cstring>

namespace gateway {

// SRTP protection profiles the gateway offers in the DTLS handshake. libdatachannel 0.24.5 asks OpenSSL for
// "SRTP_AEAD_AES_256_GCM:SRTP_AEAD_AES_128_GCM:SRTP_AES128_CM_SHA1_80" (src/impl/dtlstransport.cpp). The TV answers
// the offer, so it is the DTLS client and the gateway, as server, picks by its own order. AES-128-GCM first gives the
// TV 10 AES rounds per block to decrypt instead of 14, in the same AEAD class (release 0.1.2, CPU study A2). Any other
// list, including the library's fallback, is passed on unchanged.
inline const char* preferredSrtpProfiles(const char* requested)
{
    static constexpr const char* pinned =
        "SRTP_AEAD_AES_256_GCM:SRTP_AEAD_AES_128_GCM:SRTP_AES128_CM_SHA1_80";
    static constexpr const char* aes128First =
        "SRTP_AEAD_AES_128_GCM:SRTP_AEAD_AES_256_GCM:SRTP_AES128_CM_SHA1_80";
    return requested && std::strcmp(requested, pinned) == 0 ? aes128First : requested;
}

} // namespace gateway
