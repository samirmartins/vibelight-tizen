#include "gateway/ThemePalette.h"

#include <iostream>
#include <stdexcept>
#include <string>

namespace {
void require(bool cond, const char* msg) {
    if (!cond) throw std::runtime_error(msg);
}
}

int main() {
    using namespace gateway;
    try {
        require(std::string(themePaletteFor("prism").id) == "prism", "Prism palette");
        require(std::string(themePaletteFor("emerald").id) == "emerald", "Emerald palette");
        require(std::string(themePaletteFor("midnight").id) == "midnight", "Midnight palette");
        require(std::string(themePaletteFor("classic").id) == "classic", "Classic palette");
        require(std::string(themePaletteFor("unknown").id) == "prism", "Unknown falls back to Prism");
        for (const char* id : {"prism", "emerald", "midnight", "classic"}) {
            const auto css = gtkCssForTheme(id);
            require(css.find("window, dialog") != std::string::npos, "CSS styles window");
            require(css.find(themePaletteFor(id).accent) != std::string::npos, "CSS includes accent color");
        }
    } catch (const std::exception& e) {
        std::cerr << "ThemePaletteTest failed: " << e.what() << '\n';
        return 1;
    }
    std::cout << "ThemePaletteTest passed\n";
    return 0;
}
