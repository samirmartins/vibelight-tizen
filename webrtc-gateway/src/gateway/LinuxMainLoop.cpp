#include "gateway/LinuxMainLoop.h"

#include <glib.h>

#include <atomic>
#include <exception>
#include <thread>

namespace gateway {

int runWithMainLoop(const std::function<int()>& work)
{
    std::atomic<bool> finished{false};
    std::atomic<int> result{1};
    std::thread worker([&] {
        try { result = work(); } catch (const std::exception&) { result = 1; } catch (...) { result = 1; }
        finished = true;
        g_main_context_wakeup(nullptr); // the wake-up persists: an iteration about to block returns at once
    });
    while (!finished) g_main_context_iteration(nullptr, TRUE);
    worker.join();
    return result;
}

} // namespace gateway
