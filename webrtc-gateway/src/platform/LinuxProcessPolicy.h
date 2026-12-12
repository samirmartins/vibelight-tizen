#pragma once

namespace platform {

// Linux media socket QoS: DSCP AudioVideo (CS5/EF) via IP_TOS + SO_PRIORITY without requiring root.
bool applyLinuxMediaQoS(int socketFd);

} // namespace platform
