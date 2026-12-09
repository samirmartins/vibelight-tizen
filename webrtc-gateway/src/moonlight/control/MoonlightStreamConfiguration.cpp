#include "moonlight/control/MoonlightSession.h"
#include "moonlight/MoonlightVideoProfile.h"

#include <stdexcept>
#include <openssl/rand.h>

namespace gateway::moonlight {

STREAM_CONFIGURATION MoonlightSession::createStreamConfiguration(
    const StreamSettings& settings)
{
    const auto profile = moonlightVideoProfile(settings);

    STREAM_CONFIGURATION configuration;
    LiInitializeStreamConfiguration(&configuration);
    configuration.width = settings.width;
    configuration.height = settings.height;
    configuration.fps = settings.fps;
    configuration.bitrate = settings.bitrateKbps;
    configuration.packetSize = 1392;
    configuration.streamingRemotely = STREAM_CFG_LOCAL;
    configuration.audioConfiguration = settings.audioChannels == 6 ? AUDIO_CONFIGURATION_51_SURROUND
        : settings.audioChannels == 8 ? AUDIO_CONFIGURATION_71_SURROUND : AUDIO_CONFIGURATION_STEREO;
    configuration.supportedVideoFormats = profile.videoFormat;
    configuration.clientRefreshRateX100 = settings.refreshRateX100 > 0
        ? settings.refreshRateX100
        : settings.fps * 100;
    configuration.colorSpace = profile.colorSpace;
    configuration.colorRange = profile.colorRange;
    configuration.encryptionFlags = ENCFLG_ALL;

    if (RAND_bytes(
            reinterpret_cast<unsigned char*>(configuration.remoteInputAesKey),
            sizeof(configuration.remoteInputAesKey))
            != 1
        || RAND_bytes(
               reinterpret_cast<unsigned char*>(configuration.remoteInputAesIv), 4)
            != 1) {
        throw std::runtime_error("OpenSSL failed to generate Moonlight session keys");
    }
    return configuration;
}

} // namespace gateway::moonlight
