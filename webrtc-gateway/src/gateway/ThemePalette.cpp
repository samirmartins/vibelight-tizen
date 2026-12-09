#include "gateway/ThemePalette.h"

namespace gateway {

namespace {
constexpr ThemePalette kPrism{
    "prism", "#0b0d12", "#141822", "#263044", "#f1f5f9", "#94a3b8", "#38bdf8", "#fb923c", "#081018"
};
constexpr ThemePalette kEmerald{
    "emerald", "#091311", "#10211d", "#1f3d36", "#ecfdf5", "#94b8ad", "#10b981", "#34d399", "#051a14"
};
constexpr ThemePalette kMidnight{
    "midnight", "#080b14", "#111626", "#232c45", "#eef2ff", "#9aa5c4", "#818cf8", "#38bdf8", "#0b0f1c"
};
constexpr ThemePalette kClassic{
    "classic", "#282c38", "#333846", "#454c5e", "#f8fafc", "#cbd5e1", "#38bdf8", "#60a5fa", "#0f172a"
};
} // namespace

const ThemePalette& themePaletteFor(const std::string& themeId)
{
    if (themeId == "emerald") return kEmerald;
    if (themeId == "midnight") return kMidnight;
    if (themeId == "classic") return kClassic;
    return kPrism;
}

std::string gtkCssForTheme(const std::string& themeId)
{
    const auto& p = themePaletteFor(themeId);
    std::string css;
    css += "window, dialog { background-color: ";
    css += p.background;
    css += "; color: ";
    css += p.text;
    css += "; }\n";
    css += ".card, frame, box.surface { background-color: ";
    css += p.surface;
    css += "; border: 1px solid ";
    css += p.border;
    css += "; border-radius: 10px; }\n";
    css += ".muted { color: ";
    css += p.mutedText;
    css += "; }\n";
    css += "button.suggested-action { background-color: ";
    css += p.accent;
    css += "; color: ";
    css += p.buttonText;
    css += "; font-weight: 700; border-radius: 8px; }\n";
    return css;
}

} // namespace gateway
