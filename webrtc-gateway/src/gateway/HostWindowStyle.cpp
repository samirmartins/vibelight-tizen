#include "gateway/HostWindowStyle.h"

#include "gateway/ThemePalette.h"

#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <cstring>

namespace gateway::hoststyle {
namespace {
Rgb parseHex(const char* hex, Rgb fallback)
{
    if (!hex || hex[0] != '#' || std::strlen(hex) != 7) return fallback;
    char* end = nullptr;
    const unsigned long value = std::strtoul(hex + 1, &end, 16);
    if (!end || *end != '\0') return fallback;
    return {static_cast<int>((value >> 16) & 0xFF), static_cast<int>((value >> 8) & 0xFF), static_cast<int>(value & 0xFF)};
}
Rgb blend(Rgb a, Rgb b, int num, int den)
{
    const auto channel = [&](int x, int y) { return std::clamp((x * (den - num) + y * num) / den, 0, 255); };
    return {channel(a.r, b.r), channel(a.g, b.g), channel(a.b, b.b)};
}
constexpr ChipColors Chips[] = {
    {{33, 55, 76}, {178, 193, 210}}, {{15, 61, 46}, {95, 224, 163}}, {{61, 51, 15}, {240, 199, 94}}, {{61, 23, 23}, {240, 138, 138}}};
const char* const SansStack = "\"Segoe UI\", \"Selawik\", \"Noto Sans\", \"Cantarell\", \"DejaVu Sans\", sans-serif";
const char* const MonoStack = "\"Consolas\", \"Inconsolata\", \"DejaVu Sans Mono\", monospace";
}

std::string toHex(Rgb color)
{
    char buffer[8];
    std::snprintf(buffer, sizeof buffer, "#%02x%02x%02x", color.r, color.g, color.b);
    return buffer;
}

WindowColors colorsFor(const std::string& themeId)
{
    const auto& palette = themePaletteFor(themeId);
    WindowColors c;
    c.background = parseHex(palette.background, {11, 14, 20});
    c.panel = parseHex(palette.surface, {21, 26, 38});
    c.sidebar = blend(c.background, {0, 0, 0}, 1, 5);
    c.field = blend(c.background, c.panel, 1, 3);
    c.border = parseHex(palette.border, {43, 53, 74});
    c.text = parseHex(palette.text, {241, 245, 249});
    c.muted = parseHex(palette.mutedText, {148, 163, 184});
    c.accent = parseHex(palette.accent, {168, 85, 247});
    c.primary = blend(c.accent, c.background, 1, 4);
    c.button = blend(c.panel, c.border, 1, 2);
    c.active = blend(c.accent, c.panel, 2, 3);
    c.buttonText = parseHex(palette.buttonText, {255, 255, 255});
    return c;
}

ChipColors chipColors(hostview::Chip kind) { return Chips[static_cast<int>(kind)]; }

ChipColors sidebarChipColors(hostview::Chip kind, const WindowColors& colors)
{
    if (kind == hostview::Chip::Ok) return {blend(colors.sidebar, colors.accent, 1, 5), colors.accent};
    return {colors.panel, colors.muted};
}

FontSpec fontFor(FontRole role)
{
    constexpr int sizes[] = {15, 12, 25, 24, 30, 12, 18, 34};
    const int index = static_cast<int>(role);
    const bool semibold = role == FontRole::Strong || role == FontRole::Value || role == FontRole::Big;
    const bool medium = role == FontRole::Heading || role == FontRole::Brand;
    return {sizes[index], semibold ? 600 : medium ? 500 : 400, role == FontRole::Code || role == FontRole::Big};
}

std::string windowCss(const std::string& themeId)
{
    const auto c = colorsFor(themeId);
    const auto hex = [](Rgb color) { return toHex(color); };
    std::string css;
    const auto add = [&](const std::string& text) { css += text; css += '\n'; };
    add("window.vl { background-color: " + hex(c.background) + "; }");
    // Every label draws over the window, a sidebar or a card, so its own background is clear.
    add(".vl-label { color: " + hex(c.text) + "; background: transparent; padding: 0; }");
    add(".vl-label:disabled { color: " + hex(c.muted) + "; }");
    const char* const names[] = {"body", "small", "heading", "brand", "code", "strong", "value", "big"};
    for (int role = 0; role < 8; ++role) {
        const auto font = fontFor(static_cast<FontRole>(role));
        add(std::string(".vl-") + names[role] + " { font-family: " + (font.monospace ? MonoStack : SansStack) + "; font-size: "
            + std::to_string(font.px) + "px; font-weight: " + std::to_string(font.weight) + "; }");
    }
    add("button.vl-button { background-image: none; background-color: " + hex(c.button) + "; color: " + hex(c.text) + "; border: 1px solid "
        + hex(c.border) + "; border-radius: 2.5px; padding: 0; min-width: 0; min-height: 0; box-shadow: none; text-shadow: none; outline-offset: -4px; }");
    add("button.vl-button:focus { outline: 1px dotted " + hex(c.text) + "; }");
    add("button.vl-button.vl-primary { background-color: " + hex(c.primary) + "; color: " + hex(c.buttonText) + "; border-color: " + hex(c.accent) + "; }");
    add("button.vl-button.vl-selected { background-color: " + hex(c.active) + "; border-color: " + hex(c.accent) + "; }");
    add("button.vl-button:active { background-color: " + hex(c.active) + "; }");
    add("button.vl-button:disabled { color: " + hex(c.muted) + "; }");
    add("entry.vl-field { background-image: none; background-color: " + hex(c.field) + "; color: " + hex(c.text) + "; border: 1px solid " + hex(c.border)
        + "; border-radius: 0; box-shadow: none; padding: 0 4px; min-height: 0; caret-color: " + hex(c.text) + "; }");
    add("entry.vl-readonly { background-color: " + hex(c.panel) + "; border-color: " + hex(c.panel) + "; padding: 0; }");
    add("combobox.vl-field button.combo { background-image: none; background-color: " + hex(c.field) + "; color: " + hex(c.text)
        + "; border: 1px solid " + hex(c.border) + "; border-radius: 0; box-shadow: none; padding: 0 4px; min-height: 0; }");
    add("combobox.vl-field button.combo:disabled { color: " + hex(c.muted) + "; }");
    add("menu, .popup menu { background-color: " + hex(c.field) + "; color: " + hex(c.text) + "; border: 1px solid " + hex(c.border) + "; }");
    add("menuitem { color: " + hex(c.text) + "; }");
    add("menuitem:hover { background-color: " + hex(c.active) + "; }");
    return css;
}

} // namespace gateway::hoststyle
