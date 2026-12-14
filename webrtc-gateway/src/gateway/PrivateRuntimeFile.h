#pragma once
#include <filesystem>
#include <optional>
#include <string>
#include <string_view>
#include <cstdint>

namespace gateway {
// Windows uses user-bound DPAPI plus a protected file ACL. POSIX is for native tests.
std::optional<std::string> readPrivateRuntimeFile(const std::filesystem::path& path);
void writePrivateRuntimeFile(const std::filesystem::path& path, std::string_view text);
// Restricted, non-DPAPI bytes are used only for public certificates/encrypted PEM.
std::optional<std::string> readRestrictedRuntimeFile(const std::filesystem::path& path);
void writeRestrictedRuntimeFile(const std::filesystem::path& path, std::string_view text);
void ensurePrivateRuntimeDirectory(const std::filesystem::path& path);
// Takes the group's and others' access away from an existing folder of this user. Anything else (a link, a file, another
// owner, Windows) is left as it is, for ensurePrivateRuntimeDirectory to refuse.
void repairPrivateRuntimeDirectory(const std::filesystem::path& path);
class PrivateRuntimeLock {
public:
    explicit PrivateRuntimeLock(const std::filesystem::path& path);
    ~PrivateRuntimeLock();
    PrivateRuntimeLock(const PrivateRuntimeLock&)=delete;
    PrivateRuntimeLock& operator=(const PrivateRuntimeLock&)=delete;
private:
    std::intptr_t handle_=-1;
};
}
