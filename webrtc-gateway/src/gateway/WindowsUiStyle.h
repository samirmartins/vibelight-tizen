#pragma once
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#include <string>
#include <string_view>

namespace gateway::winui {
std::wstring wide(std::string_view value);
std::string utf8(std::wstring_view value);
std::string text(HWND window);
std::wstring certificate(std::string_view fingerprint);
void enableDpiAwareness();
void darkTitleBar(HWND window);
unsigned windowDpi(HWND window);
void showApproval(HWND window, HWND decline);
struct WindowScope {
    HWND window;
    ~WindowScope(){if(IsWindow(window))DestroyWindow(window);}
};

// Shared, event-driven native drawing. No browser, render loop or media hooks.
class Style {
public:
    enum Font { Body, Small, Heading, Brand, Code, Strong, Value, Big, FontCount };
    // Owner-drawn kinds: a status chip (STATIC with SS_OWNERDRAW) and an on/off switch (BUTTON with BS_OWNERDRAW).
    enum ChipKind { ChipIdle = 1, ChipOk, ChipWarning, ChipError };
    static void setChip(HWND control, int kind);
    static void setToggle(HWND control, bool on);
    static bool toggled(HWND control);
    static void setActiveThemeId(const std::string& themeId);
    static std::string activeThemeId();
    HFONT font(Font font) const { return fonts_[font]; }
    // A step marker: a filled circle with a check when done, an outlined circle with its number otherwise.
    void stepMark(HDC dc, const RECT& bounds, bool done, int number) const;
    Style();
    ~Style();
    Style(const Style&)=delete;
    Style& operator=(const Style&)=delete;
    void applyTheme(const std::string& themeId);
    void setDpi(unsigned dpi);
    int px(int value) const;
    HWND add(HWND parent, const wchar_t* type, const wchar_t* label, DWORD flags,
             int id=0, Font font=Body, bool panel=false);
    void place(HWND window, int x, int y, int width, int height, bool visible=true);
    void fonts(HWND parent);
    void panel(HDC dc, const RECT& bounds);
    bool message(UINT message, WPARAM wParam, LPARAM lParam, LRESULT& result);
    HBRUSH background() const { return background_; }
    HBRUSH sidebar() const { return sidebar_; }
    COLORREF accentColor() const { return accentColor_; }
    COLORREF fieldColor() const { return fieldColor_; }
    COLORREF textColor() const { return textColor_; }
    COLORREF mutedColor() const { return mutedColor_; }
private:
    void releaseThemeObjects();
    unsigned dpi_=96;
    HFONT fonts_[FontCount]{};
    COLORREF bgColor_{},sidebarColor_{},panelColor_{},fieldColor_{},textColor_{},mutedColor_{},
        borderColor_{},accentColor_{},buttonColor_{},activeColor_{},primaryColor_{},buttonTextColor_{};
    HBRUSH background_{},sidebar_{},panel_{},field_{},button_{},active_{},primary_{},chips_[4]{};
    HPEN border_{},accent_{};
};
}
