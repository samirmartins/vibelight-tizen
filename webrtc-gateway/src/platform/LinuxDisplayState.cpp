#include "platform/WindowsDisplayState.h"

#include <sstream>

// The Linux gateway does not read the host's display: a compositor offers no common way to ask for the mode and the HDR
// state of the primary display. Callers treat "unavailable" as a normal answer (it is logged, and HDR is refused unless the
// gateway was told to accept an unreadable display).
namespace gateway::platform {

std::optional<WindowsDisplayState> primaryWindowsDisplayState() { return std::nullopt; }

std::string formatWindowsDisplayState(const WindowsDisplayState& state)
{
    std::ostringstream output;
    output << state.deviceName << ' ' << state.width << 'x' << state.height << " @ " << state.refreshRate << " Hz, HDR "
           << (state.hdrEnabled ? "ENABLED" : "DISABLED") << " (supported: " << (state.hdrSupported ? "yes" : "no") << ')';
    return output.str();
}

} // namespace gateway::platform
