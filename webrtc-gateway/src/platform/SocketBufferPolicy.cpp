#include "platform/SocketBufferPolicy.h"

#include <algorithm>

#ifdef _WIN32
#include <winsock2.h>
#else
#include <sys/socket.h>
#endif

namespace platform {

int clampMediaUdpBufferBytes(int requestedBytes)
{
    return std::max(kMinMediaUdpBufferBytes, std::min(kMaxMediaUdpBufferBytes, requestedBytes));
}

SocketBufferResult applyMediaUdpSocketBuffers(int socketFd, int requestedBytes)
{
    SocketBufferResult result{};
    result.requestedBytes = clampMediaUdpBufferBytes(requestedBytes);
    if (socketFd < 0) return result;

    int target = result.requestedBytes;
#ifdef _WIN32
    using socklen_type = int;
    auto sock = static_cast<SOCKET>(socketFd);
    result.appliedSend = setsockopt(sock, SOL_SOCKET, SO_SNDBUF, reinterpret_cast<const char*>(&target), sizeof(target)) == 0;
    result.appliedRecv = setsockopt(sock, SOL_SOCKET, SO_RCVBUF, reinterpret_cast<const char*>(&target), sizeof(target)) == 0;
    socklen_type len = sizeof(result.sendBufferBytes);
    if (getsockopt(sock, SOL_SOCKET, SO_SNDBUF, reinterpret_cast<char*>(&result.sendBufferBytes), &len) != 0)
        result.sendBufferBytes = 0;
    len = sizeof(result.recvBufferBytes);
    if (getsockopt(sock, SOL_SOCKET, SO_RCVBUF, reinterpret_cast<char*>(&result.recvBufferBytes), &len) != 0)
        result.recvBufferBytes = 0;
#else
    socklen_t len = sizeof(result.sendBufferBytes);
    result.appliedSend = setsockopt(socketFd, SOL_SOCKET, SO_SNDBUF, &target, sizeof(target)) == 0;
    result.appliedRecv = setsockopt(socketFd, SOL_SOCKET, SO_RCVBUF, &target, sizeof(target)) == 0;
    if (getsockopt(socketFd, SOL_SOCKET, SO_SNDBUF, &result.sendBufferBytes, &len) != 0)
        result.sendBufferBytes = 0;
    len = sizeof(result.recvBufferBytes);
    if (getsockopt(socketFd, SOL_SOCKET, SO_RCVBUF, &result.recvBufferBytes, &len) != 0)
        result.recvBufferBytes = 0;
#endif
    return result;
}

} // namespace platform
