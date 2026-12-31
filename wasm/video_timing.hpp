#pragma once

#include <atomic>
#include <cmath>
#include <algorithm>
#include <cstdint>

namespace mlvideo {
struct PositionSample {
  int64_t positionUs = -1;
  uint64_t atMs = 0;
};

// Atomic payloads avoid C++ data races; a sequence prevents mixing generations.
// Bounded readers/writers skip a contended sample instead of delaying playback.
class PositionClock {
  std::atomic<uint32_t> sequence_{0};
  std::atomic<int64_t> position_{-1};
  std::atomic<uint64_t> at_{0};
public:
  bool Store(int64_t position, uint64_t at) {
    auto sequence = sequence_.load();
    if ((sequence & 1) || !sequence_.compare_exchange_strong(sequence, sequence + 1)) return false;
    position_.store(position);
    at_.store(at);
    sequence_.store(sequence + 2);
    return true;
  }
  PositionSample Read() const {
    for (int attempt = 0; attempt < 3; ++attempt) {
      const auto before = sequence_.load();
      if (before & 1) continue;
      PositionSample sample{position_.load(), at_.load()};
      if (before == sequence_.load()) return sample;
    }
    return {};
  }
};

// Decoder thread only. Learn the reporting interval from advancing positions
// while packets keep arriving. A silent clock cannot establish a baseline.
class PresentationStallDetector {
  static constexpr uint32_t kFloorMs = 1500;
  static constexpr uint32_t kHealthyGapMultiple = 4;
  static constexpr uint32_t kMinAppends = 30;
  static constexpr uint32_t kRecoveryCooldownMs = 3000;

  int64_t lastPositionUs_ = -1;
  uint32_t lastAppendMs_ = 0;
  uint32_t lastChangeMs_ = 0;
  uint32_t appends_ = 0;
  uint32_t maxHealthyGapMs_ = 0;
  uint32_t lastRecoveryMs_ = 0;
  bool advanced_ = false;
  bool stalled_ = false;

public:
  bool Note(int64_t positionUs, uint32_t nowMs) {
    if (positionUs < 0) return false;

    // A break in submissions is not time spent presenting accepted packets.
    const bool interrupted = nowMs - lastAppendMs_ >= kFloorMs;
    lastAppendMs_ = nowMs;
    if (interrupted || positionUs != lastPositionUs_) {
      if (!interrupted && lastPositionUs_ >= 0 && positionUs > lastPositionUs_) {
        // Ignore startup and the interval ending a detected freeze. Otherwise
        // one recovery raises the threshold for the rest of the session.
        if (advanced_ && !stalled_) {
          maxHealthyGapMs_ = std::max(maxHealthyGapMs_, nowMs - lastChangeMs_);
        }
        advanced_ = true;
      }
      lastPositionUs_ = positionUs;
      lastChangeMs_ = nowMs;
      appends_ = 0;
      stalled_ = false;
      return false;
    }

    if (++appends_ < kMinAppends || !maxHealthyGapMs_) return false;
    const uint32_t elapsed = nowMs - lastChangeMs_;
    // Slow clocks need several full reporting intervals before recovery.
    if (elapsed < kFloorMs || elapsed / kHealthyGapMultiple < maxHealthyGapMs_) return false;
    stalled_ = true;
    if (nowMs - lastRecoveryMs_ < kRecoveryCooldownMs) return false;

    lastRecoveryMs_ = nowMs;
    appends_ = 0;
    return true;
  }
};

class CalibrationRetry {
  unsigned valid_ = 0;
  bool attempted_ = false;
public:
  void Reset() { valid_ = 0; attempted_ = false; }
  bool Ready(int samples, double filtered, double raw) {
    if (samples < 1800) return false;
    const bool valid = std::isfinite(filtered) && filtered >= 2.0 && filtered <= 200.0;
    // Preserve the original first calibration opportunity.
    if (!attempted_) { attempted_ = true; return valid; }
    if (!valid || !std::isfinite(raw) || raw < 2.0 || raw > 200.0) { valid_ = 0; return false; }
    return ++valid_ >= 60;
  }
};

} // namespace mlvideo
