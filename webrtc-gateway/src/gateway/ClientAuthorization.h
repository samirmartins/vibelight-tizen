#pragma once

#include <array>
#include <filesystem>
#include <string_view>
#include <string>

namespace gateway {

// This is bearer authorization inside authenticated TLS, not a replacement for TLS.
class ClientAuthorization {
public:
    explicit ClientAuthorization(std::string_view hexadecimalToken);
    static ClientAuthorization fromFile(const std::filesystem::path& path);
    static ClientAuthorization fromDigest(std::string_view hexadecimalDigest);
    std::string digestHex() const;
    bool accepts(std::string_view hexadecimalToken) const noexcept;
private:
    ClientAuthorization() = default;
    std::array<unsigned char, 32> digest_{};
};

} // namespace gateway
