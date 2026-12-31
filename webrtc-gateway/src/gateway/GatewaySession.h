#pragma once

#include "session/StreamSettings.h"
#include <rtc/rtc.hpp>

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <deque>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <thread>
#include <vector>

namespace gateway {

class WebRtcMediaSender;
namespace moonlight {
class MoonlightInputBridge;
class MoonlightSession;
}

struct PendingCandidate {
    std::string candidate;
    std::string mid;
};

struct Session {
    std::string tvDeviceId; // Written/read under the server's client registry mutex.
    ~Session();

    void beginStream(std::uint64_t id, const StreamSettings& requested,
                     std::optional<int> appId, const std::string& title, bool resume);
    bool isCurrent(std::uint64_t id);
    bool waitForMediaTracks();
    void requestStreamingStop();

    // Hold teardownMutex through release and the subsequent lease/status updates.
    // Returns the stopped ID, or zero when the session was already idle.
    std::uint64_t releaseStream(const std::function<void()>& onStopping);

    std::shared_ptr<rtc::WebSocket> socket;
    std::uint64_t clientId = 0;
    std::atomic<bool> authorized = false;
    std::atomic<bool> pairingRequested = false;
    std::chrono::steady_clock::time_point authenticationDeadline =
        std::chrono::steady_clock::now() + std::chrono::seconds(10);
    std::shared_ptr<rtc::PeerConnection> peerConnection;
    std::shared_ptr<rtc::Track> videoTrack;
    std::shared_ptr<rtc::Track> audioTrack;
    std::shared_ptr<rtc::DataChannel> controlChannel;
    std::shared_ptr<rtc::DataChannel> gamepadChannel;
    std::shared_ptr<WebRtcMediaSender> mediaSender;
    std::shared_ptr<rtc::RtpPacketizationConfig> videoRtpConfiguration;
    std::shared_ptr<moonlight::MoonlightSession> moonlightSession;
    std::shared_ptr<moonlight::MoonlightInputBridge> inputBridge;
    std::uint32_t videoRtpStartTimestamp = 0;
    std::uint32_t audioRtpStartTimestamp = 0;
    std::uint64_t sessionId = 0;
    StreamSettings settings = defaultStreamSettings();
    std::optional<int> applicationId;
    std::string applicationTitle;      // Shown in the gateway window while streaming.
    std::int64_t streamStartedAt = 0;
    std::atomic<bool> streamingActive = false;

    std::mutex sendMutex;
    std::mutex candidateMutex;
    bool hasRemoteDescription = false;
    std::vector<PendingCandidate> pendingCandidates;

    std::mutex streamMutex;
    std::mutex teardownMutex;
    std::condition_variable streamCondition;
    std::deque<bool> pendingConnectionWarnings;
    // What the gateway learned about the media path, sent once to the TV for its diagnosis record.
    bool playoutDelayNegotiated = false;
    std::string networkPriority = "not-applied";
    bool mediaFactsPending = false;
    bool peerConnected = false;
    bool videoTrackOpen = false;
    bool audioTrackOpen = false;
    bool stopRequested = false;
    bool hostOperationActive = false;
    bool resumeOnly = false;
    std::atomic<bool> videoKeyframeRequested = false;
    std::atomic<std::uint64_t> keyframeRequestCount = 0;
    std::atomic<bool> malformedGamepadMessageReported = false;
    std::thread streamingThread;

private:
    void stopStreaming();
    void clearCandidates();
};

} // namespace gateway
