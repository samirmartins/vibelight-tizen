#include <winsock2.h>
#include <ws2tcpip.h>
#include <iphlpapi.h>
#include <shellapi.h>
#include "gateway/WindowsGatewayUi.h"
#include "gateway/WindowsUiStyle.h"
#include "gateway/WindowsTray.h"
#include "gateway/LanSignaling.h"
#include "gateway/HostViewModel.h"
#include "gateway/HostWindowController.h"
#include "gateway/HostWindowLayout.h"
#include "gateway/TvLabels.h"
#include "WindowsResources.h"
#include <nlohmann/json.hpp>
#include <algorithm>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <thread>
#include <optional>
#include <cstring>
#include <chrono>
#include <ctime>

namespace gateway {
namespace {
using winui::wide;
using namespace hostlayout;
constexpr UINT Completed=WM_APP+1,Tick=1;
struct WidePc{std::wstring name=L"Name unavailable",addresses,primary;bool hasLanAddress=false,multipleAddresses=false;};
WidePc localWidePc(){
    WidePc info;wchar_t name[256]{};DWORD count=256;
    if(GetComputerNameExW(ComputerNameDnsHostname,name,&count))info.name=name;
    ULONG size=15360;std::vector<unsigned char> buffer(size);ULONG result=ERROR_BUFFER_OVERFLOW;
    for(int attempt=0;attempt<3&&result==ERROR_BUFFER_OVERFLOW;++attempt){
        result=GetAdaptersAddresses(AF_UNSPEC,GAA_FLAG_SKIP_ANYCAST|GAA_FLAG_SKIP_MULTICAST|
            GAA_FLAG_SKIP_DNS_SERVER|GAA_FLAG_INCLUDE_GATEWAYS,nullptr,
            reinterpret_cast<IP_ADAPTER_ADDRESSES*>(buffer.data()),&size);
        if(result==ERROR_BUFFER_OVERFLOW){if(size>1024*1024)return info;buffer.resize(size);}
    }
    if(result!=NO_ERROR)return info;
    std::vector<std::pair<int,std::wstring>> values;
    for(auto* adapter=reinterpret_cast<IP_ADAPTER_ADDRESSES*>(buffer.data());adapter;adapter=adapter->Next){
        if(adapter->OperStatus!=IfOperStatusUp||adapter->IfType==IF_TYPE_SOFTWARE_LOOPBACK)continue;
        for(auto* address=adapter->FirstUnicastAddress;address;address=address->Next){
            if(!address->Address.lpSockaddr)continue;
            wchar_t value[INET6_ADDRSTRLEN]{};const auto family=address->Address.lpSockaddr->sa_family;
            if(family==AF_INET){
                const auto* ipv4=&reinterpret_cast<sockaddr_in*>(address->Address.lpSockaddr)->sin_addr;
                const auto ip=ntohl(ipv4->s_addr);
                if(!ip||(ip>>24)==127||(ip>>16)==0xa9fe)continue;
                if(InetNtopW(AF_INET,const_cast<IN_ADDR*>(ipv4),value,INET6_ADDRSTRLEN)&&localSignalingAddress(winui::utf8(value)))
                    values.emplace_back(adapter->FirstGatewayAddress?0:1,std::wstring(value));
            }else if(family==AF_INET6){
                const auto* ipv6=&reinterpret_cast<sockaddr_in6*>(address->Address.lpSockaddr)->sin6_addr;
                // ULA addresses need no zone identifier (which browser URLs reject).
                if((ipv6->s6_addr[0]&0xfe)==0xfc&&InetNtopW(AF_INET6,const_cast<IN6_ADDR*>(ipv6),value,INET6_ADDRSTRLEN))
                    values.emplace_back(2,L"["+std::wstring(value)+L"]");
            }
        }
    }
    std::sort(values.begin(),values.end());values.erase(std::unique(values.begin(),values.end(),
        [](const auto& a,const auto& b){return a.second==b.second;}),values.end());
    if(!values.empty()){info.hasLanAddress=true;info.primary=values.front().second;info.multipleAddresses=values.size()>1;info.addresses.clear();for(const auto& [rank,address]:values){
        if(!info.addresses.empty())info.addresses+=L"\r\n";info.addresses+=address;if(info.addresses.size()>600)break;}}
    return info;
}
hostwindow::PcInfo localPcInfo(){
    const auto info=localWidePc();hostwindow::PcInfo result;
    result.name=info.name==WidePc{}.name?hosttext::text(hosttext::activeLanguage(),"Name unavailable"):winui::utf8(info.name);result.primary=winui::utf8(info.primary);result.hasLanAddress=info.hasLanAddress;result.multipleAddresses=info.multipleAddresses;
    result.addresses=winui::utf8(info.addresses);
    result.addresses.erase(std::remove(result.addresses.begin(),result.addresses.end(),'\r'),result.addresses.end());
    return result;
}
// The desktop's display language, for the automatic choice.
std::string windowsLanguageTag(){
    wchar_t name[LOCALE_NAME_MAX_LENGTH]{};
    return GetUserDefaultUILanguage()&&GetUserDefaultLocaleName(name,LOCALE_NAME_MAX_LENGTH)>0?winui::utf8(name):std::string("en-US");
}
using hostview::Chip;

struct Ui : hostwindow::Platform {
    HostOperation operation;winui::Style style;WindowsTray tray;
    std::unique_ptr<hostwindow::Controller> controller;
    HWND window=nullptr;bool built=false,backgroundStart=false,wasRenaming=false;
    std::thread worker;std::mutex mutex;std::optional<HostView> completed;std::function<void(HostView)> pending;
    std::vector<RECT> panels;struct Mark{RECT bounds;bool done;int number;};std::vector<Mark> marks;
    std::uint64_t appliedLayout=0;std::string appliedTheme;
    std::map<int,std::pair<std::vector<std::string>,int>> appliedLists;
    std::wstring profileProperty;
    const UINT taskbarCreated=RegisterWindowMessageW(L"TaskbarCreated");
    HWND node(int id)const{return GetDlgItem(window,id);}
    void label(int id,const std::wstring& value){
        HWND control=node(id);if(!control)return;wchar_t current[1024]{};GetWindowTextW(control,current,1024);
        if(value!=current)SetWindowTextW(control,value.c_str());}
    // A Windows text control breaks lines on carriage return + line feed.
    void label(int id,const std::string& value){
        std::wstring text;for(const wchar_t ch:wide(value)){if(ch==L'\n')text+=L'\r';text+=ch;}
        label(id,text);}
    void place(int id,int x,int y,int w,int h,bool visible=true){style.place(node(id),x,y,w,h,visible);}
    void card(int x,int y,int w,int h){panels.push_back({style.px(x),style.px(y),style.px(x+w),style.px(y+h)});}
    HWND staticText(int id,winui::Style::Font font=winui::Style::Body,bool panel=false){
        return style.add(window,L"STATIC",L"",SS_LEFT|SS_NOPREFIX|SS_ENDELLIPSIS,id,font,panel);}
    HWND chip(int id,bool panel=true){return style.add(window,L"STATIC",L"",SS_OWNERDRAW|SS_NOPREFIX,id,winui::Style::Strong,panel);}
    HWND button(int id,bool primary=false,bool panel=false){
        HWND control=style.add(window,L"BUTTON",L"",WS_TABSTOP|BS_OWNERDRAW,id,winui::Style::Body,panel);
        if(primary)SetPropW(control,L"VibeLightPrimary",reinterpret_cast<HANDLE>(1));return control;}
    HWND toggle(int id){HWND control=button(id,false,true);winui::Style::setToggle(control,false);return control;}
    void build(const HostView& initial){
        style.add(window,L"STATIC",L"VibeLight",SS_LEFT|SS_NOPREFIX,Brand,winui::Style::Brand);
        staticText(Version,winui::Style::Small);
        for(int id:{Brand,Version})SetPropW(node(id),L"VibeLightSidebar",reinterpret_cast<HANDLE>(1));
        button(Overview);button(TvAccess);button(Settings);button(Exit);
        style.add(window,L"STATIC",L"",SS_OWNERDRAW|SS_NOPREFIX,RunningChip,winui::Style::Strong);
        SetPropW(node(RunningChip),L"VibeLightSidebar",reinterpret_cast<HANDLE>(1));
        staticText(Title,winui::Style::Heading);staticText(Subtitle,winui::Style::Small);button(StartStop,true);staticText(Notice,winui::Style::Small);
        // Overview
        staticText(SetupLabel,winui::Style::Small,true);
        for(int i=0;i<3;++i){staticText(StepTitle+i,winui::Style::Body,true);staticText(StepDetail+i,winui::Style::Small,true);chip(StepChip+i);button(StepButton+i,false,true);}
        staticText(PinText,winui::Style::Value,true);
        staticText(StreamLabel,winui::Style::Small,true);staticText(StreamGame,winui::Style::Heading,true);chip(StreamTv);
        for(int i=0;i<3;++i){staticText(KpiLabel+i,winui::Style::Small,true);staticText(KpiValue+i,winui::Style::Value,true);}
        staticText(AddressLabel,winui::Style::Small,true);
        style.add(window,L"EDIT",L"",ES_READONLY|ES_AUTOHSCROLL,Address,winui::Style::Code,true);
        button(CopyAddress,false,true);staticText(PortText,winui::Style::Small,true);button(OtherAddresses,false,true);
        // TVs
        staticText(PairingLabel,winui::Style::Small,true);staticText(PairingText,winui::Style::Body,true);
        staticText(Countdown,winui::Style::Big,true);button(PairingButton,false,true);
        staticText(TvHeader,winui::Style::Small,true);staticText(EmptyTvs,winui::Style::Body,true);
        button(TvsPrevious,false,true);button(TvsNext,false,true);
        for(int i=0;i<16;++i){staticText(RowTitle+i,winui::Style::Body,true);staticText(RowDetail+i,winui::Style::Small,true);
            chip(RowChip+i);button(RowRename+i,false,true);button(RowRevoke+i,false,true);}
        style.add(window,L"EDIT",L"",WS_TABSTOP|WS_BORDER|ES_AUTOHSCROLL,RenameEdit,winui::Style::Body,true);
        SendMessageW(node(RenameEdit),EM_SETLIMITTEXT,32,0);button(RenameSave,true,true);button(RenameCancel,false,true);
        staticText(CertificateLabel,winui::Style::Small,true);button(CertificateToggle,false,true);
        staticText(CertificateText,winui::Style::Code,true);
        // Settings
        staticText(SettingsNote,winui::Style::Small);staticText(WindowsLabel,winui::Style::Small,true);
        toggle(StartupToggle);staticText(StartupText,winui::Style::Body,true);staticText(StartupHint,winui::Style::Small,true);
        toggle(MinimizedToggle);staticText(MinimizedText,winui::Style::Body,true);staticText(TrayHint,winui::Style::Small,true);
        staticText(LanguageText,winui::Style::Body,true);
        style.add(window,L"COMBOBOX",L"",WS_TABSTOP|CBS_DROPDOWNLIST|WS_VSCROLL,LanguageList,winui::Style::Body,true);
        staticText(ThemeText,winui::Style::Body,true);
        style.add(window,L"COMBOBOX",L"",WS_TABSTOP|CBS_DROPDOWNLIST|WS_VSCROLL,ThemeList,winui::Style::Body,true);
        staticText(SunshineLabel,winui::Style::Small,true);staticText(HostText,winui::Style::Small,true);
        style.add(window,L"EDIT",L"localhost",WS_TABSTOP|WS_BORDER|ES_AUTOHSCROLL,HostEdit,winui::Style::Code,true);
        SendMessageW(node(HostEdit),EM_SETLIMITTEXT,253,0);
        staticText(HostHint,winui::Style::Small,true);chip(HostChip);
        staticText(UpdatesLabel,winui::Style::Small,true);toggle(UpdateToggle);staticText(UpdateText,winui::Style::Body,true);
        staticText(UpdateStatus,winui::Style::Small,true);staticText(LogsText,winui::Style::Body,true);staticText(LogsHint,winui::Style::Small,true);
        button(OpenLogs,false,true);button(CopyLogs,false,true);
        button(AdvancedToggle,false,true);staticText(AdvancedHint,winui::Style::Small,true);
        staticText(PortLabel,winui::Style::Small,true);
        style.add(window,L"EDIT",L"8000",WS_TABSTOP|WS_BORDER|ES_NUMBER,PortEdit,winui::Style::Code,true);
        SendMessageW(node(PortEdit),EM_SETLIMITTEXT,5,0);
        button(PortSave,false,true);
        button(Recover,false,true);
        // What the window decides is HostWindowController's; this window creates the controls and draws what it describes.
        hostwindow::Options options;
        options.system=hostwindow::System::Windows;options.platform=this;
        options.run=[this](HostAction action,const std::string& argument,std::function<void(HostView)> done){startAction(action,argument,std::move(done));};
        options.clock={[]{return static_cast<std::int64_t>(GetTickCount64());},
            []{return static_cast<std::int64_t>(std::chrono::duration_cast<std::chrono::seconds>(std::chrono::system_clock::now().time_since_epoch()).count());},
            []{TIME_ZONE_INFORMATION zone{};const auto zoneId=GetTimeZoneInformation(&zone);
                const auto bias=zone.Bias+(zoneId==TIME_ZONE_ID_DAYLIGHT?zone.DaylightBias:zoneId==TIME_ZONE_ID_STANDARD?zone.StandardBias:0);
                return -static_cast<std::int64_t>(bias)*60;}};
        options.pc=localPcInfo;options.systemLanguage=windowsLanguageTag;
        options.changed=[this]{apply();};
        controller=std::make_unique<hostwindow::Controller>(std::move(options),initial);
        built=true;apply();
        SetTimer(window,Tick,1000,nullptr);
    }

    // ---- showing what the controller describes
    void apply(){
        if(!built||!controller)return;
        if(controller->themeId()!=appliedTheme){
            appliedTheme=controller->themeId();winui::Style::setActiveThemeId(appliedTheme);style.applyTheme(appliedTheme);
            RedrawWindow(window,nullptr,nullptr,RDW_INVALIDATE|RDW_ERASE|RDW_ALLCHILDREN);
        }
        for(const auto& [id,state]:controller->controls()){
            HWND control=node(id);if(!control)continue;
            if(id==LanguageList||id==ThemeList){
                auto& applied=appliedLists[id];
                if(applied.first!=state.items||applied.second!=state.selectedItem){
                    applied={state.items,state.selectedItem};SendMessageW(control,CB_RESETCONTENT,0,0);
                    for(const auto& item:state.items){const auto value=wide(item);SendMessageW(control,CB_ADDSTRING,0,reinterpret_cast<LPARAM>(value.c_str()));}
                    SendMessageW(control,CB_SETCURSEL,state.selectedItem,0);
                }
            }else if(id==HostEdit||id==PortEdit||id==RenameEdit){
                if(GetFocus()!=control)label(id,state.text);
            }else label(id,state.text);
            if(state.chip)winui::Style::setChip(control,static_cast<int>(*state.chip)+winui::Style::ChipIdle);
            if(state.toggle)winui::Style::setToggle(control,*state.toggle);
            setProperty(control,L"VibeLightSelected",state.selected);setProperty(control,L"VibeLightPrimary",state.primary);
            if((IsWindowEnabled(control)!=FALSE)!=state.enabled)EnableWindow(control,state.enabled);
        }
        tray.update(controller->view().running);
        if(tray.available())SetPropW(window,L"VibeLightTrayAvailable",reinterpret_cast<HANDLE>(1));else RemovePropW(window,L"VibeLightTrayAvailable");
        if(controller->view().setupComplete)SetPropW(window,L"VibeLightSetupComplete",reinterpret_cast<HANDLE>(1));else RemovePropW(window,L"VibeLightSetupComplete");
        if(controller->layoutVersion()!=appliedLayout)layout();
        if(controller->renaming()&&!wasRenaming){SetFocus(node(RenameEdit));SendMessageW(node(RenameEdit),EM_SETSEL,0,-1);}
        wasRenaming=controller->renaming();
    }
    void setProperty(HWND control,const wchar_t* name,bool on){
        const bool had=GetPropW(control,name)!=nullptr;if(on==had)return;
        if(on)SetPropW(control,name,reinterpret_cast<HANDLE>(1));else RemovePropW(control,name);
        InvalidateRect(control,nullptr,TRUE);
    }
    // Where each control goes is decided by HostWindowLayout, shared with the Linux window.
    void layout(){
        if(!built)return;RECT bounds{};GetClientRect(window,&bounds);
        const int w=MulDiv(bounds.right,96,static_cast<int>(winui::windowDpi(window)));
        const int h=MulDiv(bounds.bottom,96,static_cast<int>(winui::windowDpi(window)));
        for(HWND child=GetWindow(window,GW_CHILD);child;child=GetWindow(child,GW_HWNDNEXT))ShowWindow(child,SW_HIDE);
        panels.clear();marks.clear();
        const auto placed=controller->layout(w,h);appliedLayout=controller->layoutVersion();
        for(const auto& control:placed.controls)place(control.id,control.rect.x,control.rect.y,control.rect.w,control.rect.h,control.visible);
        for(const auto& rect:placed.cards)card(rect.x,rect.y,rect.w,rect.h);
        for(const auto& mark:placed.marks)marks.push_back({{style.px(mark.bounds.x),style.px(mark.bounds.y),
            style.px(mark.bounds.x+mark.bounds.w),style.px(mark.bounds.y+mark.bounds.h)},mark.done,mark.number});
        InvalidateRect(window,nullptr,TRUE);
    }

    // ---- gateway actions run on a worker thread; the answer comes back as a window message
    void startAction(HostAction action,const std::string& argument,std::function<void(HostView)> done){
        pending=std::move(done);
        const auto previous=controller->view();
        worker=std::thread([this,action,argument,previous]{
            HostView result;
            try{result=operation(action,argument);}
            catch(...){result=previous;result.pin.clear();
                result.status=action==HostAction::SaveStartup||action==HostAction::FinishSetup?
                    hosttext::startupSaveError(false):
                    action==HostAction::StartSaved?"Saved setup could not start. Check the private setup, then press Start gateway.":
                    action==HostAction::Poll?previous.status:"Operation failed. Private files were preserved. Check the gateway setup.";}
            {const std::lock_guard lock(mutex);completed=std::move(result);}PostMessageW(window,Completed,0,0);
        });
    }
    void finishAction(){
        if(worker.joinable())worker.join();
        HostView result=controller->view();
        {const std::lock_guard lock(mutex);if(completed){result=std::move(*completed);completed.reset();}}
        auto done=std::move(pending);pending=nullptr;
        if(done)done(std::move(result));
    }

    // ---- what only Windows can do for the controller
    bool confirm(const std::string& message,const std::string& title,hostwindow::Severity severity)override{
        const UINT icon=severity==hostwindow::Severity::Warning?MB_ICONWARNING:severity==hostwindow::Severity::Information?MB_ICONINFORMATION:MB_ICONQUESTION;
        const UINT topmost=severity==hostwindow::Severity::Exit?MB_TOPMOST:0;
        return MessageBoxW(window,wide(message).c_str(),wide(title).c_str(),MB_YESNO|icon|topmost|MB_DEFBUTTON2)==IDYES;
    }
    void inform(const std::string& message)override{
        std::wstring text;for(const wchar_t ch:wide(message)){if(ch==L'\n')text+=L'\r';text+=ch;}
        MessageBoxW(window,text.c_str(),L"VibeLight",MB_OK|MB_ICONINFORMATION);
    }
    bool copyText(const std::string& text)override{return copy(wide(text));}
    bool openFolder(const std::string& path)override{
        return reinterpret_cast<INT_PTR>(ShellExecuteW(window,L"open",wide(path).c_str(),nullptr,nullptr,SW_SHOWNORMAL))>32;}
    void quit()override{DestroyWindow(window);}
    bool windowVisible()override{return IsWindowVisible(window)!=FALSE;}
    void restoreWindow()override{restore();}
    void actionFinished(HostAction action,const HostView& view)override{
        if(action==HostAction::StartSaved){
            if(backgroundStart&&view.running&&view.startupWarning.empty()&&tray.available())ShowWindow(window,SW_HIDE);
            else restore();backgroundStart=false;
        }
    }
    bool copy(const std::wstring& target){
        if(!OpenClipboard(window))return false;
        const auto bytes=(target.size()+1)*sizeof(wchar_t);bool done=false;
        HGLOBAL memory=GlobalAlloc(GMEM_MOVEABLE,bytes);
        if(memory){void* data=GlobalLock(memory);if(data){memcpy(data,target.c_str(),bytes);GlobalUnlock(memory);
            if(EmptyClipboard()&&SetClipboardData(CF_UNICODETEXT,memory)){memory=nullptr;done=true;}}
            if(memory)GlobalFree(memory);}
        CloseClipboard();return done;
    }
    void restore(){backgroundStart=false;ShowWindow(window,SW_RESTORE);SetForegroundWindow(window);SetFocus(node(controller?controller->page():Overview));}
    void hide(){if(tray.available())ShowWindow(window,SW_HIDE);else ShowWindow(window,SW_MINIMIZE);}
    std::string text(int id){return winui::text(node(id));}
};
LRESULT CALLBACK procedure(HWND window,UINT message,WPARAM wParam,LPARAM lParam){
    auto* ui=reinterpret_cast<Ui*>(GetWindowLongPtrW(window,GWLP_USERDATA));
    if(message==WM_NCCREATE){ui=static_cast<Ui*>(reinterpret_cast<CREATESTRUCTW*>(lParam)->lpCreateParams);
        ui->window=window;SetWindowLongPtrW(window,GWLP_USERDATA,reinterpret_cast<LONG_PTR>(ui));}
    if(!ui)return DefWindowProcW(window,message,wParam,lParam);
    if(message==hostui::ShowWindowRequest){ui->restore();return 0;}
    if(message==ui->taskbarCreated&&ui->built){
        ui->tray.shellRestarted();ui->apply();if(!ui->tray.available()&&!IsWindowVisible(window))ui->restore();return 0;
    }
    if(message==WindowsTray::Callback){
        const auto event=LOWORD(lParam);
        if(event==WM_LBUTTONDBLCLK||event==NIN_SELECT||event==NIN_KEYSELECT)ui->restore();
        else if(event==WM_CONTEXTMENU||event==WM_RBUTTONUP)ui->tray.menu(ui->controller->view().running,ui->controller->busy());
        return 0;
    }
    LRESULT result;if(ui->style.message(message,wParam,lParam,result))return result;
    if(message==WM_ERASEBKGND)return 1;
    if(message==WM_PAINT){
        PAINTSTRUCT paint{};HDC dc=BeginPaint(window,&paint);RECT bounds{};GetClientRect(window,&bounds);
        FillRect(dc,&bounds,ui->style.background());bounds.right=ui->style.px(180);FillRect(dc,&bounds,ui->style.sidebar());
        for(const auto& panel:ui->panels)ui->style.panel(dc,panel);
        for(const auto& mark:ui->marks)ui->style.stepMark(dc,mark.bounds,mark.done,mark.number);
        EndPaint(window,&paint);return 0;
    }
    if(message==WM_SIZE){
        if(wParam==SIZE_MINIMIZED&&ui->built&&ui->tray.available())ShowWindow(window,SW_HIDE);
        else ui->layout();
        return 0;
    }
    if(message==WM_GETMINMAXINFO){auto* sizes=reinterpret_cast<MINMAXINFO*>(lParam);
        sizes->ptMinTrackSize={ui->style.px(900),ui->style.px(740)};return 0;}
    if(message==WM_DPICHANGED){
        ui->style.setDpi(HIWORD(wParam));ui->style.fonts(window);const auto* rect=reinterpret_cast<RECT*>(lParam);
        SetWindowPos(window,nullptr,rect->left,rect->top,rect->right-rect->left,rect->bottom-rect->top,SWP_NOACTIVATE|SWP_NOZORDER);
        ui->layout();return 0;
    }
    if(message==WM_TIMER&&wParam==Tick){if(ui->built)ui->controller->tick();return 0;}
    if(message==Completed){ui->finishAction();return 0;}
    if(message==WM_CLOSE){
        if(ui->tray.available())ui->hide();else ui->controller->requestExit();return 0;
    }
    if(message==WM_QUERYENDSESSION)return TRUE;
    if(message==WM_ENDSESSION&&wParam){ui->controller->endSession();return 0;}
    if(message==WM_DESTROY){ui->tray.remove();RemovePropW(window,ui->profileProperty.c_str());KillTimer(window,Tick);PostQuitMessage(0);return 0;}
    if(message==WM_COMMAND&&ui->built){
        const auto id=LOWORD(wParam),code=HIWORD(wParam);
        if(id==LanguageList||id==ThemeList){
            if(code==CBN_SELCHANGE)ui->controller->choose(id,static_cast<int>(SendMessageW(ui->node(id),CB_GETCURSEL,0,0)));
            return 0;
        }
        if(id==HostEdit){if(code==EN_KILLFOCUS)ui->controller->submit(HostEdit,ui->text(HostEdit));return 0;}
        if(id==RenameEdit||id==Address||id==PortEdit)return 0;
        if(code!=BN_CLICKED&&code!=0)return 0;
        ui->controller->command(id,id==PortSave?ui->text(PortEdit):id==RenameSave?ui->text(RenameEdit):std::string());return 0;
    }
    return DefWindowProcW(window,message,wParam,lParam);
}
}
int runWindowsGatewayUi(HostOperation operation,const HostUiOptions& options){
    winui::enableDpiAwareness();Ui ui;ui.operation=std::move(operation);
    ui.profileProperty=L"VibeLightProfile."+options.profileName;
    const auto instance=GetModuleHandleW(nullptr);WNDCLASSW wc{};wc.lpfnWndProc=procedure;wc.hInstance=instance;
    wc.lpszClassName=L"VibeLightGatewayManager";wc.hCursor=LoadCursorW(nullptr,MAKEINTRESOURCEW(32512));
    wc.hIcon=LoadIconW(instance,MAKEINTRESOURCEW(VIBELIGHT_ICON_ID));
    if(!RegisterClassW(&wc)&&GetLastError()!=ERROR_CLASS_ALREADY_EXISTS)return 1;
    const auto window=CreateWindowExW(WS_EX_CONTROLPARENT,wc.lpszClassName,L"VibeLight WebRTC - Gateway",
        WS_OVERLAPPEDWINDOW|WS_CLIPCHILDREN,CW_USEDEFAULT,CW_USEDEFAULT,1000,780,nullptr,nullptr,instance,&ui);
    if(!window)return 1;
    const winui::WindowScope cleanup{window};
    SetPropW(window,ui.profileProperty.c_str(),reinterpret_cast<HANDLE>(1));
    if(GetConsoleWindow())SetPropW(window,L"VibeLightHasConsole",reinterpret_cast<HANDLE>(1));
    winui::darkTitleBar(window);
    ui.style.setDpi(winui::windowDpi(window));
    RECT work{};SystemParametersInfoW(SPI_GETWORKAREA,0,&work,0);
    const int width=work.right>work.left?std::min(ui.style.px(1000),static_cast<int>(work.right-work.left)):ui.style.px(1000);
    const int height=work.bottom>work.top?std::min(ui.style.px(780),static_cast<int>(work.bottom-work.top)):ui.style.px(780);
    SetWindowPos(window,nullptr,0,0,width,height,SWP_NOMOVE|SWP_NOACTIVATE|SWP_NOZORDER);
    ui.tray.add(window);ui.build(options.initial);
    if(options.startSaved){
        // A manual launch opens the window even when an older profile saved tray ON.
        ui.backgroundStart=options.startupLaunch&&ui.controller->view().startMinimized&&ui.tray.available()&&ui.controller->view().startupWarning.empty();
        if(!ui.backgroundStart)ui.restore();ui.controller->perform(HostAction::StartSaved);
    }else{ui.restore();SetFocus(ui.node(StartStop));}
    MSG message{};int read;
    while((read=GetMessageW(&message,nullptr,0,0))>0){
        // Enter in the host field saves it; Enter while renaming a TV saves the name.
        if(message.message==WM_KEYDOWN&&message.wParam==VK_RETURN){
            if(message.hwnd==ui.node(HostEdit)){ui.controller->submit(HostEdit,ui.text(HostEdit));continue;}
            if(message.hwnd==ui.node(RenameEdit)){ui.controller->submit(RenameEdit,ui.text(RenameEdit));continue;}
        }
        if(!IsDialogMessageW(window,&message)){TranslateMessage(&message);DispatchMessageW(&message);}
    }
    if(ui.worker.joinable())ui.worker.join();if(IsWindow(window))DestroyWindow(window);return read<0?1:0;
}
}
