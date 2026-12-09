#include "gateway/TvLabels.h"

#include <filesystem>
#include <iostream>
#include <stdexcept>
#include <string>

namespace {
void require(bool value, const std::string& message) {
    if (!value) throw std::runtime_error(message);
}
}

int main() {
    using namespace gateway;
    try {
        const auto folder = std::filesystem::temp_directory_path() / "vibelight-tv-labels-test";
        std::filesystem::remove_all(folder);
        std::filesystem::create_directories(folder);
        const auto file = folder / "tv-labels.private";
        const std::string a(32, 'a'), b(32, 'b');
        {
            TvLabels labels(file);
            require(labels.all().empty(), "Starts empty");
            labels.paired(a, 1000);
            require(labels.all().at(a).pairedAt == 1000 && labels.all().at(a).lastSeen == 1000, "Pairing records the time");
            require(labels.all().at(a).name.empty(), "A new TV has no name yet");
            labels.rename(a, "  Living room TV  ");
            require(labels.all().at(a).name == "Living room TV", "Names are trimmed");
            require(labels.seen(a, 1030) == false, "A visit inside a minute is not written");
            require(labels.seen(a, 1061) == true && labels.all().at(a).lastSeen == 1061, "A later visit is written");
            require(labels.seen(b, 2000) == true && labels.all().at(b).pairedAt == 0, "A TV paired before labels existed gets a record");
        }
        {
            TvLabels again(file);
            require(again.all().at(a).name == "Living room TV" && again.all().at(a).lastSeen == 1061, "Labels persist");
            again.forget(a);
            require(!again.all().contains(a), "Revoking forgets the label");
        }
        TvLabels check(file);
        for (const char* bad : {"", "   ", "Tab\there", "line\nbreak", "a name that is far too long to fit on one line"}) {
            bool rejected = false;
            try { check.rename(b, bad); } catch (const std::invalid_argument&) { rejected = true; }
            require(rejected, std::string("Name must be rejected: ") + bad);
        }
        for (const std::string& id : {std::string("short"), std::string(32, 'g'), std::string(32, 'A')}) {
            bool rejected = false;
            try { check.paired(id, 1); } catch (const std::invalid_argument&) { rejected = true; }
            require(rejected, "Only lower-case 32-hex device ids are accepted: " + id);
        }
        check.rename(b, "Quarto · TV");
        require(TvLabels(file).all().at(b).name == "Quarto · TV", "UTF-8 names are kept");
        std::filesystem::remove_all(folder);
    } catch (const std::exception& error) {
        std::cerr << "TvLabelsTest failed: " << error.what() << '\n';
        return 1;
    }
    std::cout << "TvLabelsTest passed\n";
    return 0;
}
