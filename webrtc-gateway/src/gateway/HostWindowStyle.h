#pragma once

#include "gateway/HostViewModel.h"

#include <string>

namespace gateway::hoststyle {

// The colors, type and corners of the gateway window, as the Windows window computes them (WindowsUiStyle.cpp), with no
// operating-system calls, so that the Linux window can draw the same window.
struct Rgb { int r = 0, g = 0, b = 0; };
std::string toHex(Rgb color); // "#rrggbb"

struct WindowColors {
    Rgb background, sidebar, panel, field, border, text, muted, accent, primary, button, active, buttonText;
};
// An unknown theme is Prism.
WindowColors colorsFor(const std::string& themeId);

struct ChipColors { Rgb back, text; };
ChipColors chipColors(hostview::Chip kind);
ChipColors sidebarChipColors(hostview::Chip kind, const WindowColors& colors);
// Where a chip of this width starts inside its box: centred in the sidebar (above Exit), at the right edge on cards.
inline int chipLeft(int box, int pill, bool sidebar) { return pill >= box ? 0 : sidebar ? (box - pill) / 2 : box - pill; }

enum class FontRole { Body, Small, Heading, Brand, Code, Strong, Value, Big };
struct FontSpec { int px = 0, weight = 400; bool monospace = false; };
FontSpec fontFor(FontRole role);

// A rounded rectangle drawn with a 6 (card) or 5 (button) pixel ellipse has a corner radius of half of it.
inline constexpr double CardRadius = 3.0, ButtonRadius = 2.5;

// The style sheet that gives GTK widgets this window's colors, type and corners.
std::string windowCss(const std::string& themeId);

} // namespace gateway::hoststyle
