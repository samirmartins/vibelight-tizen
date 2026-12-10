#include "gateway/WindowsUiStyle.h"
#include "gateway/ThemePalette.h"
#include <algorithm>
#include <cstdlib>
#include <cstring>
#include <cwchar>
#include <mutex>
#include <stdexcept>

namespace gateway::winui {
namespace {
constexpr auto FontProperty=L"VibeLightFont",PanelProperty=L"VibeLightPanel",ChipProperty=L"VibeLightChip",ToggleProperty=L"VibeLightToggle";
// Chip colors by kind (idle, ok, warning, error): background and text.
constexpr COLORREF ChipBack[]={RGB(33,55,76),RGB(15,61,46),RGB(61,51,15),RGB(61,23,23)};
constexpr COLORREF ChipText[]={RGB(178,193,210),RGB(95,224,163),RGB(240,199,94),RGB(240,138,138)};

COLORREF parseHexColor(const char* hex, COLORREF fallback) {
    if (!hex || hex[0] != '#' || std::strlen(hex) != 7) return fallback;
    char* end = nullptr;
    const unsigned long v = std::strtoul(hex + 1, &end, 16);
    if (!end || *end != '\0') return fallback;
    return RGB((v >> 16) & 0xFF, (v >> 8) & 0xFF, v & 0xFF);
}
COLORREF blendColor(COLORREF a, COLORREF b, int num, int den) {
    const int r = (GetRValue(a) * (den - num) + GetRValue(b) * num) / den;
    const int g = (GetGValue(a) * (den - num) + GetGValue(b) * num) / den;
    const int bl = (GetBValue(a) * (den - num) + GetBValue(b) * num) / den;
    return RGB(std::clamp(r, 0, 255), std::clamp(g, 0, 255), std::clamp(bl, 0, 255));
}
std::mutex g_themeMutex;
std::string g_activeThemeId = "prism";
}
std::wstring wide(std::string_view value){
    if(value.empty())return {};
    const int count=MultiByteToWideChar(CP_UTF8,MB_ERR_INVALID_CHARS,value.data(),static_cast<int>(value.size()),nullptr,0);
    if(!count)return L"Invalid text";
    std::wstring result(count,0);
    MultiByteToWideChar(CP_UTF8,MB_ERR_INVALID_CHARS,value.data(),static_cast<int>(value.size()),result.data(),count);
    return result;
}
std::string text(HWND window){
    const int count=GetWindowTextLengthW(window);std::wstring value(count+1,0);
    GetWindowTextW(window,value.data(),count+1);value.resize(count);
    return utf8(value);
}
std::string utf8(std::wstring_view value){
    if(value.empty())return {};
    const int count=static_cast<int>(value.size());
    const int bytes=WideCharToMultiByte(CP_UTF8,WC_ERR_INVALID_CHARS,value.data(),count,nullptr,0,nullptr,nullptr);
    if(!bytes)throw std::invalid_argument("Invalid Windows text");
    std::string result(bytes,0);WideCharToMultiByte(CP_UTF8,WC_ERR_INVALID_CHARS,value.data(),count,result.data(),bytes,nullptr,nullptr);
    return result;
}
std::wstring certificate(std::string_view fingerprint){
    std::wstring result;
    for(std::size_t i=0;i<fingerprint.size();++i){
        if(i&&i%8==0)result+=i==32?L"\r\n":L" ";result+=static_cast<wchar_t>(fingerprint[i]);
    }
    return result;
}
void enableDpiAwareness(){
    using SetAwareness=BOOL(WINAPI*)(HANDLE);
    const auto set=reinterpret_cast<SetAwareness>(GetProcAddress(GetModuleHandleW(L"user32.dll"),"SetProcessDpiAwarenessContext"));
    if(set)set(reinterpret_cast<HANDLE>(static_cast<INT_PTR>(-4)));else SetProcessDPIAware();
}
unsigned windowDpi(HWND window){
    using GetDpi=UINT(WINAPI*)(HWND);
    const auto get=reinterpret_cast<GetDpi>(GetProcAddress(GetModuleHandleW(L"user32.dll"),"GetDpiForWindow"));
    if(get){const auto dpi=get(window);if(dpi)return dpi;}
    HDC dc=GetDC(window);const auto dpi=dc?GetDeviceCaps(dc,LOGPIXELSX):96;if(dc)ReleaseDC(window,dc);
    return dpi>0?static_cast<unsigned>(dpi):96;
}
void darkTitleBar(HWND window){
    // Load optional Windows chrome support only from the system directory.
    const HMODULE library=LoadLibraryExW(L"dwmapi.dll",nullptr,LOAD_LIBRARY_SEARCH_SYSTEM32);
    if(!library)return;
    using SetAttribute=HRESULT(WINAPI*)(HWND,DWORD,LPCVOID,DWORD);
    const auto set=reinterpret_cast<SetAttribute>(GetProcAddress(library,"DwmSetWindowAttribute"));
    BOOL dark=TRUE;if(set&&FAILED(set(window,20,&dark,sizeof(dark))))set(window,19,&dark,sizeof(dark));
    FreeLibrary(library);
}
void showApproval(HWND window,HWND decline){
    // A separate top-level window remains visible even when the manager is minimized.
    ShowWindow(window,SW_RESTORE);
    SetWindowPos(window,HWND_TOPMOST,0,0,0,0,SWP_NOMOVE|SWP_NOSIZE|SWP_SHOWWINDOW);
    if(!SetForegroundWindow(window)){
        FLASHWINFO flash{sizeof(flash),window,FLASHW_TRAY,3,0};FlashWindowEx(&flash);
    }
    SetFocus(decline);
}
void Style::setActiveThemeId(const std::string& themeId){
    const std::lock_guard lock(g_themeMutex);
    g_activeThemeId = themePaletteFor(themeId).id;
}
std::string Style::activeThemeId(){
    const std::lock_guard lock(g_themeMutex);
    return g_activeThemeId;
}
Style::Style():chips_{CreateSolidBrush(ChipBack[0]),CreateSolidBrush(ChipBack[1]),CreateSolidBrush(ChipBack[2]),CreateSolidBrush(ChipBack[3])}{
    applyTheme(activeThemeId());
    setDpi(96);
}
void Style::releaseThemeObjects(){
    for(auto* brush:{&background_,&sidebar_,&panel_,&field_,&button_,&active_,&primary_}){if(*brush){DeleteObject(*brush);*brush=nullptr;}}
    if(border_){DeleteObject(border_);border_=nullptr;}
    if(accent_){DeleteObject(accent_);accent_=nullptr;}
}
void Style::applyTheme(const std::string& themeId){
    releaseThemeObjects();
    const auto& p = gateway::themePaletteFor(themeId);
    bgColor_ = parseHexColor(p.background, RGB(11,14,20));
    panelColor_ = parseHexColor(p.surface, RGB(21,26,38));
    sidebarColor_ = blendColor(bgColor_, RGB(0,0,0), 1, 5);
    fieldColor_ = blendColor(bgColor_, panelColor_, 1, 3);
    borderColor_ = parseHexColor(p.border, RGB(43,53,74));
    textColor_ = parseHexColor(p.text, RGB(241,245,249));
    mutedColor_ = parseHexColor(p.mutedText, RGB(148,163,184));
    accentColor_ = parseHexColor(p.accent, RGB(168,85,247));
    primaryColor_ = blendColor(accentColor_, bgColor_, 1, 4);
    buttonColor_ = blendColor(panelColor_, borderColor_, 1, 2);
    activeColor_ = blendColor(accentColor_, panelColor_, 2, 3);
    buttonTextColor_ = parseHexColor(p.buttonText, RGB(255,255,255));
    background_ = CreateSolidBrush(bgColor_);
    sidebar_ = CreateSolidBrush(sidebarColor_);
    panel_ = CreateSolidBrush(panelColor_);
    field_ = CreateSolidBrush(fieldColor_);
    button_ = CreateSolidBrush(buttonColor_);
    active_ = CreateSolidBrush(activeColor_);
    primary_ = CreateSolidBrush(primaryColor_);
    border_ = CreatePen(PS_SOLID, 1, borderColor_);
    accent_ = CreatePen(PS_SOLID, 1, accentColor_);
}
void Style::setChip(HWND control,int kind){
    if(!control)return;SetPropW(control,ChipProperty,reinterpret_cast<HANDLE>(static_cast<INT_PTR>(kind)));InvalidateRect(control,nullptr,TRUE);}
void Style::setToggle(HWND control,bool on){
    if(!control)return;SetPropW(control,ToggleProperty,reinterpret_cast<HANDLE>(static_cast<INT_PTR>(on?2:1)));InvalidateRect(control,nullptr,TRUE);}
bool Style::toggled(HWND control){return control&&reinterpret_cast<INT_PTR>(GetPropW(control,ToggleProperty))==2;}
void Style::stepMark(HDC dc,const RECT& bounds,bool done,int number)const{
    const auto brush=done?chips_[1]:button_;const auto pen=CreatePen(PS_SOLID,1,done?ChipBack[1]:borderColor_);
    const auto oldBrush=SelectObject(dc,brush),oldPen=SelectObject(dc,pen);
    Ellipse(dc,bounds.left,bounds.top,bounds.right,bounds.bottom);
    SelectObject(dc,oldBrush);SelectObject(dc,oldPen);DeleteObject(pen);
    SetBkMode(dc,TRANSPARENT);SetTextColor(dc,done?ChipText[1]:mutedColor_);const auto oldFont=SelectObject(dc,fonts_[Strong]);
    const std::wstring label=done?std::wstring(L"\x2713"):std::to_wstring(number);RECT box=bounds;
    DrawTextW(dc,label.c_str(),-1,&box,DT_CENTER|DT_VCENTER|DT_SINGLELINE|DT_NOPREFIX);SelectObject(dc,oldFont);
}
Style::~Style(){
    for(auto font:fonts_)if(font)DeleteObject(font);
    releaseThemeObjects();
    for(auto brush:{chips_[0],chips_[1],chips_[2],chips_[3]})if(brush)DeleteObject(brush);
}
void Style::setDpi(unsigned dpi){
    if(dpi==dpi_&&fonts_[Body])return;
    dpi_=dpi?dpi:96;
    const int heights[]={15,12,25,24,30,12,18,34};
    for(int i=0;i<FontCount;++i){if(fonts_[i])DeleteObject(fonts_[i]);
        const bool semibold=i==Strong||i==Value||i==Big,medium=i==Heading||i==Brand;
        fonts_[i]=CreateFontW(-px(heights[i]),0,0,0,semibold?FW_SEMIBOLD:medium?FW_MEDIUM:FW_NORMAL,
            FALSE,FALSE,FALSE,DEFAULT_CHARSET,OUT_DEFAULT_PRECIS,CLIP_DEFAULT_PRECIS,CLEARTYPE_QUALITY,
            DEFAULT_PITCH,i==Code||i==Big?L"Consolas":L"Segoe UI");}
}
int Style::px(int value)const{return MulDiv(value,static_cast<int>(dpi_),96);}
HWND Style::add(HWND parent,const wchar_t* type,const wchar_t* label,DWORD flags,int id,Font font,bool panel){
    HWND control=CreateWindowW(type,label,WS_CHILD|WS_VISIBLE|flags,0,0,1,1,parent,
        reinterpret_cast<HMENU>(static_cast<INT_PTR>(id)),GetModuleHandleW(nullptr),nullptr);
    if(!control)throw std::runtime_error("Unable to create a native gateway control");
    SetPropW(control,FontProperty,reinterpret_cast<HANDLE>(static_cast<INT_PTR>(font)));
    if(panel)SetPropW(control,PanelProperty,reinterpret_cast<HANDLE>(1));
    SendMessageW(control,WM_SETFONT,reinterpret_cast<WPARAM>(fonts_[font]),FALSE);return control;
}
void Style::place(HWND control,int x,int y,int width,int height,bool visible){
    if(!control)return;ShowWindow(control,visible?SW_SHOWNA:SW_HIDE);
    if(visible)SetWindowPos(control,nullptr,px(x),px(y),px(std::max(1,width)),px(std::max(1,height)),SWP_NOACTIVATE|SWP_NOZORDER);
}
void Style::fonts(HWND parent){
    for(HWND node=GetWindow(parent,GW_CHILD);node;node=GetWindow(node,GW_HWNDNEXT)){
        const auto font=static_cast<int>(reinterpret_cast<INT_PTR>(GetPropW(node,FontProperty)));
        SendMessageW(node,WM_SETFONT,reinterpret_cast<WPARAM>(fonts_[font>=0&&font<FontCount?font:Body]),TRUE);
    }
}
void Style::panel(HDC dc,const RECT& bounds){
    const auto oldBrush=SelectObject(dc,panel_),oldPen=SelectObject(dc,border_);
    RoundRect(dc,bounds.left,bounds.top,bounds.right,bounds.bottom,px(6),px(6));SelectObject(dc,oldBrush);SelectObject(dc,oldPen);
}
bool Style::message(UINT message,WPARAM wParam,LPARAM lParam,LRESULT& result){
    if(message==WM_CTLCOLORSTATIC||message==WM_CTLCOLOREDIT||message==WM_CTLCOLORLISTBOX||message==WM_CTLCOLORBTN){
        const auto dc=reinterpret_cast<HDC>(wParam);const auto node=reinterpret_cast<HWND>(lParam);
        const bool field=message==WM_CTLCOLOREDIT||message==WM_CTLCOLORLISTBOX;
        const bool side=GetPropW(node,L"VibeLightSidebar")!=nullptr;
        SetTextColor(dc,IsWindowEnabled(node)?textColor_:mutedColor_);SetBkMode(dc,OPAQUE);
        SetBkColor(dc,field?fieldColor_:side?sidebarColor_:GetPropW(node,PanelProperty)?panelColor_:bgColor_);
        result=reinterpret_cast<LRESULT>(field?field_:side?sidebar_:GetPropW(node,PanelProperty)?panel_:background_);return true;
    }
    if(message!=WM_DRAWITEM)return false;
    const auto* item=reinterpret_cast<DRAWITEMSTRUCT*>(lParam);
    if(!item)return false;
    if(item->CtlType==ODT_STATIC){
        // A status chip: a rounded pill with a dot and the text in the chip's color.
        const auto kind=static_cast<int>(reinterpret_cast<INT_PTR>(GetPropW(item->hwndItem,ChipProperty)));
        const auto parent=GetPropW(item->hwndItem,PanelProperty)?panel_:background_;
        FillRect(item->hDC,&item->rcItem,parent);
        wchar_t label[128]{};GetWindowTextW(item->hwndItem,label,128);
        if(kind<ChipIdle||kind>ChipError||!label[0]){result=TRUE;return true;}
        const auto index=kind-ChipIdle;const auto oldFont=SelectObject(item->hDC,fonts_[Strong]);
        SIZE size{};GetTextExtentPoint32W(item->hDC,label,static_cast<int>(wcslen(label)),&size);
        const int width=size.cx+px(30),height=item->rcItem.bottom-item->rcItem.top;
        RECT pill{item->rcItem.right-width,item->rcItem.top,item->rcItem.right,item->rcItem.bottom};
        if(pill.left<item->rcItem.left)pill.left=item->rcItem.left;
        const auto pen=CreatePen(PS_SOLID,1,ChipBack[index]);const auto oldPen=SelectObject(item->hDC,pen),oldBrush=SelectObject(item->hDC,chips_[index]);
        RoundRect(item->hDC,pill.left,pill.top,pill.right,pill.bottom,height,height);
        const auto dot=CreateSolidBrush(ChipText[index]);SelectObject(item->hDC,dot);SelectObject(item->hDC,GetStockObject(NULL_PEN));
        const int middle=(pill.top+pill.bottom)/2;Ellipse(item->hDC,pill.left+px(9),middle-px(4),pill.left+px(17),middle+px(4));
        SelectObject(item->hDC,oldBrush);SelectObject(item->hDC,oldPen);DeleteObject(pen);DeleteObject(dot);
        SetBkMode(item->hDC,TRANSPARENT);SetTextColor(item->hDC,ChipText[index]);RECT text=pill;text.left+=px(22);text.right-=px(8);
        DrawTextW(item->hDC,label,-1,&text,DT_LEFT|DT_VCENTER|DT_SINGLELINE|DT_NOPREFIX);SelectObject(item->hDC,oldFont);
        result=TRUE;return true;
    }
    if(item->CtlType!=ODT_BUTTON)return false;
    if(GetPropW(item->hwndItem,ToggleProperty)){
        // An on/off switch, right-aligned in its rectangle.
        const bool on=toggled(item->hwndItem),enabled=(item->itemState&ODS_DISABLED)==0;
        FillRect(item->hDC,&item->rcItem,GetPropW(item->hwndItem,PanelProperty)?panel_:background_);
        const int height=px(22),width=px(42),top=(item->rcItem.top+item->rcItem.bottom-height)/2;
        RECT track{item->rcItem.right-width,top,item->rcItem.right,top+height};
        const auto pen=CreatePen(PS_SOLID,1,on?accentColor_:borderColor_);
        const auto oldPen=SelectObject(item->hDC,pen),oldBrush=SelectObject(item->hDC,on?primary_:button_);
        RoundRect(item->hDC,track.left,track.top,track.right,track.bottom,height,height);
        const auto knob=CreateSolidBrush(enabled?(on?textColor_:mutedColor_):borderColor_);SelectObject(item->hDC,knob);SelectObject(item->hDC,GetStockObject(NULL_PEN));
        const int inset=px(3),size=height-inset*2,left=on?track.right-inset-size:track.left+inset;
        Ellipse(item->hDC,left,track.top+inset,left+size,track.top+inset+size);
        SelectObject(item->hDC,oldBrush);SelectObject(item->hDC,oldPen);DeleteObject(pen);DeleteObject(knob);
        if(item->itemState&ODS_FOCUS){RECT focus=track;InflateRect(&focus,px(3),px(3));DrawFocusRect(item->hDC,&focus);}
        result=TRUE;return true;
    }
    const bool selected=GetPropW(item->hwndItem,L"VibeLightSelected"),primary=GetPropW(item->hwndItem,L"VibeLightPrimary");
    const bool pressed=(item->itemState&ODS_SELECTED)!=0,enabled=(item->itemState&ODS_DISABLED)==0;
    const auto brush=selected||pressed?active_:primary?primary_:button_;
    FillRect(item->hDC,&item->rcItem,brush);
    auto oldPen=SelectObject(item->hDC,selected||primary?accent_:border_);
    auto oldBrush=SelectObject(item->hDC,GetStockObject(NULL_BRUSH));
    RoundRect(item->hDC,item->rcItem.left,item->rcItem.top,item->rcItem.right,item->rcItem.bottom,px(5),px(5));
    SelectObject(item->hDC,oldPen);SelectObject(item->hDC,oldBrush);
    wchar_t label[256]{};GetWindowTextW(item->hwndItem,label,256);
    SetBkMode(item->hDC,TRANSPARENT);SetTextColor(item->hDC,enabled?(primary?buttonTextColor_:textColor_):mutedColor_);
    const auto oldFont=SelectObject(item->hDC,fonts_[Body]);RECT bounds=item->rcItem;
    DrawTextW(item->hDC,label,-1,&bounds,DT_CENTER|DT_VCENTER|DT_SINGLELINE|DT_NOPREFIX);
    if(item->itemState&ODS_FOCUS){InflateRect(&bounds,-px(3),-px(3));DrawFocusRect(item->hDC,&bounds);}
    SelectObject(item->hDC,oldFont);result=TRUE;return true;
}
}
