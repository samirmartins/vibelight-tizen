// Contract of the bench's send-duration recorder: nearest-rank percentiles over
// every recorded call, safe use from the audio and video threads at once.
#include "SendTiming.h"

#include <chrono>
#include <iostream>
#include <stdexcept>
#include <thread>

namespace {
void require(bool value, const char* message) {
    if (!value) throw std::runtime_error(message);
}
using Us = std::chrono::microseconds;

void reportsNearestRankPercentiles() {
    bench::SendTiming timing;
    for (int i = 100; i >= 1; --i) timing.add(Us(i));   // order must not matter
    const auto summary = timing.summary();
    require(summary.count == 100, "Every call must be counted");
    require(summary.p50Us == 50.0 && summary.p99Us == 99.0 && summary.maxUs == 100.0,
            "Percentiles are not nearest-rank over microseconds");
}

void reportsNothingWithoutSamples() {
    const auto summary = bench::SendTiming().summary();
    require(summary.count == 0 && summary.maxUs == 0.0, "An empty recorder must report no samples");
}

void keepsFractionalMicroseconds() {
    bench::SendTiming timing;
    timing.add(std::chrono::nanoseconds(1500));
    require(timing.summary().maxUs == 1.5, "Sub-microsecond precision was lost");
}

// Per-frame delivery delay: submission to the release of the frame's last packet.
void measuresFrameDeliveryDelay() {
    bench::FrameDelayTracker tracker;
    tracker.submitted(1000);
    tracker.submitted(2500);
    std::this_thread::sleep_for(std::chrono::milliseconds(20));
    tracker.delivered(1000);
    tracker.delivered(777);   // never submitted: ignored
    tracker.delivered(1000);  // already delivered: ignored
    const auto summary = tracker.summary();
    require(summary.count == 1, "Only a submitted, undelivered frame may be recorded");
    require(summary.maxUs >= 20000.0 && summary.maxUs < 500000.0, "Frame delivery delay is wrong");
}

void acceptsConcurrentWriters() {
    bench::SendTiming timing;
    auto writer = [&timing] { for (int i = 0; i < 5000; ++i) timing.add(Us(i % 7)); };
    std::thread first(writer), second(writer);
    first.join();
    second.join();
    require(timing.summary().count == 10000, "Concurrent recording lost samples");
}
}

int main() {
    try {
        reportsNearestRankPercentiles();
        reportsNothingWithoutSamples();
        keepsFractionalMicroseconds();
        measuresFrameDeliveryDelay();
        acceptsConcurrentWriters();
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
    return 0;
}
