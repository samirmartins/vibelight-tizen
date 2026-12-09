#include "moonlight/input/ControllerTuning.h"

#include <cmath>
#include <iostream>
#include <limits>
#include <stdexcept>
#include <string>

namespace {

void require(bool condition, const std::string& message)
{
    if (!condition) {
        throw std::runtime_error(message);
    }
}

bool close(float left, float right)
{
    return std::fabs(left - right) < 1e-4f;
}

} // namespace

int main()
{
    try {
        gateway::moonlight::GamepadTuning tuning;
        require(gateway::moonlight::ShapeAxis(tuning, 1.7f) == 1.0f
                    && gateway::moonlight::ShapeAxis(tuning, -1.7f) == -1.0f,
                "Disabled tuning did not clamp to the original axis range");
        require(gateway::moonlight::ShapeAxis(
                    tuning, std::numeric_limits<float>::quiet_NaN())
                    == 0.0f,
                "Non-finite axis value was not neutralised");
        require(gateway::moonlight::ShapeTrigger(tuning, 0.37f) == 0.37f
                    && gateway::moonlight::ShapeTrigger(tuning, -1.0f) == 0.0f
                    && gateway::moonlight::ShapeTrigger(tuning, 2.0f) == 1.0f,
                "Disabled tuning changed trigger clamping");

        gateway::moonlight::GamepadTuning shaped;
        shaped.enabled = true;
        shaped.deadzone = 0.2f;
        require(gateway::moonlight::ShapeAxis(shaped, 0.1f) == 0.0f,
                "Deadzone did not neutralise a small axis value");
        require(close(gateway::moonlight::ShapeAxis(shaped, 0.6f), 0.5f),
                "Deadzone rescaling is not (v - dz) / (1 - dz)");
        require(close(gateway::moonlight::ShapeAxis(shaped, -0.6f), -0.5f),
                "Deadzone rescaling lost the axis sign");
        require(gateway::moonlight::ShapeAxis(shaped, 0.2f) == 0.0f,
                "Value exactly at the deadzone edge was not neutralised");

        shaped.curve = 2.0f;
        require(close(gateway::moonlight::ShapeAxis(shaped, 0.6f), 0.25f),
                "Exponential curve was not applied after the deadzone");
        shaped.curve = 0.5f;
        shaped.deadzone = 0.0f;
        require(close(gateway::moonlight::ShapeAxis(shaped, 0.25f), 0.5f),
                "Square-root curve was not applied");

        gateway::moonlight::GamepadTuning triggers;
        triggers.enabled = true;
        triggers.triggerThreshold = 0.2f;
        require(gateway::moonlight::ShapeTrigger(triggers, 0.1f) == 0.0f
                    && gateway::moonlight::ShapeTrigger(triggers, 0.2f) == 0.0f,
                "Trigger threshold did not neutralise values at or below it");
        require(close(gateway::moonlight::ShapeTrigger(triggers, 0.6f), 0.5f),
                "Trigger threshold rescaling is not (v - t) / (1 - t)");
        require(gateway::moonlight::ShapeTrigger(triggers, 1.0f) == 1.0f,
                "Trigger threshold changed the maximum value");
        require(gateway::moonlight::ShapeTrigger(
                    triggers, std::numeric_limits<float>::infinity())
                    == 0.0f,
                "Non-finite trigger value was not neutralised");

        std::cout << "Controller tuning tests passed\n";
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "Controller tuning test failed: " << error.what() << '\n';
        return 1;
    }
}
