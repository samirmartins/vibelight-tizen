#include "moonlight/MoonlightMediaBridge.h"
extern "C" {
#include "LinkedBlockingQueue.h"
}

#include <algorithm>
#include <chrono>
#include <condition_variable>
#include <future>
#include <iostream>
#include <mutex>
#include <stdexcept>
#include <vector>

namespace {
using namespace std::chrono_literals;
void require(bool value, const char* message) {
    if (!value) throw std::runtime_error(message);
}

class Queue {
public:
    LINKED_BLOCKING_QUEUE value{};
    explicit Queue(int capacity) {
        require(LbqInitializeLinkedBlockingQueue(&value, capacity) == 0, "Queue initialization failed");
    }
    ~Queue() { LbqSignalQueueShutdown(&value); LbqDestroyLinkedBlockingQueue(&value); }
    Queue(const Queue&) = delete;
    Queue& operator=(const Queue&) = delete;
};

class Gate {
    std::mutex mutex;
    std::condition_variable condition;
    bool entered = false, released = false;
public:
    void block() {
        std::unique_lock lock(mutex);
        entered = true; condition.notify_all();
        condition.wait(lock, [&] { return released; });
    }
    bool awaitEntry() {
        std::unique_lock lock(mutex);
        return condition.wait_for(lock, 5s, [&] { return entered; });
    }
    void release() {
        std::lock_guard lock(mutex);
        released = true; condition.notify_all();
    }
};

struct Item {
    LINKED_BLOCKING_QUEUE_ENTRY entry{};
    LENTRY buffer{};
    DECODE_UNIT video{};
    bool missingAudio = false;
};
struct Record { std::uint32_t timestamp; std::size_t bytes; };

class BlockingSender final : public gateway::MediaSender {
    Gate& gate;
    const std::vector<std::uint8_t>& expected;
    void record(std::span<const std::uint8_t> data, std::uint32_t timestamp) {
        if (records.empty()) gate.block();
        require(data.size() == expected.size() && std::equal(data.begin(), data.end(), expected.begin()),
                "A forwarding stall changed encoded bytes");
        records.push_back({timestamp, data.size()});
    }
public:
    std::vector<Record> records;
    BlockingSender(Gate& gate, const std::vector<std::uint8_t>& expected) : gate(gate), expected(expected) {}
    void sendVideoAccessUnit(gateway::VideoCodec, gateway::VideoAccessUnit data,
                             std::uint32_t timestamp) override {
        record({reinterpret_cast<const std::uint8_t*>(data.data()), data.size()}, timestamp);
    }
    void sendOpusPacket(std::span<const std::uint8_t> data, std::uint32_t timestamp) override {
        record(data, timestamp);
    }
};

struct CancelOnExit {
    Gate& gate; Queue& queue;
    ~CancelOnExit() { LbqSignalQueueShutdown(&queue.value); gate.release(); }
};

// Exercise the real queue and bridge at the current producer bounds, not a live RTP session.
void stalledForwarding(bool audio, gateway::VideoCodec codec, bool diagnostics,
                       int samplesPerFrame, int burst, bool stop = false) {
    const int capacity = audio ? 30 : 15;
    std::vector<Item> items(burst + 1);
    std::vector<std::uint8_t> payload(audio ? 64 : 65536);
    for (std::size_t i = 0; i < payload.size(); ++i) payload[i] = static_cast<std::uint8_t>(i * 19U + 5U);
    Queue queue(capacity); Gate gate; BlockingSender sender(gate, payload);
    gateway::MoonlightMediaBridge::Logger logger;
    if (diagnostics) logger = [](const std::string&) {};
    gateway::MoonlightMediaBridge bridge(sender, gateway::defaultStreamSettings(1920, 1080, codec), std::move(logger));
    auto* video = bridge.videoCallbacks(); auto* sound = bridge.audioCallbacks();
    require(!(video->capabilities & CAPABILITY_DIRECT_SUBMIT)
            && !(sound->capabilities & CAPABILITY_DIRECT_SUBMIT),
            "Potentially blocking forwarding was moved into the receive thread");
    if (audio) {
        OPUS_MULTISTREAM_CONFIGURATION config{};
        config.sampleRate = 48000; config.channelCount = 2; config.streams = 1;
        config.coupledStreams = 1; config.mapping[1] = 1; config.samplesPerFrame = samplesPerFrame;
        require(sound->init(0, &config, &bridge, 0) == 0, "Audio setup failed"); sound->start();
    } else {
        const int format = codec == gateway::VideoCodec::H264 ? VIDEO_FORMAT_H264
            : codec == gateway::VideoCodec::HEVC ? VIDEO_FORMAT_H265 : VIDEO_FORMAT_AV1_MAIN8;
        require(video->setup(format, 1920, 1080, 60, &bridge, 0) == 0, "Video setup failed"); video->start();
    }
    for (std::size_t i = 0; i < items.size(); ++i) {
        auto& item = items[i];
        item.buffer.data = reinterpret_cast<char*>(payload.data()); item.buffer.length = payload.size();
        item.buffer.bufferType = BUFFER_TYPE_PICDATA;
        item.video.fullLength = payload.size(); item.video.bufferList = &item.buffer;
        item.video.frameNumber = i + 1; item.video.frameType = i ? FRAME_TYPE_PFRAME : FRAME_TYPE_IDR;
        item.video.rtpTimestamp = 90000U + 1500U * i;
        item.missingAudio = audio && burst > 1 && i == static_cast<std::size_t>(burst / 2);
    }
    require(LbqOfferQueueItem(&queue.value, &items[0], &items[0].entry) == LBQ_SUCCESS,
            "First queue submission failed");
    auto consumer = std::async(std::launch::async, [&] {
        void* value = nullptr;
        while (LbqWaitForQueueElement(&queue.value, &value) == LBQ_SUCCESS) {
            auto& item = *static_cast<Item*>(value);
            if (audio) sound->decodeAndPlaySample(item.missingAudio ? nullptr : reinterpret_cast<char*>(payload.data()),
                                                  item.missingAudio ? 0 : payload.size());
            else require(video->submitDecodeUnit(&item.video) == DR_OK, "Video forwarding failed");
        }
    });
    CancelOnExit cancel{gate, queue};
    require(gate.awaitEntry(), "The controlled forwarding stall did not start");
    // Occupancy reads are synchronized: the only consumer is blocked outside the queue.
    require(sender.records.empty() && LbqGetItemCount(&queue.value) == 0,
            "The blocked in-flight packet was counted as a pending queue item");
    for (std::size_t i = 1; i < items.size(); ++i)
        require(LbqOfferQueueItem(&queue.value, &items[i], &items[i].entry) == LBQ_SUCCESS,
                "A within-bound burst was rejected");
    require(LbqGetItemCount(&queue.value) == burst, "Controlled backlog size changed");
    if (stop) LbqSignalQueueShutdown(&queue.value);
    else LbqSignalQueueDrain(&queue.value);
    gate.release();
    // A watchdog for deadlocks only, not a latency/performance acceptance threshold.
    require(consumer.wait_for(5s) == std::future_status::ready, "The queue did not drain or stop without new input");
    consumer.get();
    if (audio) { sound->stop(); sound->cleanup(); }
    else { video->stop(); video->cleanup(); }
    std::size_t delivered = 0;
    for (std::size_t i = 0; i < (stop ? 1 : items.size()); ++i) {
        if (items[i].missingAudio) continue;
        require(delivered < sender.records.size(), "A queued media item was silently lost");
        const auto expectedTimestamp = audio ? static_cast<std::uint32_t>(i * samplesPerFrame)
                                            : items[i].video.rtpTimestamp;
        require(sender.records[delivered].timestamp == expectedTimestamp
                && sender.records[delivered].bytes == payload.size(), "Media order, time or length changed while draining");
        ++delivered;
    }
    require(sender.records.size() == delivered, "A queued media item was duplicated or forwarded after shutdown");
    require(LbqGetItemCount(&queue.value) == (stop ? burst : 0), "Queue drain/shutdown semantics changed");
    const auto observation = bridge.lastVideoFrame();
    require(observation.has_value() == (!audio && diagnostics), "Diagnostic OFF collected video data");
}

void capacityAndFifo(int capacity) {
    std::vector<Item> items(capacity + 1);
    Queue queue(capacity);
    for (int i = 0; i < capacity; ++i)
        require(LbqOfferQueueItem(&queue.value, &items[i], &items[i].entry) == LBQ_SUCCESS, "Queue filled early");
    require(LbqOfferQueueItem(&queue.value, &items.back(), &items.back().entry) == LBQ_BOUND_EXCEEDED
            && LbqGetItemCount(&queue.value) == capacity, "Queue overflow was not explicitly reported");
    LbqSignalQueueDrain(&queue.value);
    for (int i = 0; i < capacity; ++i) {
        void* value = nullptr;
        require(LbqWaitForQueueElement(&queue.value, &value) == LBQ_SUCCESS && value == &items[i],
                "Queue overflow altered accepted items or FIFO order");
    }
    void* value = nullptr;
    require(LbqWaitForQueueElement(&queue.value, &value) == LBQ_INTERRUPTED, "An empty draining queue still waited");
}
}

int main() {
    try {
        for (const auto codec : {gateway::VideoCodec::H264, gateway::VideoCodec::HEVC, gateway::VideoCodec::AV1})
            for (const bool diagnostics : {false, true})
                for (const auto burst : {1, 7, 15}) stalledForwarding(false, codec, diagnostics, 240, burst);
        for (const auto samples : {240, 480, 960})
            for (const bool diagnostics : {false, true})
                for (const auto burst : {1, 15, 30}) stalledForwarding(true, gateway::VideoCodec::H264, diagnostics, samples, burst);
        stalledForwarding(false, gateway::VideoCodec::H264, false, 240, 15, true);
        stalledForwarding(true, gateway::VideoCodec::H264, false, 240, 30, true);
        capacityAndFifo(15); capacityAndFifo(30);
        std::cout << "Backpressure: 36 controlled stalls, drain/FIFO/audio gaps/OFF, shutdown and explicit capacity bounds passed\n";
    } catch (const std::exception& error) { std::cerr << error.what() << '\n'; return 1; }
}
