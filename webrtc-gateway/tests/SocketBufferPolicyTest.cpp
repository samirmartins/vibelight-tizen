#include "platform/SocketBufferPolicy.h"

#include <iostream>
#include <stdexcept>
#include <sys/socket.h>
#include <unistd.h>

namespace {
void require(bool cond, const char* msg) {
    if (!cond) throw std::runtime_error(msg);
}
}

int main() {
    using namespace platform;
    try {
        require(clampMediaUdpBufferBytes(1024) == kMinMediaUdpBufferBytes, "Clamp below 2 MiB to 2 MiB");
        require(clampMediaUdpBufferBytes(3 * 1024 * 1024) == 3 * 1024 * 1024, "Keep 3 MiB in range");
        require(clampMediaUdpBufferBytes(64 * 1024 * 1024) == kMaxMediaUdpBufferBytes, "Clamp above 4 MiB to 4 MiB");

        const auto invalid = applyMediaUdpSocketBuffers(-1, kMaxMediaUdpBufferBytes);
        require(!invalid.appliedSend && !invalid.appliedRecv, "Invalid fd fails safely");

        int fd = socket(AF_INET, SOCK_DGRAM, 0);
        require(fd >= 0, "Create UDP socket");
        const auto res = applyMediaUdpSocketBuffers(fd, kMaxMediaUdpBufferBytes);
        close(fd);
        require(res.requestedBytes == kMaxMediaUdpBufferBytes, "Requested 4 MiB");
        require(res.appliedSend && res.appliedRecv, "setsockopt succeeds with OS clamp fallback");
        require(res.sendBufferBytes > 0 && res.recvBufferBytes > 0, "Effective OS buffer sizes reported");
    } catch (const std::exception& e) {
        std::cerr << "SocketBufferPolicyTest failed: " << e.what() << '\n';
        return 1;
    }
    std::cout << "SocketBufferPolicyTest passed\n";
    return 0;
}
