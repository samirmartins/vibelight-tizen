#include "moonlight/input/MoonlightInputBridge.h"

#include <algorithm>
#include <chrono>
#include <cstdint>
#include <iostream>
#include <mutex>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>

#include <Limelight.h>
#include <nlohmann/json.hpp>

namespace {

using Json = nlohmann::json;
using gateway::moonlight::GamepadProtocolButton;
using gateway::moonlight::MoonlightInputBridge;

void require(bool condition, const std::string& message)
{
    if (!condition) {
        throw std::runtime_error(message);
    }
}

std::uint32_t buttons(std::initializer_list<GamepadProtocolButton> values)
{
    std::uint32_t result = 0;
    for (const auto value : values) {
        result |= gateway::moonlight::protocolButtonMask(value);
    }
    return result;
}

Json connected(std::uint32_t controllerId,
               std::string id = "Test Controller",
               bool dualRumble = false,
               bool triggerRumble = false)
{
    return {
        {"v", gateway::moonlight::GamepadProtocolVersion},
        {"type", "gamepad-connected"},
        {"controllerId", controllerId},
        {"id", std::move(id)},
        {"mapping", "standard"},
        {"buttons", 17},
        {"axes", 4},
        {"dualRumble", dualRumble},
        {"triggerRumble", triggerRumble},
    };
}

Json disconnected(std::uint32_t controllerId)
{
    return {
        {"v", gateway::moonlight::GamepadProtocolVersion},
        {"type", "gamepad-disconnected"},
        {"controllerId", controllerId},
    };
}

Json state(std::uint32_t controllerId,
           std::uint64_t sequence,
           std::uint32_t buttonFlags = 0,
           double leftX = 0.0,
           double leftY = 0.0,
           double rightX = 0.0,
           double rightY = 0.0)
{
    return {
        {"v", gateway::moonlight::GamepadProtocolVersion},
        {"type", "gamepad-state"},
        {"controllerId", controllerId},
        {"seq", sequence},
        {"timestampMs", static_cast<double>(sequence)},
        {"buttons", buttonFlags},
        {"leftTrigger", 0.25},
        {"rightTrigger", 0.75},
        {"leftStickX", leftX},
        {"leftStickY", leftY},
        {"rightStickX", rightX},
        {"rightStickY", rightY},
    };
}

struct ArrivalCall {
    std::uint8_t slot;
    std::uint16_t mask;
    std::uint8_t type;
    std::uint32_t buttons;
    std::uint16_t capabilities;
};

struct StateCall {
    std::int16_t slot;
    std::int16_t mask;
    int buttons;
    std::uint8_t leftTrigger;
    std::uint8_t rightTrigger;
    std::int16_t leftX;
    std::int16_t leftY;
    std::int16_t rightX;
    std::int16_t rightY;
};

struct MouseButtonCall {
    char action;
    int button;
};

struct Recorder {
    std::mutex mutex;
    std::vector<ArrivalCall> arrivals;
    std::vector<StateCall> states;
    std::vector<std::pair<std::int16_t, std::int16_t>> moves;
    std::vector<MouseButtonCall> mouseButtons;
    std::vector<std::int8_t> scrolls;
    std::vector<std::int8_t> horizontalScrolls;
    struct KeyCall {
        std::uint16_t key;
        bool pressed;
        std::uint8_t modifiers;
    };
    std::vector<KeyCall> keys;
    std::vector<std::string> texts;
    std::vector<std::pair<std::int16_t, std::int16_t>> highRes;
    std::vector<std::string> controlMessages;

    gateway::moonlight::MoonlightInputApi api()
    {
        return {
            [this](std::uint8_t slot, std::uint16_t mask, std::uint8_t type,
                   std::uint32_t buttonFlags, std::uint16_t capabilities) {
                const std::lock_guard lock(mutex);
                arrivals.push_back({slot, mask, type, buttonFlags, capabilities});
                return 0;
            },
            [this](std::int16_t slot, std::int16_t mask, int buttonFlags,
                   std::uint8_t leftTrigger, std::uint8_t rightTrigger,
                   std::int16_t leftX, std::int16_t leftY,
                   std::int16_t rightX, std::int16_t rightY) {
                const std::lock_guard lock(mutex);
                states.push_back({slot, mask, buttonFlags, leftTrigger, rightTrigger,
                                  leftX, leftY, rightX, rightY});
                return 0;
            },
            [this](std::int16_t x, std::int16_t y) {
                const std::lock_guard lock(mutex);
                moves.emplace_back(x, y);
                return 0;
            },
            [this](char action, int button) {
                const std::lock_guard lock(mutex);
                mouseButtons.push_back({action, button});
                return 0;
            },
            [this](std::int8_t value) {
                const std::lock_guard lock(mutex);
                scrolls.push_back(value);
                return 0;
            },
            [this](std::int8_t value) {
                const std::lock_guard lock(mutex);
                horizontalScrolls.push_back(value);
                return 0;
            },
            [this](std::uint16_t key, bool pressed, std::uint8_t modifiers) {
                const std::lock_guard lock(mutex);
                keys.emplace_back(key, pressed, modifiers);
                return 0;
            },
            [this](std::string_view value) {
                const std::lock_guard lock(mutex);
                texts.emplace_back(value);
                return 0;
            },
            [this](std::int16_t value) {
                const std::lock_guard lock(mutex);
                highRes.emplace_back(0, value);
                return 0;
            },
            [this](std::int16_t value) {
                const std::lock_guard lock(mutex);
                highRes.emplace_back(1, value);
                return 0;
            },
        };
    }
};

template <typename Predicate>
bool waitUntil(Predicate predicate)
{
    for (int attempt = 0; attempt < 100; ++attempt) {
        if (predicate()) {
            return true;
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(5));
    }
    return false;
}

void testMappings()
{
    require(MoonlightInputBridge::detectControllerType(
                "Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 02e0)")
                == LI_CTYPE_XBOX,
            "Xbox controller family detection failed");
    require(MoonlightInputBridge::detectControllerType("Sony DualSense Wireless Controller")
                == LI_CTYPE_PS,
            "PlayStation controller family detection failed");
    require(MoonlightInputBridge::detectControllerType("Nintendo Switch Pro Controller")
                == LI_CTYPE_NINTENDO,
            "Nintendo controller family detection failed");
    require(MoonlightInputBridge::detectControllerType("Generic Bluetooth Controller")
                == LI_CTYPE_UNKNOWN,
            "Unknown controller was guessed incorrectly");

    require(MoonlightInputBridge::rumbleMagnitude(0) == 0.0,
            "Zero rumble conversion failed");
    require(MoonlightInputBridge::rumbleMagnitude(65535) == 1.0,
            "Maximum rumble conversion failed");
    require(MoonlightInputBridge::rumbleMagnitude(65536) == 1.0,
            "Rumble clamping failed");
    require(MoonlightInputBridge::rumbleMagnitude(32768) > 0.49
                && MoonlightInputBridge::rumbleMagnitude(32768) < 0.51,
            "Mid-range rumble conversion failed");

    require(gateway::moonlight::MouseEmulationLongPressTime
                == std::chrono::milliseconds(750)
                && gateway::moonlight::MouseEmulationPollingInterval
                    == std::chrono::milliseconds(50),
            "Moonlight mouse timing constants changed");

    gateway::moonlight::MoonlightControllerState direction;
    direction.leftStickX = -32767;
    auto delta = MoonlightInputBridge::mouseDelta(direction);
    require(delta.first < 0 && delta.second == 0, "Stick left did not move left");
    direction.leftStickX = 32767;
    delta = MoonlightInputBridge::mouseDelta(direction);
    require(delta.first > 0, "Stick right did not move right");
    direction.leftStickX = 0;
    direction.leftStickY = 32767;
    delta = MoonlightInputBridge::mouseDelta(direction);
    require(delta.second < 0, "Moonlight up did not move cursor up");
    direction.leftStickY = -32767;
    delta = MoonlightInputBridge::mouseDelta(direction);
    require(delta.second > 0, "Moonlight down did not move cursor down");

    direction = {};
    direction.leftStickX = 8192;
    direction.rightStickX = 32767;
    delta = MoonlightInputBridge::mouseDelta(direction);
    require(delta.first > 50, "Stronger right stick was not selected");
}

void testMultiControllerAndRumble()
{
    Recorder recorder;
    MoonlightInputBridge bridge(
        [](const std::string&) {},
        recorder.api(),
        [&recorder](const std::string& message) {
            const std::lock_guard lock(recorder.mutex);
            recorder.controlMessages.push_back(message);
        });

    require(bridge.handleControlMessage(connected(1,
                                                   "Xbox Wireless Controller Vendor: 045e Product: 02e0",
                                                   true,
                                                   false)
                                            .dump()),
            "First controller was rejected");
    require(bridge.handleControlMessage(connected(2).dump()),
            "Second controller was rejected");
    require(bridge.handleControlMessage(connected(3).dump()),
            "Third controller was rejected");
    require(bridge.slotForController(1) == 0 && bridge.slotForController(2) == 1
                && bridge.slotForController(3) == 2,
            "Lowest-free-slot allocation failed");
    require(bridge.activeGamepadMask() == 0x0007,
            "Three-controller mask is not 0x0007");

    bridge.setMoonlightSessionActive(true);
    {
        const std::lock_guard lock(recorder.mutex);
        require(recorder.arrivals.size() == 3,
                "Connected controllers were not announced at session start");
        const auto xbox = std::find_if(recorder.arrivals.begin(), recorder.arrivals.end(),
                                      [](const ArrivalCall& call) { return call.slot == 0; });
        require(xbox != recorder.arrivals.end() && xbox->mask == 0x0007
                    && xbox->type == LI_CTYPE_XBOX
                    && (xbox->capabilities & LI_CCAP_ANALOG_TRIGGERS) != 0
                    && (xbox->capabilities & LI_CCAP_RUMBLE) != 0
                    && (xbox->capabilities & LI_CCAP_TRIGGER_RUMBLE) == 0,
                "Xbox type/capability announcement failed");
    }

    const auto origin = MoonlightInputBridge::Clock::time_point{};
    require(bridge.handleGamepadMessage(state(1, 10, buttons({GamepadProtocolButton::A})).dump(),
                                        origin + std::chrono::milliseconds(10)),
            "Controller 1 state failed");
    require(bridge.handleGamepadMessage(state(2, 1, buttons({GamepadProtocolButton::B})).dump(),
                                        origin + std::chrono::milliseconds(11)),
            "Independent controller 2 sequence failed");
    require(!bridge.handleGamepadMessage(state(1, 9).dump(),
                                         origin + std::chrono::milliseconds(12)),
            "Stale per-controller sequence was accepted");
    require(bridge.diagnostics(1)->staleStates == 1
                && bridge.diagnostics(2)->staleStates == 0,
            "Sequence diagnostics leaked between controllers");
    {
        const std::lock_guard lock(recorder.mutex);
        require(recorder.states[0].slot == 0 && recorder.states[0].buttons == A_FLAG
                    && recorder.states[1].slot == 1 && recorder.states[1].buttons == B_FLAG,
                "Controller state was routed to the wrong slot");
    }

    bridge.handleRumble(0, 65535, 32768);
    require(waitUntil([&] {
        const std::lock_guard lock(recorder.mutex);
        return std::any_of(recorder.controlMessages.begin(), recorder.controlMessages.end(),
            [](const std::string& value) { return Json::parse(value)["type"] == "rumble"; });
    }), "Rumble command was not dispatched asynchronously");
    {
        const std::lock_guard lock(recorder.mutex);
        const auto found = std::find_if(recorder.controlMessages.begin(), recorder.controlMessages.end(),
            [](const std::string& value) { return Json::parse(value)["type"] == "rumble"; });
        require(found != recorder.controlMessages.end(), "Expected rumble response missing");
        const auto message = Json::parse(*found);
        require(message["type"] == "rumble" && message["controllerId"] == 1
                    && message["controllerSlot"] == 0
                    && message["strongMagnitude"] == 1.0
                    && message["weakMagnitude"].get<double>() > 0.49,
                "Moonlight slot-to-client rumble routing failed");
        recorder.controlMessages.clear();
    }
    bridge.handleRumble(9, 65535, 65535);
    std::this_thread::sleep_for(std::chrono::milliseconds(60));
    {
        const std::lock_guard lock(recorder.mutex);
        require(recorder.controlMessages.empty(),
                "Rumble for an absent controller was not ignored");
    }

    require(bridge.handleControlMessage(disconnected(2).dump()),
            "Controller removal failed");
    require(bridge.activeGamepadMask() == 0x0005
                && bridge.slotForController(1) == 0
                && bridge.slotForController(3) == 2,
            "Removing slot 1 disturbed other controllers");
    require(bridge.handleControlMessage(connected(4).dump())
                && bridge.slotForController(4) == 1,
            "Freed controller slot was not reused");

    for (std::uint32_t id = 5; id <= 17; ++id) {
        require(bridge.handleControlMessage(connected(id).dump()),
                "Controller up to slot 15 was rejected");
    }
    require(bridge.slotForController(17) == 15,
            "Maximum controller slot 15 was not allocated");
    require(!bridge.handleControlMessage(connected(18).dump()),
            "Seventeenth controller was not rejected safely");

    bridge.setMoonlightSessionActive(false);
    require(bridge.controllerCount() == 0 && bridge.activeGamepadMask() == 0,
            "Session cleanup did not clear mappings and mask");
}

void testMouseMode()
{
    Recorder recorder;
    MoonlightInputBridge bridge(
        [](const std::string&) {},
        recorder.api(),
        [&recorder](const std::string& message) {
            const std::lock_guard lock(recorder.mutex);
            recorder.controlMessages.push_back(message);
        });
    bridge.setMoonlightSessionActive(true);
    require(bridge.handleControlMessage(connected(10).dump())
                && bridge.handleControlMessage(connected(11).dump()),
            "Mouse test controllers were rejected");

    const auto origin = MoonlightInputBridge::Clock::time_point{};
    const auto start = buttons({GamepadProtocolButton::Start});
    require(bridge.handleGamepadMessage(state(10, 1, start).dump(), origin),
            "Short Start press failed");
    require(bridge.handleGamepadMessage(state(10, 2, 0).dump(),
                                        origin + std::chrono::milliseconds(750)),
            "Exact-threshold Start release failed");
    {
        const std::lock_guard lock(recorder.mutex);
        require(recorder.states.size() == 2,
                "Start at exactly 750 ms incorrectly toggled mouse mode");
    }

    require(bridge.handleGamepadMessage(state(10, 3, start).dump(),
                                        origin + std::chrono::milliseconds(1000)),
            "Long Start press failed");
    require(bridge.handleGamepadMessage(state(10, 4, start).dump(),
                                        origin + std::chrono::milliseconds(2000)),
            "Held Start state failed");
    {
        const std::lock_guard lock(recorder.mutex);
        const auto mouseModeMessages = std::count_if(
            recorder.controlMessages.begin(), recorder.controlMessages.end(),
            [](const std::string& message) {
                return Json::parse(message)["type"] == "mouse-mode";
            });
        require(mouseModeMessages == 0,
                "Mouse mode toggled before Start was released");
    }
    require(bridge.handleGamepadMessage(state(10, 5, 0, 1.0, 0.0).dump(),
                                        origin + std::chrono::milliseconds(2001)),
            "Long Start release failed");
    require(waitUntil([&] {
        const std::lock_guard lock(recorder.mutex);
        return std::any_of(recorder.controlMessages.begin(),
                           recorder.controlMessages.end(),
                           [](const std::string& message) {
                               return Json::parse(message)["type"] == "mouse-mode";
                           });
    }), "Mouse mode status was not sent");
    {
        const std::lock_guard lock(recorder.mutex);
        const auto iterator = std::find_if(
            recorder.controlMessages.rbegin(), recorder.controlMessages.rend(),
            [](const std::string& message) {
                return Json::parse(message)["type"] == "mouse-mode";
            });
        require(iterator != recorder.controlMessages.rend(),
                "Mouse activation status was not found");
        const auto status = Json::parse(*iterator);
        require(status["type"] == "mouse-mode" && status["controllerId"] == 10
                    && status["active"] == true,
                "Mouse activation status is invalid");
    }

    std::size_t normalStateCount = 0;
    {
        const std::lock_guard lock(recorder.mutex);
        normalStateCount = recorder.states.size();
    }
    require(bridge.handleGamepadMessage(
                state(10, 6, buttons({GamepadProtocolButton::A,
                                      GamepadProtocolButton::DpadUp}),
                      1.0, 0.0)
                    .dump(),
                origin + std::chrono::milliseconds(2010)),
            "Mouse-mode input failed");
    require(bridge.handleGamepadMessage(state(11, 1, buttons({GamepadProtocolButton::Y})).dump(),
                                        origin + std::chrono::milliseconds(2011)),
            "Other controller input failed in mouse mode");
    {
        const std::lock_guard lock(recorder.mutex);
        require(recorder.states.size() == normalStateCount + 1
                    && recorder.states.back().slot == 1
                    && recorder.states.back().buttons == Y_FLAG,
                "Mouse mode suppressed the wrong controller");
        require(!recorder.mouseButtons.empty()
                    && recorder.mouseButtons.back().action == BUTTON_ACTION_PRESS
                    && recorder.mouseButtons.back().button == BUTTON_LEFT,
                "A did not map to left mouse press");
        require(!recorder.scrolls.empty() && recorder.scrolls.back() == 1,
                "D-pad Up did not map to vertical scroll");
    }
    require(waitUntil([&] {
        const std::lock_guard lock(recorder.mutex);
        return !recorder.moves.empty();
    }), "50 ms mouse polling did not produce relative movement");

    require(bridge.handleGamepadMessage(
                state(10, 7, buttons({GamepadProtocolButton::B,
                                      GamepadProtocolButton::X,
                                      GamepadProtocolButton::LeftBumper,
                                      GamepadProtocolButton::RightBumper,
                                      GamepadProtocolButton::DpadLeft}))
                    .dump(),
                origin + std::chrono::milliseconds(2100)),
            "Additional mouse mappings failed");
    {
        const std::lock_guard lock(recorder.mutex);
        require(std::any_of(recorder.mouseButtons.begin(), recorder.mouseButtons.end(),
                            [](const MouseButtonCall& call) {
                                return call.action == BUTTON_ACTION_PRESS
                                    && call.button == BUTTON_RIGHT;
                            })
                    && std::any_of(recorder.mouseButtons.begin(), recorder.mouseButtons.end(),
                                   [](const MouseButtonCall& call) {
                                       return call.action == BUTTON_ACTION_PRESS
                                           && call.button == BUTTON_MIDDLE;
                                   })
                    && std::any_of(recorder.mouseButtons.begin(), recorder.mouseButtons.end(),
                                   [](const MouseButtonCall& call) {
                                       return call.button == BUTTON_X1;
                                   })
                    && std::any_of(recorder.mouseButtons.begin(), recorder.mouseButtons.end(),
                                   [](const MouseButtonCall& call) {
                                       return call.button == BUTTON_X2;
                                   }),
                "Mouse button mapping is incomplete");
        require(!recorder.horizontalScrolls.empty()
                    && recorder.horizontalScrolls.back() == -1,
                "D-pad Left did not map to horizontal scroll");
    }

    require(bridge.handleGamepadMessage(state(10, 8, start).dump(),
                                        origin + std::chrono::milliseconds(3000))
                && bridge.handleGamepadMessage(state(10, 9, 0).dump(),
                                               origin + std::chrono::milliseconds(3751)),
            "Second long Start toggle failed");
    {
        const std::lock_guard lock(recorder.mutex);
        require(recorder.states.back().slot == 0 && recorder.states.back().buttons == 0,
                "Normal controller forwarding did not resume cleanly");
        const auto released = std::count_if(recorder.mouseButtons.begin(),
                                            recorder.mouseButtons.end(),
                                            [](const MouseButtonCall& call) {
                                                return call.action == BUTTON_ACTION_RELEASE;
                                            });
        require(released >= 5,
                "Mouse mode cleanup did not release simulated buttons");
    }

    bridge.onTransportClosed();
    require(bridge.controllerCount() == 0 && bridge.activeGamepadMask() == 0,
            "Transport cleanup leaked mouse/controller state");
}

void testMouseActivationIgnoresHeldButtons()
{
    Recorder recorder;
    MoonlightInputBridge bridge(
        [](const std::string&) {},
        recorder.api(),
        [&recorder](const std::string& message) {
            const std::lock_guard lock(recorder.mutex);
            recorder.controlMessages.push_back(message);
        });
    bridge.setMoonlightSessionActive(true);
    require(bridge.handleControlMessage(connected(20).dump()),
            "Held-button mouse test controller was rejected");

    const auto origin = MoonlightInputBridge::Clock::time_point{};
    const auto start = buttons({GamepadProtocolButton::Start});
    const auto heldAtActivation = buttons({GamepadProtocolButton::A});
    require(bridge.handleGamepadMessage(state(20, 1, start).dump(), origin)
                && bridge.handleGamepadMessage(state(20, 2, heldAtActivation).dump(),
                                               origin + std::chrono::milliseconds(751))
                && bridge.handleGamepadMessage(state(20, 3, 0).dump(),
                                               origin + std::chrono::milliseconds(800)),
            "Held-button mouse activation sequence failed");

    const std::lock_guard lock(recorder.mutex);
    require(recorder.mouseButtons.empty(),
            "Mouse activation emitted an unmatched event for an already-held button");
}

void testReliableButtonsAndOptionalMouse()
{
    Recorder recorder;
    MoonlightInputBridge bridge({},recorder.api(),[](const std::string&) {});
    bridge.setMoonlightSessionActive(true);
    auto connect=connected(40);connect["reliableButtons"]=true;connect["mouseByStart"]=false;
    require(bridge.handleControlMessage(connect.dump()),"Reliable controller rejected");
    auto edge=[](std::uint64_t seq,std::uint32_t flags,bool start=false){return Json{
        {"v",2U},{"type","gamepad-buttons"},{"controllerId",40U},{"seq",seq},
        {"buttons",flags},{"startHeld",start}};};
    require(bridge.handleGamepadMessage(state(40,100,buttons({GamepadProtocolButton::B}),.7).dump()),"Analog sample rejected");
    require(bridge.handleControlMessage(edge(1,1).dump()),"Reliable press rejected after newer analog sequence");
    require(bridge.handleGamepadMessage(state(40,101,0).dump()),"Second analog sample rejected");
    {
        const std::lock_guard lock(recorder.mutex);
        require(recorder.states.back().buttons==A_FLAG,"Unordered analog reverted reliable press");
    }
    require(bridge.handleControlMessage(edge(2,0).dump()),"Reliable release rejected");
    require(bridge.handleGamepadMessage(edge(3,1).dump()),"Unordered reliable press rejected");
    require(!bridge.handleControlMessage(edge(3,1).dump()),"Duplicate reliable press accepted");
    require(bridge.handleGamepadMessage(edge(4,0).dump()),"Unordered reliable release rejected");
    require(!bridge.handleControlMessage(edge(1,1).dump()),"Old reliable edge accepted");
    auto bad=edge(3,0);bad["startHeld"]="true";
    require(!bridge.handleControlMessage(bad.dump()),"Invalid physical Start accepted");
    bad=edge(3,0);bad["buttons"]=32768;
    require(!bridge.handleControlMessage(bad.dump()),"Invalid reliable mask accepted");
    bridge.onTransportClosed();
    {
        const std::lock_guard lock(recorder.mutex);
        require(recorder.states.back().buttons==0,"Transport close did not neutralize reliable state");
    }

    auto legacy=connected(41);legacy["mouseByStart"]=false;
    require(bridge.handleControlMessage(legacy.dump()),"Mouse OFF controller rejected");
    const auto origin=MoonlightInputBridge::Clock::time_point{};
    const auto start=buttons({GamepadProtocolButton::Start});
    require(bridge.handleGamepadMessage(state(41,1,start).dump(),origin)
        && bridge.handleGamepadMessage(state(41,2,0).dump(),origin+std::chrono::milliseconds(751))
        && bridge.handleGamepadMessage(state(41,3,1).dump(),origin+std::chrono::milliseconds(800)),"Mouse OFF samples rejected");
    const std::lock_guard lock(recorder.mutex);
    require(recorder.states.back().buttons==A_FLAG&&recorder.mouseButtons.empty(),"Mouse OFF was ignored");
}

void testPointerKeyboardCleanup()
{
    Recorder recorder;auto api=recorder.api();std::vector<std::pair<std::uint16_t,bool>> keys;
    api.keyboard=[&](std::uint16_t key,bool pressed,std::uint8_t){keys.emplace_back(key,pressed);return 0;};
    MoonlightInputBridge bridge({},api,[](const std::string&) {});
    const Json press{{"v",2U},{"type","keyboard"},{"key",87U},{"pressed",true},{"modifiers",0U}};
    require(!bridge.handleControlMessage(press.dump()),"Keyboard accepted before session");
    bridge.setMoonlightSessionActive(true);
    require(bridge.handleControlMessage(press.dump())&&bridge.handleControlMessage(press.dump()),"Keyboard press rejected");
    require(keys.size()==1,"Duplicate keyboard press forwarded");
    Json pointer{{"v",2U},{"type","pointer"},{"x",4},{"y",-6},{"buttons",1U}};
    require(bridge.handleControlMessage(pointer.dump()),"Pointer rejected");
    pointer["x"]=40000;require(!bridge.handleControlMessage(pointer.dump()),"Oversized pointer accepted");
    auto bad=press;bad["key"]=256U;require(!bridge.handleControlMessage(bad.dump()),"Oversized key accepted");
    require(!bridge.handleControlMessage(std::string(65537,' ')),"Unbounded control message accepted");
    bridge.onTransportClosed();
    require(keys.size()==2&&!keys.back().second,"Keyboard was not released on disconnect");
    const std::lock_guard lock(recorder.mutex);
    require(recorder.mouseButtons.back().action==BUTTON_ACTION_RELEASE,"Pointer was not released on disconnect");
    require(recorder.moves.front()==std::pair<std::int16_t,std::int16_t>(4,-6),"Pointer movement changed");
}

void testTuningTextAndHighResolutionScroll()
{
    Recorder recorder;
    MoonlightInputBridge bridge({}, recorder.api(), [](const std::string&) {});
    bridge.setMoonlightSessionActive(true);

    auto tuned = connected(60);
    tuned["tuning"] = Json{{"enabled", true}, {"deadzoneX1000", 200}, {"curveX100", 100},
                           {"invertLeft", 2}, {"invertRight", 0}, {"swapSticks", false},
                           {"triggerThresholdX1000", 0}};
    require(bridge.handleControlMessage(tuned.dump()), "Tuned controller was rejected");

    const auto origin = MoonlightInputBridge::Clock::time_point{};
    require(bridge.handleGamepadMessage(state(60, 1, 0, 0.1, 0.6).dump(), origin),
            "Tuned state was rejected");
    {
        const std::lock_guard lock(recorder.mutex);
        const auto& call = recorder.states.back();
        require(call.leftX == 0, "Deadzone did not neutralise the small X value");
        require(call.leftY >= 16381 && call.leftY <= 16385,
                "Y inversion after deadzone produced the wrong value");
        require(call.leftTrigger == 64,
                "Trigger changed while its threshold was disabled");
    }

    auto neutral = connected(64);
    neutral["tuning"] = Json{{"enabled", true}, {"deadzoneX1000", 0}, {"curveX100", 100},
                             {"invertLeft", 0}, {"invertRight", 0}, {"swapSticks", false},
                             {"triggerThresholdX1000", 0}};
    require(bridge.handleControlMessage(neutral.dump()), "Neutral tuning was rejected");
    require(bridge.handleGamepadMessage(state(64, 1, 0, 0.37, -0.42).dump(), origin),
            "Neutral tuned state was rejected");
    {
        const std::lock_guard lock(recorder.mutex);
        const auto& call = recorder.states.back();
        require(call.leftX >= 12122 && call.leftX <= 12126
                    && call.leftY >= 13760 && call.leftY <= 13764,
                "Neutral tuning was not identical to the original mapping");
    }

    auto swapped = connected(61);
    swapped["tuning"] = Json{{"enabled", true}, {"deadzoneX1000", 0}, {"curveX100", 100},
                             {"invertLeft", 0}, {"invertRight", 0}, {"swapSticks", true},
                             {"triggerThresholdX1000", 500}};
    require(bridge.handleControlMessage(swapped.dump()), "Swapped controller was rejected");
    require(bridge.handleGamepadMessage(state(61, 1, 0, 0.5, 0, 0.25, 0).dump(), origin),
            "Swapped state was rejected");
    {
        const std::lock_guard lock(recorder.mutex);
        const auto& call = recorder.states.back();
        require(call.leftX >= 8190 && call.leftX <= 8194,
                "Swap did not move the right stick to the left");
        require(call.rightX >= 16381 && call.rightX <= 16385,
                "Swap did not move the left stick to the right");
        require(call.leftTrigger == 0 && call.rightTrigger >= 126 && call.rightTrigger <= 130,
                "Trigger threshold did not rescale the analog value");
    }

    auto incomplete = connected(62);
    incomplete["tuning"] = Json{{"enabled", true}, {"deadzoneX1000", 200}};
    require(!bridge.handleControlMessage(incomplete.dump()),
            "Incomplete tuning configuration was accepted");
    auto badCurve = connected(63);
    badCurve["tuning"] = Json{{"enabled", true}, {"deadzoneX1000", 0}, {"curveX100", 10},
                              {"invertLeft", 0}, {"invertRight", 0}, {"swapSticks", false},
                              {"triggerThresholdX1000", 0}};
    require(!bridge.handleControlMessage(badCurve.dump()),
            "Out-of-range tuning curve was accepted");

    const Json text{{"v", 2U}, {"type", "text"}, {"text", "Unicode \u00e7\u00e3 🎮"}};
    require(bridge.handleControlMessage(text.dump()), "UTF-8 text was rejected");
    auto empty = text;
    empty["text"] = "";
    require(!bridge.handleControlMessage(empty.dump()), "Empty text was accepted");
    auto embeddedNul = text;
    embeddedNul["text"] = std::string("a\0b", 3);
    require(!bridge.handleControlMessage(embeddedNul.dump()),
            "Text containing NUL was accepted");
    auto oversized = text;
    oversized["text"] = std::string(4097, 'a');
    require(!bridge.handleControlMessage(oversized.dump()), "Oversized text was accepted");

    Json hires{{"v", 2U}, {"type", "wheel-hires"}, {"x", 120}, {"y", -240}};
    require(bridge.handleControlMessage(hires.dump()),
            "High-resolution scroll was rejected");
    auto fractional = hires;
    fractional["x"] = 1.5;
    require(!bridge.handleControlMessage(fractional.dump()),
            "Fractional high-resolution scroll was accepted");
    auto outOfRange = hires;
    outOfRange["y"] = 40000;
    require(!bridge.handleControlMessage(outOfRange.dump()),
            "Out-of-range high-resolution scroll was accepted");
    {
        const std::lock_guard lock(recorder.mutex);
        require(recorder.texts.size() == 1 && recorder.texts[0] == "Unicode \u00e7\u00e3 🎮",
                "Text was not forwarded unchanged");
        require(recorder.highRes.size() == 2
                    && recorder.highRes[0] == std::pair<std::int16_t, std::int16_t>(1, 120)
                    && recorder.highRes[1] == std::pair<std::int16_t, std::int16_t>(0, -240),
                "High-resolution scroll axes were not forwarded correctly");
    }

    // Cover standard wheel, keyboard repeat/bounds, text rejection, pointer bounds and constructor validation.
    bool ctorThrew = false;
    try {
        gateway::moonlight::MoonlightInputApi emptyApi{};
        gateway::moonlight::MoonlightInputBridge bad({}, emptyApi, {});
    } catch (const std::invalid_argument&) { ctorThrew = true; }
    require(ctorThrew, "Null input API callbacks must throw");
    require(!bridge.handleControlMessage(std::string(70000, ' ')), "Oversized control message must be rejected");
    require(bridge.handleControlMessage(Json{{"v", 2U}, {"type", "wheel"}, {"x", 2}, {"y", -3}}.dump()),
            "Valid wheel scroll accepted");
    require(!bridge.handleControlMessage(Json{{"v", 2U}, {"type", "wheel"}, {"x", 200}, {"y", 0}}.dump()),
            "Out-of-range wheel scroll rejected");
    require(!bridge.handleControlMessage(Json{{"v", 2U}, {"type", "wheel"}, {"x", 1.5}, {"y", 0}}.dump()),
            "Fractional wheel scroll rejected");
    require(!bridge.handleControlMessage(Json{{"v", 2U}, {"type", "keyboard"}, {"key", 0}, {"modifiers", 0}, {"pressed", true}}.dump()),
            "Key 0 rejected");
    require(!bridge.handleControlMessage(Json{{"v", 2U}, {"type", "keyboard"}, {"key", 65}, {"modifiers", 99}, {"pressed", true}}.dump()),
            "Invalid modifiers rejected");
    require(!bridge.handleControlMessage(Json{{"v", 2U}, {"type", "keyboard"}, {"key", 65}, {"modifiers", 0}, {"pressed", true}, {"repeat", true}}.dump()),
            "Repeat on unheld key rejected");
    require(bridge.handleControlMessage(Json{{"v", 2U}, {"type", "keyboard"}, {"key", 65}, {"modifiers", 0}, {"pressed", true}}.dump()),
            "Key press accepted");
    require(bridge.handleControlMessage(Json{{"v", 2U}, {"type", "keyboard"}, {"key", 65}, {"modifiers", 0}, {"pressed", true}}.dump()),
            "Duplicate key press idempotent");
    require(bridge.handleControlMessage(Json{{"v", 2U}, {"type", "keyboard"}, {"key", 65}, {"modifiers", 0}, {"pressed", true}, {"repeat", true}}.dump()),
            "Valid key repeat accepted");
    require(bridge.handleControlMessage(Json{{"v", 2U}, {"type", "keyboard"}, {"key", 65}, {"modifiers", 0}, {"pressed", false}}.dump()),
            "Key release accepted");
    require(!bridge.handleControlMessage(Json{{"v", 2U}, {"type", "text"}, {"text", ""}}.dump()),
            "Empty text rejected");
    require(!bridge.handleControlMessage(Json{{"v", 2U}, {"type", "text"}, {"text", std::string(4097, 'a')}}.dump()),
            "Overlong text rejected");
    require(!bridge.handleControlMessage(Json{{"v", 2U}, {"type", "pointer"}, {"x", 40000}, {"y", 0}, {"buttons", 0}}.dump()),
            "Pointer overflow rejected");
    require(!bridge.handleControlMessage(Json{{"v", 2U}, {"type", "gamepad-connected"}, {"controllerId", 1}, {"id", 123}, {"mapping", "standard"}}.dump()),
            "Non-string gamepad id rejected");
    require(!bridge.handleControlMessage(Json{{"v", 2U}, {"type", "gamepad-connected"}, {"controllerId", 1}, {"id", "pad"}, {"mapping", "standard"}, {"buttons", 100}, {"axes", 4}}.dump()),
            "Excess gamepad buttons rejected");
    require(!bridge.handleControlMessage("not json"), "Invalid JSON rejected");
    require(!bridge.handleControlMessage(Json{{"v", 2U}, {"type", "unknown-ctrl"}}.dump()), "Unknown control type rejected");
    require(bridge.handleControlMessage(Json{{"v", 2U}, {"type", "gamepad-connected"}, {"controllerId", 7}, {"id", "DualSense"}, {"mapping", "standard"}, {"buttons", 17}, {"axes", 4}, {"dualRumble", true}, {"triggerRumble", true}}.dump()),
            "Trigger rumble controller accepted");
    require(bridge.handleControlMessage(Json{{"v", 2U}, {"type", "gamepad-connected"}, {"controllerId", 7}, {"id", "DualSense"}, {"mapping", "standard"}, {"buttons", 17}, {"axes", 4}}.dump()),
            "Reconnecting same controllerId replaces old slot");
    require(bridge.handleControlMessage(Json{{"v", 2U}, {"type", "gamepad-disconnected"}, {"controllerId", 7}}.dump()),
            "Disconnecting controller accepted");
    require(!bridge.handleControlMessage(Json{{"v", 2U}, {"type", "gamepad-disconnected"}, {"controllerId", 999}}.dump()),
            "Disconnecting unknown controller rejected");
    require(!bridge.handleGamepadMessage("not json"), "Invalid JSON gamepad message rejected");
    require(!bridge.handleGamepadMessage(std::string(70000, ' ')), "Oversized gamepad message rejected");
    require(!bridge.handleGamepadMessage(Json{{"v", 2U}, {"type", "gamepad-state"}, {"controllerId", 999}}.dump()),
            "Unknown controllerId gamepad-state rejected");
}

} // namespace

int main()
{
    try {
        testMappings();
        testMultiControllerAndRumble();
        testMouseMode();
        testMouseActivationIgnoresHeldButtons();
        testReliableButtonsAndOptionalMouse();
        testPointerKeyboardCleanup();
        testTuningTextAndHighResolutionScroll();
        std::cout << "Moonlight input bridge v2 tests passed\n";
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "Moonlight input bridge v2 test failed: " << error.what() << '\n';
        return 1;
    }
}
