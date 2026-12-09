#pragma once

#include <cstdint>

namespace platform {

// Target UDP socket buffer bounds (2..4 MiB) for WebRTC media transport.
inline constexpr int kMinMediaUdpBufferBytes = 2 * 1024 * 1024;
inline constexpr int kMaxMediaUdpBufferBytes = 4 * 1024 * 1024;

struct SocketBufferResult {
    int requestedBytes = 0;
    int sendBufferBytes = 0;
    int recvBufferBytes = 0;
    bool appliedSend = false;
    bool appliedRecv = false;
};

int clampMediaUdpBufferBytes(int requestedBytes);
// Applies SO_SNDBUF and SO_RCVBUF with graceful fallback when the OS clamps rmem_max/wmem_max.
SocketBufferResult applyMediaUdpSocketBuffers(int socketFd, int requestedBytes = kMaxMediaUdpBufferBytes);

} // namespace platform
