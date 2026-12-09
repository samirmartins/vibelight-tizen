// Link-time interception of OpenSSL's SSL_set_tlsext_use_srtp (-Wl,--wrap=SSL_set_tlsext_use_srtp), so the gateway can
// offer AES-128-GCM before AES-256-GCM without editing the vendored libdatachannel. Only the order of the profile list
// changes (webrtc/SrtpProfiles.h); the real function does the rest.
#include "webrtc/SrtpProfiles.h"

#include <openssl/ssl.h>

extern "C" {
int __real_SSL_set_tlsext_use_srtp(SSL* ssl, const char* profiles);

int __wrap_SSL_set_tlsext_use_srtp(SSL* ssl, const char* profiles)
{
    return __real_SSL_set_tlsext_use_srtp(ssl, gateway::preferredSrtpProfiles(profiles));
}
}
