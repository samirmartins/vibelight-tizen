#include "gateway/WindowsTray.h"
#include "gateway/WindowsGatewayUi.h"
#include "WindowsResources.h"
#include "gateway/HostText.h"
#include "gateway/WindowsUiStyle.h"
#include <cwchar>

namespace gateway {
bool WindowsTray::add(HWND window){
    if(present_)return true;
    data_={};data_.cbSize=sizeof(data_);data_.hWnd=window;data_.uID=1;
    data_.uFlags=NIF_MESSAGE|NIF_ICON|NIF_TIP;data_.uCallbackMessage=Callback;
    data_.hIcon=LoadIconW(GetModuleHandleW(nullptr),MAKEINTRESOURCEW(VIBELIGHT_ICON_ID));
    if(!data_.hIcon)return false;
    const auto tip=winui::wide(hosttext::text(hosttext::activeLanguage(),running_?"VibeLight WebRTC - running":"VibeLight WebRTC - stopped"));
    std::wcsncpy(data_.szTip,tip.c_str(),127);
    present_=Shell_NotifyIconW(NIM_ADD,&data_)!=FALSE;
    if(present_){data_.uVersion=NOTIFYICON_VERSION_4;Shell_NotifyIconW(NIM_SETVERSION,&data_);}
    return present_;
}
void WindowsTray::update(bool running){
    if(running_==running)return;running_=running;
    if(present_){data_.uFlags=NIF_TIP;
        const auto tip=winui::wide(hosttext::text(hosttext::activeLanguage(),running?"VibeLight WebRTC - running":"VibeLight WebRTC - stopped"));
        std::wcsncpy(data_.szTip,tip.c_str(),127);
        if(!Shell_NotifyIconW(NIM_MODIFY,&data_))present_=false;}
}
void WindowsTray::remove(){if(present_){Shell_NotifyIconW(NIM_DELETE,&data_);present_=false;}}
void WindowsTray::menu(bool running,bool busy){
    if(!present_)return;
    HMENU menu=CreatePopupMenu();if(!menu)return;
    const auto t=[](const char* english){return winui::wide(hosttext::text(hosttext::activeLanguage(),english));};
    AppendMenuW(menu,MF_STRING,hostui::Restore,t("Open VibeLight").c_str());
    AppendMenuW(menu,MF_STRING|(busy?MF_GRAYED:0),running?hostui::Stop:hostui::Start,t(running?"Stop gateway":"Start gateway").c_str());
    AppendMenuW(menu,MF_STRING|(!running||busy?MF_GRAYED:0),hostui::OpenTv,t("Pair a TV").c_str());
    AppendMenuW(menu,MF_STRING,hostui::Settings,t("Settings").c_str());AppendMenuW(menu,MF_SEPARATOR,0,nullptr);
    AppendMenuW(menu,MF_STRING,hostui::Exit,t("Exit").c_str());
    POINT position{};GetCursorPos(&position);SetForegroundWindow(data_.hWnd);
    const auto command=TrackPopupMenu(menu,TPM_RETURNCMD|TPM_RIGHTBUTTON,position.x,position.y,0,data_.hWnd,nullptr);
    DestroyMenu(menu);PostMessageW(data_.hWnd,WM_NULL,0,0);
    if(command)PostMessageW(data_.hWnd,WM_COMMAND,command,0);
    else Shell_NotifyIconW(NIM_SETFOCUS,&data_);
}
}
