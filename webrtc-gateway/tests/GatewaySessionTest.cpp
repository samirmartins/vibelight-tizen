#include "gateway/GatewaySession.h"

#include <atomic>
#include <stdexcept>
#include <thread>

namespace {

void check(bool value, const char* reason)
{
    if (!value) throw std::runtime_error(reason);
}

} // namespace

int main()
{
    gateway::Session session;
    const auto settings = gateway::defaultStreamSettings();
    session.beginStream(1, settings, 7, "First", false);
    check(!session.isCurrent(1), "unauthorized session accepted");
    session.authorized = true;
    check(session.isCurrent(1), "missing active session");
    session.pendingCandidates.push_back({"candidate", "0"});
    session.hasRemoteDescription = true;
    session.videoKeyframeRequested = true;
    session.keyframeRequestCount = 2;
    session.malformedGamepadMessageReported = true;

    // No tracks will open. A stop must wake the worker before resources are reclaimed.
    std::atomic<bool> ready{true};
    session.streamingThread = std::thread([&] { ready = session.waitForMediaTracks(); });
    int notifications = 0;
    const auto stop = [&] {
        const std::lock_guard lock(session.teardownMutex);
        return session.releaseStream([&] {
            check(session.isCurrent(1), "premature release");
            ++notifications;
        });
    };
    std::uint64_t first = 0;
    std::thread concurrent([&] { first = stop(); });
    const auto second = stop();
    concurrent.join();
    check(first + second == 1 && notifications == 1, "duplicate teardown");
    check(!ready && !session.streamingThread.joinable(), "media worker left running");
    check(!session.isCurrent(1) && !session.isCurrent(0), "closed session still active");
    check(!session.hasRemoteDescription && session.pendingCandidates.empty(), "stale ICE state");
    check(!session.applicationId && !session.streamingActive, "application still running");

    session.beginStream(2, settings, 8, "Next", true);
    check(!session.isCurrent(1) && session.isCurrent(2), "old session revived");
    check(session.resumeOnly && session.applicationId == 8, "lost resume settings");
    check(!session.videoKeyframeRequested && !session.keyframeRequestCount &&
          !session.malformedGamepadMessageReported, "old input or video state");
    session.peerConnected = session.videoTrackOpen = session.audioTrackOpen = true;
    check(session.waitForMediaTracks(), "replacement tracks not ready");
    check(session.releaseStream([] {}) == 2, "replacement session did not stop");
}
