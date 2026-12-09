#include "gateway/ClientAuthorization.h"

#include <fstream>
#include <stdexcept>
#include <string>
#include <openssl/crypto.h>
#include <openssl/sha.h>

namespace gateway {
namespace {
bool digestToken(std::string_view value, std::array<unsigned char, 32>& digest) {
    if (value.size() != 64) return false;
    for (const char byte : value) {
        if (!((byte >= '0' && byte <= '9') || (byte >= 'a' && byte <= 'f'))) return false;
    }
    return SHA256(reinterpret_cast<const unsigned char*>(value.data()), value.size(),
                  digest.data()) != nullptr;
}
}

ClientAuthorization::ClientAuthorization(std::string_view token) {
    if (!digestToken(token, digest_)) {
        throw std::invalid_argument("A private, random 256-bit hexadecimal client token is required");
    }
}

ClientAuthorization ClientAuthorization::fromFile(const std::filesystem::path& path) {
    std::ifstream input(path, std::ios::binary);
    std::string token(67, '\0');
    if (!input) throw std::runtime_error("Unable to open the private client token file");
    input.read(token.data(), static_cast<std::streamsize>(token.size()));
    token.resize(static_cast<std::size_t>(input.gcount()));
    if (!input.eof()) throw std::runtime_error("Invalid client token file length");
    if (!token.empty() && token.back() == '\n') token.pop_back();
    if (!token.empty() && token.back() == '\r') token.pop_back();
    try {
        ClientAuthorization result(token);
        OPENSSL_cleanse(token.data(), token.size());
        return result;
    } catch (...) {
        OPENSSL_cleanse(token.data(), token.size());
        throw;
    }
}

bool ClientAuthorization::accepts(std::string_view token) const noexcept {
    std::array<unsigned char, 32> candidate{};
    return digestToken(token, candidate)
        && CRYPTO_memcmp(candidate.data(), digest_.data(), digest_.size()) == 0;
}

ClientAuthorization ClientAuthorization::fromDigest(std::string_view hex) {
    if (hex.size() != 64) throw std::invalid_argument("Invalid authorization digest");
    auto digit = [](char c) -> unsigned {
        if (c >= '0' && c <= '9') return c - '0';
        if (c >= 'a' && c <= 'f') return c - 'a' + 10;
        throw std::invalid_argument("Invalid authorization digest");
    };
    ClientAuthorization result;
    for (std::size_t i = 0; i < result.digest_.size(); ++i)
        result.digest_[i] = static_cast<unsigned char>(16 * digit(hex[2*i]) + digit(hex[2*i+1]));
    return result;
}

std::string ClientAuthorization::digestHex() const {
    constexpr char hex[] = "0123456789abcdef";
    std::string result;
    for (auto byte : digest_) { result += hex[byte >> 4]; result += hex[byte & 15]; }
    return result;
}
} // namespace gateway
