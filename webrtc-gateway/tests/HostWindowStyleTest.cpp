#include "gateway/HostWindowStyle.h"

#include <iostream>
#include <stdexcept>
#include <string>

// The colors and type sizes of the Windows window (WindowsUiStyle.cpp), worked out by hand from its formulas:
// a color mixed from two others is (a * (den - num) + b * num) / den per channel, in whole numbers.
namespace {
using namespace gateway::hoststyle;
void require(bool value, const std::string& message) {
    if (!value) throw std::runtime_error(message);
}
void same(Rgb actual, Rgb expected, const std::string& what) {
    require(actual.r == expected.r && actual.g == expected.g && actual.b == expected.b,
        what + ": " + toHex(actual) + " instead of " + toHex(expected));
}
}

int main() {
    try {
        const auto prism = colorsFor("prism");
        same(prism.background, {11, 13, 18}, "Prism background");
        same(prism.panel, {20, 24, 34}, "Prism panel");
        same(prism.border, {38, 48, 68}, "Prism border");
        same(prism.text, {241, 245, 249}, "Prism text");
        same(prism.muted, {148, 163, 184}, "Prism muted text");
        same(prism.accent, {56, 189, 248}, "Prism accent");
        same(prism.buttonText, {8, 16, 24}, "Prism button text");
        same(prism.sidebar, {8, 10, 14}, "Prism sidebar: the background mixed 1/5 with black");
        same(prism.field, {14, 16, 23}, "Prism field: the background mixed 1/3 with the panel");
        same(prism.primary, {44, 145, 190}, "Prism primary button: the accent mixed 1/4 with the background");
        same(prism.button, {29, 36, 51}, "Prism button: the panel mixed 1/2 with the border");
        same(prism.active, {32, 79, 105}, "Prism pressed and selected button: the accent mixed 2/3 with the panel");
        same(colorsFor("emerald").sidebar, {7, 15, 13}, "Emerald sidebar");
        same(colorsFor("midnight").background, {8, 11, 20}, "Midnight background");
        same(colorsFor("classic").panel, {51, 56, 70}, "Classic panel");
        same(colorsFor("anything else").background, prism.background, "An unknown theme is Prism");
        require(toHex({8, 10, 14}) == "#080a0e", "hex text");
        // Status chips: idle, ok, warning, error.
        using gateway::hostview::Chip;
        same(chipColors(Chip::Idle).back, {33, 55, 76}, "idle chip");
        same(chipColors(Chip::Ok).back, {15, 61, 46}, "ok chip");
        same(chipColors(Chip::Ok).text, {95, 224, 163}, "ok chip text");
        same(chipColors(Chip::Warning).text, {240, 199, 94}, "warning chip text");
        same(chipColors(Chip::Error).back, {61, 23, 23}, "error chip");
        same(chipColors(Chip::Error).text, {240, 138, 138}, "error chip text");
        for (const char* theme : {"prism", "emerald", "midnight", "classic"}) {
            const auto colors = colorsFor(theme);
            // The sidebar chip sits centred above Exit; chips on cards keep to the right edge of their column.
            require(chipLeft(154, 119, true) == 17 && chipLeft(154, 148, true) == 3, "sidebar chip centred");
            require(chipLeft(140, 90, false) == 50, "card chip at the right");
            require(chipLeft(154, 200, true) == 0 && chipLeft(154, 200, false) == 0, "a long label starts at the left edge");
            const auto running = sidebarChipColors(Chip::Ok, colors);
            const auto stopped = sidebarChipColors(Chip::Idle, colors);
            same(running.text, colors.accent, std::string(theme) + " running chip follows the theme accent");
            same(stopped.text, colors.muted, std::string(theme) + " stopped chip uses the muted theme text");
            same(stopped.back, colors.panel, std::string(theme) + " stopped chip uses the theme panel");
            require(toHex(running.back) != toHex(stopped.back), "The states have different backgrounds");
        }
        // Type: sizes in 96-dpi pixels, weights, and which roles use the fixed-width face.
        const int sizes[] = {15, 12, 25, 24, 30, 12, 18, 34};
        const int weights[] = {400, 400, 500, 500, 400, 600, 600, 600};
        for (int role = 0; role < 8; ++role) {
            const auto font = fontFor(static_cast<FontRole>(role));
            require(font.px == sizes[role], "size of role " + std::to_string(role));
            require(font.weight == weights[role], "weight of role " + std::to_string(role));
            require(font.monospace == (role == static_cast<int>(FontRole::Code) || role == static_cast<int>(FontRole::Big)), "face of role " + std::to_string(role));
        }
        require(CardRadius == 3.0 && ButtonRadius == 2.5, "corner radii: a rounded rectangle drawn with a 6 or 5 pixel ellipse");
        // The style sheet carries the palette to the GTK widgets.
        const auto css = windowCss("prism");
        for (const char* expected : {"#0b0d12", "#141822", "#1d2433", "#204f69", "#2c91be", "#38bdf8", "#f1f5f9"})
            require(css.find(expected) != std::string::npos, std::string("the style sheet lacks ") + expected);
        std::cout << "HostWindowStyleTest: palette mixes, chips, type and corners match the Windows window\n";
    } catch (const std::exception& error) {
        std::cerr << "HostWindowStyleTest: " << error.what() << "\n";
        return 1;
    }
}
