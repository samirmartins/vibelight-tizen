#include "platform/LinuxProcessPolicy.h"

#ifndef _WIN32
#include <sys/socket.h>
#include <netinet/in.h>
#endif

namespace platform {

bool applyLinuxMediaQoS(int socketFd)
{
#ifdef __linux__
    if (socketFd < 0) return false;
    // DSCP AudioVideo (CS5 = 40 -> TOS 0xa0)
    int tos = 0xa0;
    bool ok = setsockopt(socketFd, IPPROTO_IP, IP_TOS, &tos, sizeof(tos)) == 0;
    int prio = 5;
    if (setsockopt(socketFd, SOL_SOCKET, SO_PRIORITY, &prio, sizeof(prio)) == 0) {
        ok = true;
    }
    return ok;
#else
    (void)socketFd;
    return false;
#endif
}

} // namespace platform
