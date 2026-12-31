#include "gateway/GatewaySession.h"
#include "moonlight/input/MoonlightInputBridge.h"

#include <utility>

namespace gateway {

Session::~Session()
{
    if (inputBridge) {
        inputBridge->shutdown();
    }
    stopStreaming();
}

void Session::requestStreamingStop()
{
    {
        const std::lock_guard lock(streamMutex);
        stopRequested = true;
    }
    streamCondition.notify_all();
}

void Session::stopStreaming()
{
    requestStreamingStop();
    if (streamingThread.joinable()) {
        streamingThread.join();
    }
}

bool Session::isCurrent(std::uint64_t id)
{
    const std::lock_guard lock(streamMutex);
    return authorized.load() && sessionId == id && id != 0;
}

void Session::clearCandidates()
{
    const std::lock_guard lock(candidateMutex);
    hasRemoteDescription = false;
    pendingCandidates.clear();
}

void Session::beginStream(std::uint64_t id, const StreamSettings& requested,
                          std::optional<int> appId, const std::string& title, bool resume)
{
    {
        const std::lock_guard lock(streamMutex);
        sessionId = id;
        settings = requested;
        applicationId = appId;
        applicationTitle = title;
        resumeOnly = resume;
        peerConnected = false;
        videoTrackOpen = false;
        audioTrackOpen = false;
        stopRequested = false;
        streamingActive = false;
    }
    clearCandidates();
    videoKeyframeRequested.store(false);
    keyframeRequestCount.store(0);
    malformedGamepadMessageReported.store(false);
}

bool Session::waitForMediaTracks()
{
    std::unique_lock lock(streamMutex);
    const bool ready = streamCondition.wait_for(lock, std::chrono::seconds(15), [this] {
        return stopRequested
            || (peerConnected && videoTrackOpen && audioTrackOpen);
    });
    if (!ready) {
        stopRequested = true;
    }
    return ready && !stopRequested;
}

std::uint64_t Session::releaseStream(const std::function<void()>& onStopping)
{
    std::uint64_t id;
    std::shared_ptr<moonlight::MoonlightInputBridge> input;
    std::shared_ptr<rtc::PeerConnection> peer;
    {
        const std::lock_guard lock(streamMutex);
        id = sessionId;
        if (!id) return 0;
        input = inputBridge;
        peer = peerConnection;
    }

    onStopping();
    if (input) {
        input->onTransportClosed();
    }
    stopStreaming();
    if (peer) {
        peer->close();
    }

    // Destroying a track waits for the RTC thread, which may be inside its onClosed callback,
    // and that callback takes streamMutex (isCurrent). The objects are therefore moved
    // out under the lock and destroyed only after it is released.
    std::shared_ptr<rtc::PeerConnection> releasedPeer;
    std::shared_ptr<rtc::Track> releasedVideo, releasedAudio;
    std::shared_ptr<rtc::DataChannel> releasedControl, releasedGamepad;
    std::shared_ptr<WebRtcMediaSender> releasedSender;
    std::shared_ptr<moonlight::MoonlightSession> releasedMoonlight;
    {
        const std::lock_guard lock(streamMutex);
        sessionId = 0;
        releasedPeer = std::move(peerConnection);
        releasedVideo = std::move(videoTrack);
        releasedAudio = std::move(audioTrack);
        releasedControl = std::move(controlChannel);
        releasedGamepad = std::move(gamepadChannel);
        releasedSender = std::move(mediaSender);
        releasedMoonlight = std::move(moonlightSession);
        inputBridge.reset();
        applicationId.reset();
        peerConnected = false;
        videoTrackOpen = false;
        audioTrackOpen = false;
        streamingActive = false;
    }
    releasedSender.reset();
    releasedVideo.reset();
    releasedAudio.reset();
    releasedControl.reset();
    releasedGamepad.reset();
    releasedPeer.reset();
    releasedMoonlight.reset();
    peer.reset();
    input.reset();
    clearCandidates();
    return id;
}

} // namespace gateway
