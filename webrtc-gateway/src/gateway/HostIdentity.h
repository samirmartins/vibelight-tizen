#pragma once
#include <filesystem>
#include <string>
namespace gateway {
enum class IdentityRecovery { Unchanged, Completed, PreservedIncomplete };
struct HostIdentity {
    std::filesystem::path bundle;
    std::string password;
    std::string fingerprint;
    static HostIdentity loadOrCreate(const std::filesystem::path& privateRoot);
    static IdentityRecovery recoverInterruptedSetup(const std::filesystem::path& privateRoot);
};
}
