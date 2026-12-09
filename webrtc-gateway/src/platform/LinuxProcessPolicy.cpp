#include "platform/LinuxProcessPolicy.h"

#ifndef _WIN32
#include <cerrno>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <netinet/in.h>
#endif

namespace platform {

LinuxProcessPolicyScope::LinuxProcessPolicyScope()
{
#ifdef __linux__
    previousSlackNs_ = prctl(PR_GET_TIMERSLACK, 0, 0, 0, 0);
    if (prctl(PR_SET_TIMERSLACK, 1000000L, 0, 0, 0) == 0) {
        timerSlackApplied_ = true;
    }
    errno = 0;
    previousNice_ = getpriority(PRIO_PROCESS, 0);
    if (errno == 0 && setpriority(PRIO_PROCESS, 0, -5) == 0) {
        priorityApplied_ = true;
    }
#endif
}

LinuxProcessPolicyScope::~LinuxProcessPolicyScope()
{
#ifdef __linux__
    if (timerSlackApplied_ && previousSlackNs_ > 0) {
        prctl(PR_SET_TIMERSLACK, previousSlackNs_, 0, 0, 0);
    }
    if (priorityApplied_) {
        setpriority(PRIO_PROCESS, 0, previousNice_);
    }
#endif
}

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
