#pragma once
// Bench-only bottleneck link: a single FIFO that serializes every outgoing
// packet of every handler at a fixed rate, with optional seeded loss and a
// tail-drop queue limit. It models a slow NIC or switch port in the loopback
// bench so burst effects (audio queued behind a video frame) become visible.
// It is not a product path, a pacer or a network measurement.
#include <rtc/rtc.hpp>

#include <algorithm>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <deque>
#include <functional>
#include <memory>
#include <mutex>
#include <random>
#include <stdexcept>
#include <thread>

namespace bench {

class BenchLink : public std::enable_shared_from_this<BenchLink> {
public:
    struct Config {
        double mbps = 100.0;
        double lossPercent = 0.0;
        double queueMs = 0.0;      // 0 = unbounded; otherwise tail-drop above this standing queue
        unsigned seed = 1;
    };
    struct Stats {
        std::uint64_t packets = 0;
        std::uint64_t bytes = 0;
        std::uint64_t dropped = 0;
        double maxQueueMs = 0.0;   // largest time a packet waited behind earlier packets plus its own serialization
    };

    explicit BenchLink(Config config)
        : config_(config), random_(config.seed), loss_(0.0, 100.0), free_(Clock::now())
    {
        if (!(config_.mbps > 0.0)) throw std::invalid_argument("Link rate must be positive");
        worker_ = std::thread([this] { run(); });
    }

    ~BenchLink()
    {
        {
            const std::lock_guard lock(mutex_);
            stopping_ = true;
        }
        wake_.notify_all();
        worker_.join();
    }

    BenchLink(const BenchLink&) = delete;
    BenchLink& operator=(const BenchLink&) = delete;

    // Called on the link's worker for each packet leaving the link, just before it is sent.
    using ReleaseHook = std::function<void(const rtc::Message&)>;

    // One handler per track; all of them share this link's single queue. An upstream
    // handler (a pacer) must be wrapped, not chained before: it sends through the callback
    // it was given, which skips every handler placed after it.
    std::shared_ptr<rtc::MediaHandler> makeHandler(ReleaseHook onRelease = {},
                                                   std::shared_ptr<rtc::MediaHandler> upstream = {})
    {
        return std::make_shared<Handler>(shared_from_this(), std::move(onRelease), std::move(upstream));
    }

    Stats stats() const
    {
        const std::lock_guard lock(mutex_);
        return stats_;
    }

private:
    using Clock = std::chrono::steady_clock;
    using Ms = std::chrono::duration<double, std::milli>;

    struct Item {
        Clock::time_point release;
        rtc::message_ptr message;   // null when the link lost the packet
        rtc::message_callback send;
        ReleaseHook onRelease;
    };

    class Handler final : public rtc::MediaHandler {
    public:
        Handler(std::shared_ptr<BenchLink> link, ReleaseHook onRelease, std::shared_ptr<rtc::MediaHandler> upstream)
            : link_(std::move(link)), onRelease_(std::move(onRelease)), upstream_(std::move(upstream)) {}
        void outgoing(rtc::message_vector& messages, const rtc::message_callback& send) override
        {
            if (upstream_) {
                // The upstream handler may send now or later; either way the packet enters the link.
                upstream_->outgoing(messages, [link = link_, send, hook = onRelease_](rtc::message_ptr message) {
                    link->enqueue(std::move(message), send, hook);
                });
                return;
            }
            for (auto& message : messages) link_->enqueue(std::move(message), send, onRelease_);
            messages.clear();
        }
    private:
        std::shared_ptr<BenchLink> link_;
        ReleaseHook onRelease_;
        std::shared_ptr<rtc::MediaHandler> upstream_;
    };

    void enqueue(rtc::message_ptr message, const rtc::message_callback& send, const ReleaseHook& onRelease)
    {
        {
            const std::lock_guard lock(mutex_);
            const auto now = Clock::now();
            const auto start = std::max(now, free_);
            if (config_.queueMs > 0.0 && Ms(start - now).count() > config_.queueMs) {
                ++stats_.dropped;
                return;
            }
            const auto serialization = std::chrono::duration_cast<Clock::duration>(
                std::chrono::duration<double>(static_cast<double>(message->size()) * 8.0 / (config_.mbps * 1e6)));
            free_ = start + serialization;
            ++stats_.packets;
            stats_.bytes += message->size();
            stats_.maxQueueMs = std::max(stats_.maxQueueMs, Ms(free_ - now).count());
            const bool lost = config_.lossPercent > 0.0 && loss_(random_) < config_.lossPercent;
            if (lost) { ++stats_.dropped; --stats_.packets; stats_.bytes -= message->size(); message.reset(); }
            queue_.push_back({free_, std::move(message), send, onRelease});
        }
        wake_.notify_one();
    }

    void run()
    {
        std::unique_lock lock(mutex_);
        while (!stopping_) {
            if (queue_.empty()) { wake_.wait(lock); continue; }
            const auto release = queue_.front().release;
            if (Clock::now() < release) { wake_.wait_until(lock, release); continue; }
            Item item = std::move(queue_.front());
            queue_.pop_front();
            lock.unlock();
            if (item.message) {
                try {
                    if (item.onRelease) item.onRelease(*item.message);
                    item.send(std::move(item.message));
                } catch (...) { /* A closed track ends delivery. */ }
            }
            lock.lock();
        }
    }

    const Config config_;
    mutable std::mutex mutex_;
    std::condition_variable wake_;
    std::deque<Item> queue_;
    std::mt19937 random_;
    std::uniform_real_distribution<double> loss_;
    Clock::time_point free_;
    Stats stats_;
    bool stopping_ = false;
    std::thread worker_;
};

} // namespace bench
