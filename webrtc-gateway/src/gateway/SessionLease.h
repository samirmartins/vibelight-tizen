#pragma once

#include <cstdint>
#include <mutex>
#include <optional>

namespace gateway {

// A status connection does not own or replace a media session.
class SessionLease {
public:
    bool acquire(std::uint64_t client) {
        const std::lock_guard lock(mutex_);
        if (!client || (owner_ && *owner_ != client)) return false;
        owner_ = client;
        return true;
    }
    void release(std::uint64_t client) {
        const std::lock_guard lock(mutex_);
        if (owner_ && *owner_ == client) owner_.reset();
    }
    std::optional<std::uint64_t> owner() const {
        const std::lock_guard lock(mutex_);
        return owner_;
    }
private:
    mutable std::mutex mutex_;
    std::optional<std::uint64_t> owner_;
};

} // namespace gateway
