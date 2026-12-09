#pragma once
// Pure shaping functions reused from canonical VibeLight 4.0.4 gamepad.cpp (GPL-3.0).
#include <algorithm>
#include <cmath>

namespace gateway::moonlight {
struct GamepadTuning {
  bool enabled = false;
  float deadzone = 0;
  float curve = 1;
  int invertLeft = 0;
  int invertRight = 0;
  bool swapSticks = false;
  float triggerThreshold = 0;
};

static float ClampAxis(float value) {
  if (!std::isfinite(value)) {
    return 0.0f;
  }
  return std::max(-1.0f, std::min(1.0f, value));
}

static float ClampTrigger(float value) {
  if (!std::isfinite(value)) {
    return 0.0f;
  }
  return std::max(0.0f, std::min(1.0f, value));
}

// Disabled tuning returns the original clamp result. Enabled tuning shapes the
// value after the same clamp, so the neutral configuration is bit-identical.
static float ShapeAxis(const GamepadTuning& tuning, float value) {
  value = ClampAxis(value);
  if (!tuning.enabled) {
    return value;
  }
  const float magnitude = std::fabs(value);
  if (tuning.deadzone > 0.0f) {
    if (magnitude <= tuning.deadzone) {
      return 0.0f;
    }
    value = std::copysign((magnitude - tuning.deadzone) / (1.0f - tuning.deadzone), value);
  }
  if (tuning.curve != 1.0f) {
    value = std::copysign(std::pow(std::fabs(value), tuning.curve), value);
  }
  return value;
}

static float ShapeTrigger(const GamepadTuning& tuning, float value) {
  value = ClampTrigger(value);
  if (!tuning.enabled || tuning.triggerThreshold <= 0.0f) {
    return value;
  }
  if (value <= tuning.triggerThreshold) {
    return 0.0f;
  }
  return (value - tuning.triggerThreshold) / (1.0f - tuning.triggerThreshold);
}

}
