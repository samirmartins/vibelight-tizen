#pragma once

#include "H264AnnexBReader.h"
#include "OpusFileReader.h"
#include "moonlight/control/MoonlightSession.h"
#include "platform/StreamingProcessPolicy.h"

#include <cstdint>
#include <functional>
#include <memory>

namespace gateway {

struct Session;
class SessionMessages;

class SessionMedia {
public:
    using Options = std::function<moonlight::MoonlightSessionOptions()>;

    SessionMedia(SessionMessages& messages, moonlight::MoonlightIdentity* identity, Options options);
    void loadSamples();
    void start(const std::shared_ptr<Session>& session, std::uint64_t sessionId);

private:
    void streamMoonlightMedia(const std::shared_ptr<Session>& session);
    void streamTestMedia(Session& session);

    SessionMessages& messages_;
    moonlight::MoonlightIdentity* const identity_;
    const Options options_;
    std::unique_ptr<platform::ProcessPolicyApi> processPolicyApi_;
    platform::StreamingProcessPolicy streamingPolicy_;
    std::unique_ptr<::moonlight::H264AnnexBReader> videoSource_;
    std::unique_ptr<::moonlight::OpusFileReader> audioSource_;
};

} // namespace gateway
