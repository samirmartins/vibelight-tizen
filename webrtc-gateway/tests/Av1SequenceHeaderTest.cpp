#include "media/Av1SequenceHeader.h"

#include <cstdint>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <iterator>
#include <span>
#include <stdexcept>
#include <string>
#include <vector>

namespace {

void require(bool condition, const std::string& message)
{
    if (!condition) {
        throw std::runtime_error(message);
    }
}

std::vector<std::uint8_t> readObus(const char* name)
{
    const auto path = std::filesystem::path(__FILE__).parent_path() / "fixtures" / name;
    std::ifstream input(path, std::ios::binary);
    if (!input) {
        throw std::runtime_error("Cannot read AV1 fixture " + path.string());
    }
    return {std::istreambuf_iterator<char>(input), std::istreambuf_iterator<char>()};
}

} // namespace

int main()
{
    try {
        const auto main8 = gateway::parseAv1SequenceHeader(readObus("av1-main8.obu"));
        require(main8 && main8->profile == 0 && main8->bitDepth == 8
                    && main8->chromaFormatIdc == 1,
                "AV1 Main 8-bit 4:2:0 fixture did not parse as expected");
        require(!main8->isMain10_420(),
                "An 8-bit AV1 sequence was accepted as Main10");

        const auto main10 = gateway::parseAv1SequenceHeader(readObus("av1-main10.obu"));
        require(main10 && main10->profile == 0 && main10->bitDepth == 10
                    && main10->chromaFormatIdc == 1,
                "AV1 Main10 4:2:0 fixture did not parse as expected");
        require(main10->isMain10_420(),
                "Main10 AV1 sequence was not recognised as Main10 4:2:0");

        require(!gateway::parseAv1SequenceHeader(std::span<const std::uint8_t>{}),
                "Empty AV1 data was accepted as a sequence header");
        const std::vector<std::uint8_t> truncated{0x12, 0x00, 0x0a};
        require(!gateway::parseAv1SequenceHeader(truncated),
                "Truncated AV1 data was accepted as a sequence header");
        const std::vector<std::uint8_t> garbage(16, 0x00);
        require(!gateway::parseAv1SequenceHeader(garbage),
                "Garbage was accepted as an AV1 sequence header");

        std::cout << "AV1 sequence header tests passed\n";
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "AV1 sequence header test failed: " << error.what() << '\n';
        return 1;
    }
}
