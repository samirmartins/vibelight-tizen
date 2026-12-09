// Contract of the loopback bench's bottleneck-link model: serialization at a
// fixed rate, one FIFO shared by every handler, seeded loss and a tail-drop
// queue limit. It is bench tooling, not a product path or a network measurement.
#include "BenchLink.h"

#include <atomic>
#include <future>
#include <chrono>
#include <iostream>
#include <mutex>
#include <stdexcept>
#include <thread>
#include <vector>

namespace {
using Clock = std::chrono::steady_clock;
using Ms = std::chrono::duration<double, std::milli>;

void require(bool value, const char* message) {
    if (!value) throw std::runtime_error(message);
}

struct Delivery { std::size_t size; Clock::time_point at; };
struct Receiver {
    std::mutex mutex;
    std::vector<Delivery> deliveries;
    rtc::message_callback callback() {
        return [this](rtc::message_ptr message) {
            const std::lock_guard lock(mutex);
            deliveries.push_back({message->size(), Clock::now()});
        };
    }
    std::size_t count() { const std::lock_guard lock(mutex); return deliveries.size(); }
    std::vector<Delivery> take() { const std::lock_guard lock(mutex); return deliveries; }
};

void push(rtc::MediaHandler& handler, Receiver& receiver, std::size_t size) {
    rtc::message_vector messages{rtc::make_message(size)};
    handler.outgoing(messages, receiver.callback());
    require(messages.empty(), "The link must take ownership of every outgoing packet");
}

void waitFor(Receiver& receiver, std::size_t expected) {
    const auto deadline = Clock::now() + std::chrono::seconds(5);
    while (receiver.count() < expected) {
        require(Clock::now() < deadline, "Timed out waiting for link deliveries");
        std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }
}

// 8 Mbps is exactly 1000 bytes per millisecond.
void serializesAtTheConfiguredRate() {
    auto link = std::make_shared<bench::BenchLink>(bench::BenchLink::Config{8.0});
    auto handler = link->makeHandler();
    Receiver receiver;
    const auto start = Clock::now();
    for (int i = 0; i < 20; ++i) push(*handler, receiver, 1000);
    waitFor(receiver, 20);
    const auto deliveries = receiver.take();
    for (std::size_t i = 0; i < deliveries.size(); ++i) {
        const double elapsed = Ms(deliveries[i].at - start).count();
        require(elapsed >= static_cast<double>(i + 1) - 0.5,
                "A packet left before its serialization time at the link rate");
        require(elapsed < static_cast<double>(i + 1) + 100.0, "A packet was held far beyond its serialization time");
    }
    const auto stats = link->stats();
    require(stats.packets == 20 && stats.bytes == 20000 && stats.dropped == 0, "Link counters are wrong");
    require(stats.maxQueueMs >= 19.0, "The standing queue was not recorded");
}

// Audio queues behind a video burst because both tracks cross one link.
void sharesOneFifoAcrossHandlers() {
    auto link = std::make_shared<bench::BenchLink>(bench::BenchLink::Config{8.0});
    auto video = link->makeHandler();
    auto audio = link->makeHandler();
    Receiver videoOut, audioOut;
    const auto start = Clock::now();
    for (int i = 0; i < 30; ++i) push(*video, videoOut, 1000);
    push(*audio, audioOut, 100);
    waitFor(audioOut, 1);
    const double audioDelay = Ms(audioOut.take().front().at - start).count();
    require(audioDelay >= 30.0 - 0.5, "Audio bypassed the video burst on the shared link");
    waitFor(videoOut, 30);
    const auto videoDeliveries = videoOut.take();
    require(videoDeliveries.back().at <= audioOut.take().front().at, "The shared link reordered packets");
}

void dropsAreSeededAndCounted() {
    for (int run = 0; run < 2; ++run) {
        bench::BenchLink::Config config{100.0};
        config.lossPercent = 100.0;
        auto link = std::make_shared<bench::BenchLink>(config);
        auto handler = link->makeHandler();
        Receiver receiver;
        for (int i = 0; i < 10; ++i) push(*handler, receiver, 500);
        std::this_thread::sleep_for(std::chrono::milliseconds(50));
        require(receiver.count() == 0, "Packets survived 100% loss");
        require(link->stats().dropped == 10, "Dropped packets were not counted");
    }
    bench::BenchLink::Config config{100.0};
    config.lossPercent = 30.0;
    std::size_t survivors[2]{};
    for (int run = 0; run < 2; ++run) {
        auto link = std::make_shared<bench::BenchLink>(config);
        auto handler = link->makeHandler();
        Receiver receiver;
        for (int i = 0; i < 400; ++i) push(*handler, receiver, 100);
        std::this_thread::sleep_for(std::chrono::milliseconds(100));
        survivors[run] = receiver.count();
        require(survivors[run] + link->stats().dropped == 400, "Delivered and dropped packets do not add up");
    }
    require(survivors[0] == survivors[1], "Loss is not reproducible for one seed");
    require(survivors[0] > 200 && survivors[0] < 340, "Loss rate is far from the configured 30%");
}

void tailDropsBeyondTheQueueLimit() {
    bench::BenchLink::Config config{8.0};
    config.queueMs = 5.0;
    auto link = std::make_shared<bench::BenchLink>(config);
    auto handler = link->makeHandler();
    Receiver receiver;
    for (int i = 0; i < 20; ++i) push(*handler, receiver, 1000);
    std::this_thread::sleep_for(std::chrono::milliseconds(60));
    const auto stats = link->stats();
    require(stats.dropped >= 10 && stats.dropped < 20, "The queue limit did not tail-drop the burst");
    require(receiver.count() == 20 - stats.dropped, "Accepted packets were not delivered");
}

// A pacer-like handler sends later, through the callback it was given, which bypasses any
// handler placed after it in the chain. The link must therefore wrap such a handler and
// receive the packets it releases.
class DeferredHandler final : public rtc::MediaHandler {
public:
    ~DeferredHandler() override { if (task_.valid()) task_.wait(); }
    void outgoing(rtc::message_vector& messages, const rtc::message_callback& send) override {
        auto held = std::move(messages);
        messages.clear();
        task_ = std::async(std::launch::async, [held = std::move(held), send]() mutable {
            std::this_thread::sleep_for(std::chrono::milliseconds(5));
            for (auto& message : held) send(std::move(message));
        });
    }
private:
    std::future<void> task_;
};

void wrapsAnUpstreamHandlerThatSendsLater() {
    auto link = std::make_shared<bench::BenchLink>(bench::BenchLink::Config{8.0});
    std::atomic<int> released{0};
    auto handler = link->makeHandler([&](const rtc::Message&) { ++released; }, std::make_shared<DeferredHandler>());
    Receiver receiver;
    const auto start = Clock::now();
    push(*handler, receiver, 1000);
    waitFor(receiver, 1);
    require(Ms(receiver.take().front().at - start).count() >= 5.5, "The upstream handler's delay was skipped");
    require(link->stats().packets == 1 && released == 1, "A packet released by the upstream handler bypassed the link");
}

// The release hook sees every packet that leaves the link, in order, before it is sent.
void reportsEachReleasedPacket() {
    auto link = std::make_shared<bench::BenchLink>(bench::BenchLink::Config{100.0});
    std::mutex mutex;
    std::vector<std::size_t> released;
    auto handler = link->makeHandler([&](const rtc::Message& message) {
        const std::lock_guard lock(mutex);
        released.push_back(message.size());
    });
    Receiver receiver;
    for (std::size_t size : {100u, 200u, 300u}) push(*handler, receiver, size);
    waitFor(receiver, 3);
    const std::lock_guard lock(mutex);
    require(released == std::vector<std::size_t>({100, 200, 300}), "The release hook missed or reordered packets");
}

void destroysWithQueuedPackets() {
    Receiver receiver;
    {
        auto link = std::make_shared<bench::BenchLink>(bench::BenchLink::Config{1.0});
        auto handler = link->makeHandler();
        for (int i = 0; i < 50; ++i) push(*handler, receiver, 1000);
    }
    const auto after = receiver.count();
    std::this_thread::sleep_for(std::chrono::milliseconds(30));
    require(receiver.count() == after, "A destroyed link still delivered packets");
}
}

int main() {
    try {
        serializesAtTheConfiguredRate();
        sharesOneFifoAcrossHandlers();
        dropsAreSeededAndCounted();
        tailDropsBeyondTheQueueLimit();
        reportsEachReleasedPacket();
        wrapsAnUpstreamHandlerThatSendsLater();
        destroysWithQueuedPackets();
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
    return 0;
}
