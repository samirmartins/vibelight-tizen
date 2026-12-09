#pragma once

#include <string>

namespace gateway {

struct ThemePalette {
    const char* id;
    const char* background;
    const char* surface;
    const char* border;
    const char* text;
    const char* mutedText;
    const char* accent;
    const char* accentAlt;
    const char* buttonText;
};

const ThemePalette& themePaletteFor(const std::string& themeId);
std::string gtkCssForTheme(const std::string& themeId);

} // namespace gateway
