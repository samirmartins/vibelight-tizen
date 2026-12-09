#pragma once

#include "media/MediaSender.h"
#include "session/StreamSettings.h"

#include <Limelight.h>

#include <atomic>
#include <chrono>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

namespace gateway {

struct MoonlightVideoDiagnostics {
    int frameNumber;
    int frameType;
    std::uint32_t rtpTimestamp;
    std::uint64_t presentationTimeUs;
    std::uint64_t receiveTimeUs;
    std::uint64_t enqueueTimeUs;
    std::size_t bytes;
    bool hdrActive;
    int colorSpace;
    bool main10Verified;
    std::optional<int> bitDepthLuma;
    std::optional<int> bitDepthChroma;
    std::optional<int> chromaFormatIdc;
};

class MoonlightMediaBridge {
public:
    using Logger = std::function<void(const std::string&)>;
    using ValidationFailureHandler = std::function<void(const std::string&)>;

    MoonlightMediaBridge(MediaSender& sender,
                         StreamSettings settings,
                         Logger logger,
                         ValidationFailureHandler validationFailureHandler = {});
    ~MoonlightMediaBridge();

    MoonlightMediaBridge(const MoonlightMediaBridge&) = delete;
    MoonlightMediaBridge& operator=(const MoonlightMediaBridge&) = delete;

    DECODER_RENDERER_CALLBACKS* videoCallbacks();
    AUDIO_RENDERER_CALLBACKS* audioCallbacks();

    using KeyframeRequester = std::function<void()>;
    using Clock = std::function<std::chrono::steady_clock::time_point()>;
    // Set once, before Moonlight starts delivering frames. Without a requester a
    // WebRTC keyframe request has nothing to ask and changes no state.
    void setKeyframeRequester(KeyframeRequester requester, Clock clock = {});
    // Asks the host for an IDR at once, from the receiving thread. A repeat inside
    // KeyframeRearmWindow is the same loss event; later ones ask a stalled host again.
    void onWebRtcKeyframeRequest();
    // True from a keyframe request until an IDR is forwarded.
    [[nodiscard]] bool hasPendingIdrRequest() const;
    static constexpr std::chrono::milliseconds KeyframeRearmWindow{500};
    [[nodiscard]] std::optional<MoonlightVideoDiagnostics> lastVideoFrame() const;
    // Sunshine's per-frame host processing time since the last call (frames without one are not counted), for the
    // TV's diagnosis. Taking it starts a new window.
    struct HostProcessingWindow {
        std::uint32_t frames = 0;
        double meanMs = 0;
        double maxMs = 0;
    };
    HostProcessingWindow takeHostProcessing();

private:
    static int videoSetupCallback(int videoFormat,
                                  int width,
                                  int height,
                                  int redrawRate,
                                  void* context,
                                  int drFlags);
    static void videoStartCallback();
    static void videoStopCallback();
    static void videoCleanupCallback();
    static int videoSubmitCallback(PDECODE_UNIT decodeUnit);

    static int audioInitCallback(int audioConfiguration,
                                 const POPUS_MULTISTREAM_CONFIGURATION opusConfig,
                                 void* context,
                                 int arFlags);
    static void audioStartCallback();
    static void audioStopCallback();
    static void audioCleanupCallback();
    static void audioSubmitCallback(char* sampleData, int sampleLength);

    int setupVideo(int videoFormat, int width, int height, int redrawRate, int drFlags);
    int submitVideo(PDECODE_UNIT decodeUnit);
    int setupAudio(const POPUS_MULTISTREAM_CONFIGURATION opusConfig, int arFlags);
    void submitAudio(char* sampleData, int sampleLength);
    std::optional<VideoAccessUnit> flattenDecodeUnit(PDECODE_UNIT decodeUnit);
    void failHdrValidation(const std::string& message);
    void log(const std::string& message);

    static std::atomic<MoonlightMediaBridge*> activeVideoBridge_;
    static std::atomic<MoonlightMediaBridge*> activeAudioBridge_;

    MediaSender& sender_;
    StreamSettings settings_;
    Logger logger_;
    ValidationFailureHandler validationFailureHandler_;
    DECODER_RENDERER_CALLBACKS videoCallbacks_{};
    AUDIO_RENDERER_CALLBACKS audioCallbacks_{};

    std::atomic<bool> videoConfigured_ = false;
    std::atomic<bool> videoStarted_ = false;
    std::atomic<bool> audioConfigured_ = false;
    std::atomic<bool> audioStarted_ = false;
    KeyframeRequester keyframeRequester_;
    Clock clock_;
    std::atomic<bool> moonlightIdrRequested_ = false;
    std::atomic<std::uint32_t> hostProcessingFrames_ = 0;
    std::atomic<std::uint64_t> hostProcessingTenths_ = 0;
    std::atomic<std::uint32_t> hostProcessingMaxTenths_ = 0;
    std::atomic<std::int64_t> keyframeRequestedAtNs_ = 0;
    std::atomic<int> audioSamplesPerFrame_ = 0;
    std::atomic<std::uint32_t> audioRtpTimestamp_ = 0;
    std::atomic<std::uint64_t> videoFrames_ = 0;
    std::atomic<std::uint64_t> videoBytes_ = 0;
    std::atomic<std::uint64_t> audioPackets_ = 0;
    std::atomic<std::uint64_t> audioBytes_ = 0;
    std::atomic<bool> firstVideoFrameLogged_ = false;
    std::atomic<bool> observedHdrActive_ = false;
    std::atomic<bool> observedRec2020_ = false;
    std::atomic<bool> main10Verified_ = false;
    // Header inspection is owned by the video forwarding thread; absent is unverified.
    std::optional<bool> hdrColorMatches_;
    std::atomic<bool> hdrValidationComplete_ = false;
    std::atomic<bool> hdrValidationFailed_ = false;
    std::atomic<int> bitDepthLuma_ = 0;
    std::atomic<int> bitDepthChroma_ = 0;
    std::atomic<int> chromaFormatIdc_ = -1;

    mutable std::mutex diagnosticsMutex_;
    std::optional<MoonlightVideoDiagnostics> lastVideoFrame_;
    std::chrono::steady_clock::time_point nextVideoLog_{};
    std::chrono::steady_clock::time_point nextAudioLog_{};
    std::chrono::steady_clock::time_point hdrValidationDeadline_{};
    std::mutex logMutex_;
};

} // namespace gateway
