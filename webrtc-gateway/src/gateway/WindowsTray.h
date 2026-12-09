#pragma once
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#include <shellapi.h>

namespace gateway {
class WindowsTray {
public:
    static constexpr UINT Callback=WM_APP+2;
    ~WindowsTray(){remove();}
    bool add(HWND window);
    void update(bool running);
    void remove();
    bool available()const{return present_;}
    void shellRestarted(){present_=false;add(data_.hWnd);}
    void menu(bool running,bool busy);
private:
    NOTIFYICONDATAW data_{};
    bool present_=false,running_=false;
};
}
