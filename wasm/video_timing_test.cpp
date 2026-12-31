#include "video_timing.hpp"
#include <cassert>
#include <thread>
#include <vector>
#include <iostream>

// One accepted packet per tick. A true result requests recovery, it does not
// imply that the display has already recovered.
static void CheckPresentationStalls(unsigned fps, uint32_t start) {
  mlvideo::PresentationStallDetector detector;
  auto feed = [&](unsigned ms, int64_t position) {
    return detector.Note(position, start + ms);
  };
  auto hold = [&](unsigned from, unsigned duration, int64_t position) {
    for (unsigned n = 1; n * 1000 < duration * fps; ++n) {
      assert(!feed(from + n * 1000 / fps, position));
    }
    return feed(from + duration, position);
  };
  auto play = [&](unsigned from, unsigned duration, unsigned interval) {
    for (unsigned n = 0; n * 1000 <= duration * fps; ++n) {
      const unsigned elapsed = n * 1000 / fps;
      assert(!feed(from + elapsed, from + elapsed / interval * interval));
    }
  };

  assert(!hold(0, 5000, -1));       // No clock.
  assert(!hold(5000, 5000, 0));     // No confirmed advance.
  play(10000, 1000, 100);
  assert(hold(11000, 1500, 11000));
  assert(!hold(12500, 500, 11000));
  play(13000, 2000, 100);
  assert(hold(15000, 1500, 15000)); // A recovered 2 s freeze must not teach 8 s.
  assert(hold(16500, 3000, 15000)); // Still frozen, respect the retry cooldown.

  detector = {};
  play(0, 1000, 100);
  play(6000, 1000, 100);            // No appends for 5 s.
  assert(hold(7000, 1500, 7000));

  detector = {};
  play(0, 1000, 100);
  assert(!hold(1000, 1100, 1000));
  assert(!feed(7100, 1000));        // No progress sample yet after resuming.
  assert(hold(7100, 1500, 1000));

  detector = {};
  play(0, 6000, 1000);              // Slow, healthy position reports.
  assert(hold(6000, 4000, 6000));

  detector = {};
  play(0, 1000, 100);
  for (unsigned n = 1; n < 30; ++n) assert(!feed(1000 + n * 100, 1000));
  assert(feed(4000, 1000));         // Require 30 accepted packets.
  play(4100, 200, 100);
  assert(!hold(4300, 1600, 4300));  // Already stalled during cooldown.
  play(6000, 1100, 100);
  assert(hold(7100, 1500, 7100));   // That interval must not enter calibration.
}

int main() {
  for (unsigned fps : {30u, 60u, 120u}) {
    CheckPresentationStalls(fps, 10000);
    CheckPresentationStalls(fps, UINT32_MAX - 15600);
  }
  mlvideo::PositionClock clock;
  assert(clock.Read().positionUs == -1);
  std::atomic<bool> done{false};
  std::vector<std::thread> readers;
  for (int r=0;r<4;r++) readers.emplace_back([&] {
    while (!done.load()) {
      const auto s=clock.Read();
      assert(s.positionUs == -1 || s.positionUs == static_cast<int64_t>(s.atMs*1000));
    }
  });
  std::thread second([&]{for(uint64_t i=1;i<=50000;i++)clock.Store(i*1000,i);});
  for(uint64_t i=50001;i<=100000;i++)clock.Store(i*1000,i);
  second.join();done.store(true);for(auto& t:readers)t.join();
  assert(clock.Store(0,0));assert(clock.Read().positionUs==0);

  mlvideo::CalibrationRetry c;
  for(int n=1;n<1800;n++)assert(!c.Ready(n,15,15));
  assert(c.Ready(1800,15,15));
  c.Reset();assert(!c.Ready(1800,0,0));
  for(int i=0;i<59;i++)assert(!c.Ready(1800,15,15));
  assert(!c.Ready(1800,15,-1)); // invalid sample restarts confirmation
  for(int i=0;i<59;i++)assert(!c.Ready(1800,15,15));
  assert(c.Ready(1800,15,15));
  c.Reset();assert(!c.Ready(1800,NAN,15));

  std::cout<<"video_timing_test: stall recovery, coherent snapshots and calibration retry OK\n";
}
