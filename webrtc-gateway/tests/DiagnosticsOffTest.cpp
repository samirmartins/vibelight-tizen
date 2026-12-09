#include "moonlight/MoonlightMediaBridge.h"
#include "moonlight/input/MoonlightInputBridge.h"
#include <array>
#include <iostream>
#include <mutex>
#include <stdexcept>
#include <vector>
#include <nlohmann/json.hpp>

void require(bool value, const char* message) {
    if (!value) throw std::runtime_error(message);
}

struct Sender : gateway::MediaSender {
    std::vector<std::uint8_t> bytes;
    std::vector<std::uint32_t> times;
    void sendVideoAccessUnit(gateway::VideoCodec, gateway::VideoAccessUnit data,
                             std::uint32_t timestamp) override {
        const auto* begin = reinterpret_cast<const std::uint8_t*>(data.data());
        bytes.insert(bytes.end(), begin, begin + data.size()); times.push_back(timestamp);
    }
    void sendOpusPacket(std::span<const std::uint8_t> data, std::uint32_t timestamp) override {
        bytes.insert(bytes.end(), data.begin(), data.end()); times.push_back(timestamp);
    }
};

Sender media(bool diagnostic) {
    Sender sender;
    std::size_t logCalls = 0;
    gateway::MoonlightMediaBridge::Logger logger;
    if (diagnostic) logger = [&](const std::string&) { ++logCalls; };
    gateway::MoonlightMediaBridge bridge(sender, gateway::defaultStreamSettings(), logger);
    auto* video = bridge.videoCallbacks();
    require(video->setup(VIDEO_FORMAT_H264, 1280, 720, 60, &bridge, 0) == 0, "Video setup failed");
    video->start();
    std::array<char, 7> data{0, 0, 0, 1, 0x41, 5, 6};
    LENTRY entry{nullptr, data.data(), static_cast<int>(data.size()), BUFFER_TYPE_PICDATA};
    DECODE_UNIT unit{};
    unit.frameType = FRAME_TYPE_PFRAME;
    unit.fullLength = static_cast<int>(data.size());
    unit.bufferList = &entry;
    for (int index = 0; index < 120; ++index) {
        unit.frameNumber = index;
        unit.rtpTimestamp = static_cast<std::uint32_t>(index * 1500);
        require(video->submitDecodeUnit(&unit) == DR_OK, "Video forwarding changed");
    }
    require(bridge.lastVideoFrame().has_value() == diagnostic, "OFF retained per-frame diagnostics");
    auto* audio = bridge.audioCallbacks();
    OPUS_MULTISTREAM_CONFIGURATION config{};
    config.sampleRate = 48000;
    config.channelCount = 2;
    config.streams = 1;
    config.coupledStreams = 1;
    config.samplesPerFrame = 240;
    config.mapping[1] = 1;
    require(audio->init(AUDIO_CONFIGURATION_STEREO, &config, &bridge, 0) == 0, "Audio setup failed");
    audio->start();
    for (int index = 0; index < 10; ++index) audio->decodeAndPlaySample(data.data(), 7);
    require(diagnostic ? logCalls > 0 : logCalls == 0, "Unexpected diagnostic log work");
    return sender;
}

void inputOff() {
    using namespace gateway::moonlight;
    using Json = nlohmann::json;
    MoonlightInputApi api;
    std::size_t states = 0;
    api.controllerArrival = [](auto...) { return 0; };
    api.controllerState = [&](auto...) { ++states; return 0; };
    api.mouseMove = [](auto...) { return 0; };
    api.mouseButton = [](auto...) { return 0; };
    api.scroll = [](auto...) { return 0; };
    api.horizontalScroll = [](auto...) { return 0; };
    std::mutex mutex;
    std::vector<std::string> messages;
    MoonlightInputBridge bridge({}, api, [&](const std::string& value) {
        const std::lock_guard lock(mutex); messages.push_back(value);
    });
    bridge.setMoonlightSessionActive(true);
    require(bridge.handleControlMessage(Json{{"v",2},{"type","gamepad-connected"},
        {"controllerId",1},{"id","Fixture controller"},{"mapping","standard"},
        {"buttons",17},{"axes",4}}.dump()), "Input registration failed");
    const auto start = MoonlightInputBridge::Clock::now();
    for (int index = 1; index <= 4; ++index) {
        const auto message = Json{{"v",2},{"type","gamepad-state"},{"controllerId",1},
            {"seq",index},{"timestampMs",index},{"buttons",0},{"leftTrigger",0.25},
            {"rightTrigger",0.75},{"leftStickX",0.0},{"leftStickY",0.0},
            {"rightStickX",0.0},{"rightStickY",0.0}}.dump();
        require(bridge.handleGamepadMessage(message, start + std::chrono::seconds(index)),
                "OFF broke input forwarding");
        require(!bridge.handleGamepadMessage(message, start), "OFF accepted stale input");
    }
    const auto diagnostics = bridge.diagnostics(1);
    require(diagnostics && diagnostics->receivedMessages == 0 && diagnostics->acceptedStates == 0,
            "OFF maintained exclusive input statistics");
    require(states >= 4, "Input was not forwarded");
    bridge.shutdown();
    for (const auto& message : messages)
        require(Json::parse(message)["type"] != "input-diagnostics", "OFF sent diagnostic packets");
}

int main() {
    try {
        const auto off = media(false), on = media(true);
        require(off.bytes == on.bytes && off.times == on.times,
                "Diagnostic switch changed encoded payload/order/timestamps");
        inputOff();
        std::cout << "OFF has no bridge/input collection; encoded media is unchanged\n";
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n'; return 1;
    }
}
