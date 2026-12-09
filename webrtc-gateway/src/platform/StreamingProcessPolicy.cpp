#include "platform/StreamingProcessPolicy.h"

#include <utility>

namespace gateway::platform {
namespace {
// Above ordinary game and background work, below HIGH: the gateway is mostly idle
// between small packets, so it only needs to win scheduling when it wakes.
constexpr ProcessPriority StreamingPriority = ProcessPriority::AboveNormal;
}

StreamingProcessPolicy::StreamingProcessPolicy(ProcessPolicyApi& api, Logger logger)
    : api_(api)
    , logger_(std::move(logger))
{
}

StreamingProcessPolicy::Lease StreamingProcessPolicy::acquire()
{
    const std::lock_guard lock(mutex_);
    if (leases_++ > 0) {
        return Lease(this);
    }

    bool priorityRaised = false;
    if (const auto current = api_.priority(); current && *current < StreamingPriority) {
        priorityRaised = api_.setPriority(StreamingPriority);
        if (priorityRaised) originalPriority_ = *current;
    }
    throttlingOptedOut_ = api_.setThrottlingOptOut(true);
    timerRaised_ = api_.setHighResolutionTimer(true);
    if (logger_) {
        logger_(std::string("Streaming process policy: priority ") + (priorityRaised ? "raised" : "unchanged")
                + ", throttling opt-out " + (throttlingOptedOut_ ? "on" : "unavailable")
                + ", 1 ms timer " + (timerRaised_ ? "on" : "unavailable"));
    }
    return Lease(this);
}

void StreamingProcessPolicy::release()
{
    const std::lock_guard lock(mutex_);
    if (leases_ <= 0 || --leases_ > 0) {
        return;
    }
    if (originalPriority_) {
        api_.setPriority(*std::exchange(originalPriority_, std::nullopt));
    }
    if (std::exchange(throttlingOptedOut_, false)) api_.setThrottlingOptOut(false);
    if (std::exchange(timerRaised_, false)) api_.setHighResolutionTimer(false);
    if (logger_) logger_("Streaming process policy: restored");
}

} // namespace gateway::platform
