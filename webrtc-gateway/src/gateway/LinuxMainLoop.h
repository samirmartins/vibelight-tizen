#pragma once

#include <functional>

namespace gateway {

// Runs `work` on a worker thread while the calling thread serves GLib's default main context. The approval window of a TV
// is built there, from whichever thread the TV's request arrives on; a program with no window loop of its own (the console
// mode) would show it blank and unresponsive. Returns what `work` returns, or 1 if it throws.
int runWithMainLoop(const std::function<int()>& work);

} // namespace gateway
