#include <winsock2.h>
#include <ws2tcpip.h>
#include <iphlpapi.h>
#include <shellapi.h>
#include "gateway/WindowsGatewayUi.h"
#include "gateway/WindowsUiStyle.h"
#include "gateway/WindowsTray.h"
#include "gateway/LanSignaling.h"
#include "gateway/HostViewModel.h"
#include "gateway/TvLabels.h"
#include "WindowsResources.h"
#include <nlohmann/json.hpp>
#include <algorithm>
#include <mutex>
#include <thread>
#include <optional>
#include <cstring>
#include <chrono>
#include <ctime>

namespace gateway {
namespace {
using winui::wide;
using namespace hostui;
constexpr UINT Completed=WM_APP+1,Tick=1;
struct PcInfo{std::wstring name=L"Name unavailable",addresses,primary;bool hasLanAddress=false,multipleAddresses=false;};
PcInfo localPcInfo(){
    PcInfo info;wchar_t name[256]{};DWORD count=256;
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

using hostview::Chip;
using hostview::StepAction;
// The window's controls. Sidebar, then each page; TV rows take 16 ids per column.
enum Id {
    Brand=300,Version,RunningChip,Title,Subtitle,StartStop,Notice,
    SetupLabel,StepTitle=310,StepDetail=313,StepChip=316,StepButton=319,PinText=322,
    StreamLabel=330,StreamGame,StreamTv,KpiLabel=333,KpiValue=336,
    AddressLabel=340,Address,CopyAddress,PortText,OtherAddresses,
    PairingLabel=350,PairingText,Countdown,PairingButton,TvHeader,EmptyTvs,TvsPrevious,TvsNext,
    RenameEdit=360,RenameSave,RenameCancel,CertificateLabel,CertificateToggle,CertificateText,
    RowTitle=400,RowDetail=420,RowChip=440,RowRename=460,RowRevoke=480,
    SettingsNote=500,WindowsLabel,StartupToggle,StartupText,StartupHint,MinimizedToggle,MinimizedText,TrayHint,
    LanguageText,LanguageList,ThemeText,ThemeList,SunshineLabel,HostText,HostEdit,HostHint,HostChip,
    UpdatesLabel,UpdateToggle,UpdateText,UpdateStatus,LogsText,LogsHint,OpenLogs,CopyLogs,
    AdvancedToggle,AdvancedHint,PortLabel,PortEdit,PortSave,Recover
};
constexpr int RowsPerPage=6;
const char* const Languages[]={"auto","en","pt-BR","es"};
const char* const Themes[]={"prism","emerald","midnight","classic"};

struct Ui{
    HostOperation operation;HostView view;winui::Style style;PcInfo pc;WindowsTray tray;
    HWND window=nullptr;bool built=false,busy=false,closing=false,quiet=false;int page=hostui::Overview;
    std::thread worker;std::mutex mutex;std::optional<HostView> completed;
    HostAction active=HostAction::List;std::optional<std::pair<HostAction,std::string>> queued;
    std::vector<RECT> panels;struct Mark{RECT bounds;bool done;int number;};std::vector<Mark> marks;
    ULONGLONG enrollmentDeadline=0,lastPoll=0,lastPairingPoll=0,lastWakeCheck=0;
    bool backgroundStart=false,checkedSunshine=false,finishedSetup=false,showCertificate=false,showAdvanced=false;
    int tvPage=0;std::string renaming;std::string notice;
    std::wstring profileProperty;
    hostview::Screen screen;std::string shape;
    const UINT taskbarCreated=RegisterWindowMessageW(L"TaskbarCreated");
    HWND node(int id)const{return GetDlgItem(window,id);}
    hosttext::Language language()const{return hosttext::activeLanguage();}
    std::string t(std::string_view english)const{return hosttext::text(language(),english);}
    void label(int id,const std::wstring& value){
        HWND control=node(id);if(!control)return;wchar_t current[1024]{};GetWindowTextW(control,current,1024);
        if(value!=current)SetWindowTextW(control,value.c_str());}
    void label(int id,const std::string& value){label(id,wide(value));}
    void place(int id,int x,int y,int w,int h,bool visible=true){style.place(node(id),x,y,w,h,visible);}
    void card(int x,int y,int w,int h){panels.push_back({style.px(x),style.px(y),style.px(x+w),style.px(y+h)});}
    HWND staticText(int id,winui::Style::Font font=winui::Style::Body,bool panel=false){
        return style.add(window,L"STATIC",L"",SS_LEFT|SS_NOPREFIX|SS_ENDELLIPSIS,id,font,panel);}
    HWND chip(int id,bool panel=true){return style.add(window,L"STATIC",L"",SS_OWNERDRAW|SS_NOPREFIX,id,winui::Style::Strong,panel);}
    HWND button(int id,bool primary=false,bool panel=false){
        HWND control=style.add(window,L"BUTTON",L"",WS_TABSTOP|BS_OWNERDRAW,id,winui::Style::Body,panel);
        if(primary)SetPropW(control,L"VibeLightPrimary",reinterpret_cast<HANDLE>(1));return control;}
    HWND toggle(int id){HWND control=button(id,false,true);winui::Style::setToggle(control,false);return control;}
    void build(){
        style.add(window,L"STATIC",L"VibeLight",SS_LEFT|SS_NOPREFIX,Brand,winui::Style::Brand);
        staticText(Version,winui::Style::Small);
        for(int id:{Brand,Version})SetPropW(node(id),L"VibeLightSidebar",reinterpret_cast<HANDLE>(1));
        button(hostui::Overview);button(hostui::TvAccess);button(hostui::Settings);button(hostui::Exit);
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
        applyCurrentTheme();
        fillLanguages();fillThemes();
        built=true;render();
        SetTimer(window,Tick,1000,nullptr);
    }
    void applyCurrentTheme(){
        const auto id=view.preferences.theme.empty()?std::string("prism"):view.preferences.theme;
        winui::Style::setActiveThemeId(id);
        style.applyTheme(id);
        if(window)RedrawWindow(window,nullptr,nullptr,RDW_INVALIDATE|RDW_ERASE|RDW_ALLCHILDREN);
    }
    void fillThemes(){
        HWND list=node(ThemeList);if(!list)return;SendMessageW(list,CB_RESETCONTENT,0,0);
        for(const char* name:{"Prisma","Esmeralda","Meia-noite","Clássico"}){
            const auto value=wide(t(name));SendMessageW(list,CB_ADDSTRING,0,reinterpret_cast<LPARAM>(value.c_str()));}
        int selected=0;for(int i=0;i<4;++i)if(view.preferences.theme==Themes[i])selected=i;
        SendMessageW(list,CB_SETCURSEL,selected,0);
    }
    void fillLanguages(){
        HWND list=node(LanguageList);SendMessageW(list,CB_RESETCONTENT,0,0);
        for(const char* name:{"Automatic","English","Português (Brasil)","Español"}){
            const auto value=wide(t(name));SendMessageW(list,CB_ADDSTRING,0,reinterpret_cast<LPARAM>(value.c_str()));}
        int selected=0;for(int i=0;i<4;++i)if(view.preferences.language==Languages[i])selected=i;
        SendMessageW(list,CB_SETCURSEL,selected,0);
    }
    void layout(){
        if(!built)return;RECT bounds{};GetClientRect(window,&bounds);
        const int w=MulDiv(bounds.right,96,static_cast<int>(winui::windowDpi(window)));
        const int h=MulDiv(bounds.bottom,96,static_cast<int>(winui::windowDpi(window)));
        for(HWND child=GetWindow(window,GW_CHILD);child;child=GetWindow(child,GW_HWNDNEXT))ShowWindow(child,SW_HIDE);
        panels.clear();marks.clear();const int x=210,cw=std::max(620,w-x-28),right=x+cw;
        place(Brand,22,28,150,36);place(Version,23,68,150,20);
        place(hostui::Overview,14,120,154,40);place(hostui::TvAccess,14,170,154,40);place(hostui::Settings,14,220,154,40);
        place(RunningChip,14,h-104,154,26);place(hostui::Exit,22,h-66,136,34);
        place(Title,x,24,cw-200,38);place(Subtitle,x,66,cw-200,22);
        place(Notice,x,h-34,cw,22);
        if(page==hostui::Overview){
            place(StartStop,right-170,28,170,36);
            int y=104;const int stepHeight=62,steps=static_cast<int>(screen.steps.size());
            const int setupHeight=40+steps*stepHeight+(screen.pin.empty()?0:34);
            card(x,y,cw,setupHeight);place(SetupLabel,x+20,y+12,cw-40,18);
            for(int i=0;i<steps;++i){
                const int top=y+38+i*stepHeight;const auto& step=screen.steps[i];
                marks.push_back({{style.px(x+20),style.px(top+10),style.px(x+48),style.px(top+38)},step.done,i+1});
                place(StepTitle+i,x+62,top+6,cw-360,22);place(StepDetail+i,x+62,top+30,cw-300,20);
                const bool action=step.action!=StepAction::None;
                place(StepChip+i,right-(action?330:160),top+12,140,24);
                place(StepButton+i,right-180,top+8,160,32,action);
            }
            if(!screen.pin.empty())place(PinText,x+62,y+38+steps*stepHeight,cw-80,28);
            y+=setupHeight+16;
            if(screen.stream){
                card(x,y,cw,128);place(StreamLabel,x+20,y+12,200,18);place(StreamTv,right-260,y+10,240,24);
                place(StreamGame,x+20,y+34,cw-40,32);
                const int kpiWidth=(cw-40)/3;
                for(int i=0;i<3;++i){place(KpiLabel+i,x+20+i*kpiWidth,y+74,kpiWidth-10,18);place(KpiValue+i,x+20+i*kpiWidth,y+94,kpiWidth-10,26);}
                y+=128+16;
            }
            card(x,y,cw,84);place(AddressLabel,x+20,y+12,cw-200,18);place(Address,x+20,y+34,cw-330,32);
            place(PortText,right-300,y+40,110,22,!screen.port.empty());
            place(CopyAddress,right-180,y+12,160,30);place(OtherAddresses,right-180,y+46,160,26,pc.multipleAddresses);
        }else if(page==hostui::TvAccess){
            card(x,104,cw,96);place(PairingLabel,x+20,116,cw-240,18);place(PairingText,x+20,138,cw-250,52);
            place(Countdown,right-200,112,180,40,screen.pairingOpen);place(PairingButton,right-180,156,160,32);
            int y=216;const int rows=static_cast<int>(screen.tvRows.size());
            const int pages=std::max(1,(rows+RowsPerPage-1)/RowsPerPage);tvPage=std::min(tvPage,pages-1);
            const int first=tvPage*RowsPerPage,shown=std::min(RowsPerPage,rows-first);
            const int listHeight=44+std::max(1,shown)*58+(pages>1?40:0);
            card(x,y,cw,listHeight);place(TvHeader,x+20,y+12,cw-40,18);
            if(!rows)place(EmptyTvs,x+20,y+44,cw-40,24);
            for(int i=0;i<shown;++i){
                const int index=first+i,top=y+40+i*58;const auto& row=screen.tvRows[index];
                if(renaming==row.id){place(RenameEdit,x+20,top+4,cw-420,28);place(RenameSave,right-360,top+4,160,30);place(RenameCancel,right-190,top+4,170,30);}
                else{place(RowTitle+index,x+20,top+4,cw-480,22);place(RowRename+index,right-360,top+8,160,30);place(RowRevoke+index,right-190,top+8,170,30);}
                place(RowDetail+index,x+20,top+28,cw-400,20);
                place(RowChip+index,right-490,top+10,120,24,row.streaming);
            }
            if(pages>1){place(TvsPrevious,x+20,y+listHeight-38,120,28);place(TvsNext,x+150,y+listHeight-38,120,28);}
            y+=listHeight+16;
            card(x,y,cw,showCertificate?110:52);place(CertificateLabel,x+20,y+16,cw-200,20);place(CertificateToggle,right-120,y+12,100,28);
            if(showCertificate)place(CertificateText,x+20,y+48,cw-40,52);
        }else{
            place(SettingsNote,x,66,cw,22);
            int y=104;card(x,y,cw,246);place(WindowsLabel,x+20,y+12,200,18);
            place(StartupText,x+20,y+38,cw-140,22);place(StartupHint,x+20,y+60,cw-140,20);place(StartupToggle,right-80,y+40,60,30);
            place(MinimizedText,x+20,y+94,cw-140,22);place(TrayHint,x+20,y+116,cw-140,20);place(MinimizedToggle,right-80,y+96,60,30);
            place(LanguageText,x+20,y+152,200,24);place(LanguageList,right-260,y+148,240,200);
            place(ThemeText,x+20,y+194,200,24);place(ThemeList,right-260,y+190,240,200);
            y+=246+14;card(x,y,cw,108);place(SunshineLabel,x+20,y+12,200,18);
            place(HostEdit,x+20,y+34,cw-220,30);place(HostChip,right-180,y+38,160,24);place(HostHint,x+20,y+72,cw-40,20);
            y+=108+14;card(x,y,cw,146);place(UpdatesLabel,x+20,y+12,300,18);
            place(UpdateText,x+20,y+36,cw-140,22);place(UpdateStatus,x+20,y+58,cw-140,20);place(UpdateToggle,right-80,y+38,60,30);
            place(LogsText,x+20,y+90,200,22);place(LogsHint,x+20,y+112,cw-360,20);
            place(OpenLogs,right-330,y+94,150,30);place(CopyLogs,right-170,y+94,150,30);
            y+=146+14;card(x,y,cw,showAdvanced?140:46);place(AdvancedToggle,x+20,y+10,cw-40,26);
            if(showAdvanced){
                place(PortLabel,x+20,y+48,220,22);place(PortEdit,x+240,y+44,100,28);place(PortSave,x+352,y+44,120,28);
                place(AdvancedHint,x+20,y+86,cw-240,40);place(Recover,right-200,y+90,180,30);
            }
        }
        InvalidateRect(window,nullptr,TRUE);
    }
    void render(){
        if(!built)return;
        const auto nowTick=GetTickCount64();
        view.pairingRemainingMs=enrollmentDeadline>nowTick?enrollmentDeadline-nowTick:0;
        const auto now=std::chrono::duration_cast<std::chrono::seconds>(std::chrono::system_clock::now().time_since_epoch()).count();
        TIME_ZONE_INFORMATION zone{};const auto zoneId=GetTimeZoneInformation(&zone);
        const auto bias=zone.Bias+(zoneId==TIME_ZONE_ID_DAYLIGHT?zone.DaylightBias:zoneId==TIME_ZONE_ID_STANDARD?zone.StandardBias:0);
        screen=hostview::describe(view,language(),now,-static_cast<std::int64_t>(bias)*60);
        const bool working=busy&&!quiet;
        // Sidebar
        label(Version,screen.version);label(RunningChip,screen.running);
        winui::Style::setChip(node(RunningChip),screen.runningKind==Chip::Ok?winui::Style::ChipOk:winui::Style::ChipIdle);
        label(hostui::Overview,t("Overview"));label(hostui::TvAccess,t("TVs"));label(hostui::Settings,t("Settings"));label(hostui::Exit,t("Exit"));
        for(int id:{hostui::Overview,hostui::TvAccess,hostui::Settings}){
            if(id==page)SetPropW(node(id),L"VibeLightSelected",reinterpret_cast<HANDLE>(1));else RemovePropW(node(id),L"VibeLightSelected");
            InvalidateRect(node(id),nullptr,TRUE);}
        // Header and notice
        if(page==hostui::Overview){label(Title,screen.title);label(Subtitle,screen.subtitle);}
        else if(page==hostui::TvAccess){label(Title,t("TVs"));label(Subtitle,t("Only TVs you approve can connect. Each TV remembers this PC."));}
        else{label(Title,t("Settings"));label(Subtitle,"");}
        label(StartStop,screen.startStop);
        if(view.running)RemovePropW(node(StartStop),L"VibeLightPrimary");else SetPropW(node(StartStop),L"VibeLightPrimary",reinterpret_cast<HANDLE>(1));
        const auto status=working?t("Working..."):!view.startupWarning.empty()?t(view.startupWarning):!notice.empty()?notice:t(view.status);
        label(Notice,status);
        // Overview
        label(SetupLabel,t("SETUP"));
        for(int i=0;i<static_cast<int>(screen.steps.size())&&i<3;++i){
            const auto& step=screen.steps[i];label(StepTitle+i,step.title);label(StepDetail+i,step.detail);label(StepChip+i,step.chip);
            winui::Style::setChip(node(StepChip+i),step.kind==Chip::Ok?winui::Style::ChipOk:step.kind==Chip::Warning?winui::Style::ChipWarning:
                step.kind==Chip::Error?winui::Style::ChipError:winui::Style::ChipIdle);
            label(StepButton+i,step.actionLabel);EnableWindow(node(StepButton+i),!working);
        }
        label(PinText,screen.pin);
        if(screen.stream){
            label(StreamLabel,t("NOW STREAMING"));label(StreamGame,screen.stream->game);label(StreamTv,screen.stream->tv);
            winui::Style::setChip(node(StreamTv),winui::Style::ChipOk);
            const std::string names[]={"Video","Bitrate","Duration"};const std::string values[]={screen.stream->video,screen.stream->bitrate,screen.stream->duration};
            for(int i=0;i<3;++i){label(KpiLabel+i,t(names[i]));label(KpiValue+i,values[i]);}
        }
        label(AddressLabel,t("ADDRESS FOR THE TV"));
        label(Address,pc.hasLanAddress?pc.primary:wide(t("No LAN address")));label(PortText,screen.port);
        label(CopyAddress,t("Copy"));label(OtherAddresses,t("Other addresses"));EnableWindow(node(CopyAddress),pc.hasLanAddress);
        // TVs
        label(PairingLabel,t(screen.pairingOpen?"PAIRING OPEN":"PAIRING CLOSED"));
        label(PairingText,screen.pairingOpen?hosttext::format(t("On the TV: open VibeLight and choose {0}. Approve the request that appears here."),{winui::utf8(pc.name)})
            :t("Pairing opens for 15 minutes."));
        label(Countdown,screen.countdown);label(PairingButton,t(screen.pairingOpen?"Close":"Pair a TV"));
        EnableWindow(node(PairingButton),!working&&view.running);
        label(TvHeader,screen.tvHeader);label(EmptyTvs,t("No TV authorized yet"));label(TvsPrevious,"<");label(TvsNext,">");
        for(int i=0;i<16;++i){
            const bool present=i<static_cast<int>(screen.tvRows.size());
            if(!present)continue;const auto& row=screen.tvRows[i];
            label(RowTitle+i,row.title);label(RowDetail+i,row.detail);label(RowChip+i,t("Streaming"));
            winui::Style::setChip(node(RowChip+i),winui::Style::ChipOk);
            label(RowRename+i,t("Rename"));label(RowRevoke+i,t("Revoke"));
            EnableWindow(node(RowRename+i),!working&&view.running);EnableWindow(node(RowRevoke+i),!working&&view.running);
        }
        label(RenameSave,t("Save"));label(RenameCancel,t("Cancel"));
        label(CertificateLabel,t("PC certificate (SHA-256): compare it on the TV while pairing"));
        label(CertificateToggle,t(showCertificate?"Hide":"Show"));
        label(CertificateText,view.fingerprint.empty()?wide(t("Start the gateway to create this PC's private identity.")):winui::certificate(view.fingerprint));
        // Settings
        label(SettingsNote,t("Changes apply at once."));label(WindowsLabel,t("WINDOWS"));
        label(StartupText,t("Start with Windows"));label(StartupHint,t("The gateway waits in the tray, ready for the TV."));
        label(MinimizedText,t("Start minimized to tray"));label(TrayHint,t("Closing the window keeps the gateway in the tray. Use Exit to close it."));
        winui::Style::setToggle(node(StartupToggle),view.startWithWindows);winui::Style::setToggle(node(MinimizedToggle),view.startMinimized);
        for(int id:{StartupToggle,MinimizedToggle})EnableWindow(node(id),!working&&view.startupEditable);
        label(LanguageText,t("Language"));EnableWindow(node(LanguageList),!working);
        label(ThemeText,t("Theme"));EnableWindow(node(ThemeList),!working);
        label(SunshineLabel,t("VIBESHINE / SUNSHINE"));label(HostHint,t("Use localhost when VibeShine / Sunshine runs on this PC. Press Enter to save."));
        if(GetFocus()!=node(HostEdit))label(HostEdit,view.host.empty()?std::string("localhost"):view.host);
        EnableWindow(node(HostEdit),!working&&view.running);
        if(!screen.steps.empty()){label(HostChip,screen.steps[0].chip);
            winui::Style::setChip(node(HostChip),screen.steps[0].kind==Chip::Ok?winui::Style::ChipOk:screen.steps[0].kind==Chip::Warning?winui::Style::ChipWarning:
                screen.steps[0].kind==Chip::Error?winui::Style::ChipError:winui::Style::ChipIdle);}
        label(UpdatesLabel,t("UPDATES AND SUPPORT"));label(UpdateText,t("Check for new versions"));label(UpdateStatus,screen.updateStatus);
        winui::Style::setToggle(node(UpdateToggle),view.preferences.checkUpdates);EnableWindow(node(UpdateToggle),!working);
        label(LogsText,t("Logs"));label(LogsHint,t("Open or copy the log folder path for a bug report. Nothing is sent."));
        label(OpenLogs,t("Open folder"));label(CopyLogs,t("Copy path"));
        label(AdvancedToggle,(showAdvanced?L"\x25BE ":L"\x25B8 ")+wide(t("ADVANCED")));
        label(PortLabel,t("Signaling port (default 8000)"));
        if(GetFocus()!=node(PortEdit))label(PortEdit,std::to_string(view.preferences.gatewayPort));
        label(PortSave,t("Save port"));EnableWindow(node(PortSave),!working);
        label(AdvancedHint,t("Recover an interrupted first-time setup. Existing identities and TV access are preserved."));
        label(Recover,t("Recover setup"));EnableWindow(node(Recover),!working&&!view.running);
        EnableWindow(node(StartStop),!working);
        tray.update(view.running);
        if(tray.available())SetPropW(window,L"VibeLightTrayAvailable",reinterpret_cast<HANDLE>(1));else RemovePropW(window,L"VibeLightTrayAvailable");
        if(view.setupComplete)SetPropW(window,L"VibeLightSetupComplete",reinterpret_cast<HANDLE>(1));else RemovePropW(window,L"VibeLightSetupComplete");
        // Controls move only when what is shown changes, not on every one-second refresh.
        std::string next=std::to_string(page)+"|"+(screen.stream?"s":"")+"|"+(screen.pin.empty()?"":"p")+"|"+(screen.pairingOpen?"o":"")+"|"+
            std::to_string(screen.tvRows.size())+"|"+renaming+"|"+(showCertificate?"c":"")+(showAdvanced?"a":"")+"|"+screen.port+"|"+
            std::to_string(tvPage)+"|"+(notice.empty()&&!working?"":"n")+"|"+(pc.multipleAddresses?"m":"");
        for(const auto& step:screen.steps)next+=std::to_string(static_cast<int>(step.action))+(step.done?"d":"");
        for(const auto& row:screen.tvRows)next+=row.streaming?"S":"-";
        if(next!=shape){shape=next;layout();}
    }
    void select(int next){page=next;renaming.clear();notice.clear();render();}
    bool copy(const std::wstring& target){
        if(!OpenClipboard(window))return false;
        const auto bytes=(target.size()+1)*sizeof(wchar_t);bool done=false;
        HGLOBAL memory=GlobalAlloc(GMEM_MOVEABLE,bytes);
        if(memory){void* data=GlobalLock(memory);if(data){memcpy(data,target.c_str(),bytes);GlobalUnlock(memory);
            if(EmptyClipboard()&&SetClipboardData(CF_UNICODETEXT,memory)){memory=nullptr;done=true;}}
            if(memory)GlobalFree(memory);}
        CloseClipboard();return done;
    }
    void say(const std::string& text){notice=text;render();}
    std::string preferencesArgument(const std::string& languageValue,bool checkUpdates,
        const std::string& themeValue={},std::uint16_t portValue=0)const{
        const std::string activeTheme=themeValue.empty()?(view.preferences.theme.empty()?std::string("prism"):view.preferences.theme):themeValue;
        const std::uint16_t activePort=portValue?portValue:view.preferences.gatewayPort;
        return nlohmann::json{{"language",languageValue},{"checkUpdates",checkUpdates},{"theme",activeTheme},{"gatewayPort",activePort}}.dump();}
    void run(HostAction action,std::string argument={},bool silent=false){
        if(busy){if(!silent)queued=std::make_pair(action,std::move(argument));return;}
        if(action==HostAction::Start||action==HostAction::List){pc=localPcInfo();label(Address,pc.primary);}
        busy=true;quiet=silent;active=action;if(!silent)notice.clear();render();
        const auto previous=view;const auto previousDeadline=enrollmentDeadline;
        worker=std::thread([this,action,argument=std::move(argument),previous,previousDeadline]{
            HostView result;
            try{result=operation(action,argument);}
            catch(...){result=previous;result.pin.clear();const auto now=GetTickCount64();result.pairingRemainingMs=previousDeadline>now?previousDeadline-now:0;
                result.status=action==HostAction::SaveStartup||action==HostAction::FinishSetup?
                    "Windows options were not saved. Check permissions and use a shorter application path.":
                    action==HostAction::StartSaved?"Saved setup could not start. Check the private setup, then press Start gateway.":
                    action==HostAction::Poll?previous.status:"Operation failed. Private files were preserved. Check the gateway setup.";}
            {const std::lock_guard lock(mutex);completed=std::move(result);}PostMessageW(window,Completed,0,0);
        });
    }
    void finish(){
        if(worker.joinable())worker.join();
        {const std::lock_guard lock(mutex);if(completed){view=std::move(*completed);completed.reset();}}
        enrollmentDeadline=view.pairingRemainingMs?GetTickCount64()+view.pairingRemainingMs:0;
        busy=false;quiet=false;
        if(active==HostAction::Stop||active==HostAction::Start||active==HostAction::StartSaved){checkedSunshine=false;finishedSetup=false;}
        if(active==HostAction::RenameTv&&view.status=="TV renamed.")renaming.clear();
        if(active==HostAction::SaveWindowPreferences){fillLanguages();fillThemes();applyCurrentTheme();}
        if(closing){if(view.running&&active==HostAction::Stop){closing=false;render();}
            else if(view.running)run(HostAction::Stop);else DestroyWindow(window);return;}
        render();
        if(active==HostAction::StartSaved){
            if(backgroundStart&&view.running&&view.startupWarning.empty()&&tray.available())ShowWindow(window,SW_HIDE);
            else restore();backgroundStart=false;
        }
        if(queued){auto next=std::move(*queued);queued.reset();run(next.first,std::move(next.second));return;}
        automatic();
    }
    // What runs by itself: the first Sunshine check after a start, finishing setup once everything is paired.
    void automatic(){
        if(busy||closing)return;
        if(screen.checkSunshine&&!checkedSunshine){checkedSunshine=true;run(HostAction::TestSunshine,{},true);return;}
        if(screen.autoFinishSetup&&!finishedSetup){finishedSetup=true;run(HostAction::FinishSetup,{},true);return;}
    }
    void tick(){
        if(!built||closing)return;render();
        if(busy||!view.running)return;const auto now=GetTickCount64();
        if(screen.pollPairing&&now-lastPairingPoll>=3000){lastPairingPoll=now;run(HostAction::PairStatus,{},true);return;}
        // The PC's network adapter is not known yet: ask Sunshine again every 20 seconds, quietly, until it is.
        if(screen.recheckWake&&!screen.pollPairing&&!view.stream&&now-lastWakeCheck>=20000){lastWakeCheck=now;run(HostAction::TestSunshine,{},true);return;}
        if(IsWindowVisible(window)&&now-lastPoll>=3000){lastPoll=now;run(HostAction::Poll,{},true);return;}
        automatic();
    }
    void restore(){backgroundStart=false;ShowWindow(window,SW_RESTORE);SetForegroundWindow(window);SetFocus(node(page));}
    void hide(){if(tray.available())ShowWindow(window,SW_HIDE);else ShowWindow(window,SW_MINIMIZE);}
    int ask(const char* text,const char* title,UINT icon){
        return MessageBoxW(window,wide(t(text)).c_str(),wide(t(title)).c_str(),MB_YESNO|icon|MB_DEFBUTTON2);}
    void requestExit(){
        if(closing)return;restore();
        if(view.running&&ask("Disconnect active streams and exit VibeLight? Games stay open on the PC.","Exit VibeLight",MB_ICONQUESTION|MB_TOPMOST)!=IDYES)return;
        closing=true;if(!busy){if(view.running)run(HostAction::Stop);else DestroyWindow(window);}
    }
    void saveHost(){
        const auto value=winui::text(node(HostEdit));
        if(!busy&&view.running&&!value.empty()&&value!=(view.host.empty()?"localhost":view.host))run(HostAction::SaveHost,value);
    }
    void saveName(){
        if(renaming.empty())return;
        const auto name=winui::text(node(RenameEdit));
        try{(void)TvLabels::validName(name);}catch(const std::exception& error){say(t(error.what()));return;}
        run(HostAction::RenameTv,nlohmann::json{{"id",renaming},{"name",name}}.dump());
    }
    void command(int id){
        if(id==hostui::Exit){requestExit();return;}
        if(id==hostui::Restore){restore();return;}
        if(id==hostui::Overview||id==hostui::TvAccess||id==hostui::Settings){restore();select(id);return;}
        if(id==CopyAddress){const auto target=pc.primary+(view.gatewayPort==8000?L"":L":"+std::to_wstring(view.gatewayPort));
            say(t(copy(target)?"Address copied.":"Clipboard unavailable. Select and copy the text instead."));return;}
        if(id==OpenLogs){
            const auto rc=reinterpret_cast<INT_PTR>(ShellExecuteW(window,L"open",wide(view.logFolder).c_str(),nullptr,nullptr,SW_SHOWNORMAL));
            say(t(rc>32?"Log folder opened.":"Could not open log folder."));return;}
        if(id==CopyLogs){say(t(copy(wide(view.logFolder))?"Log folder path copied.":"Clipboard unavailable. Select and copy the text instead."));return;}
        if(id==PortSave){
            const auto raw=winui::text(node(PortEdit));
            try{
                const int parsed=std::stoi(raw);
                if(parsed<1||parsed>65535){say(t("Port must be between 1 and 65535."));return;}
                run(HostAction::SaveWindowPreferences,preferencesArgument(view.preferences.language,view.preferences.checkUpdates,view.preferences.theme,static_cast<std::uint16_t>(parsed)));
            }catch(...){say(t("Port must be between 1 and 65535."));}
            return;}
        if(id==OtherAddresses){MessageBoxW(window,(wide(t("Enter a local IPv4, ULA IPv6 or LAN hostname on the TV. Use [IPv6]:port for a custom port."))+L"\r\n\r\n"+pc.addresses).c_str(),
            L"VibeLight",MB_OK|MB_ICONINFORMATION);return;}
        if(id==CertificateToggle){showCertificate=!showCertificate;render();return;}
        if(id==AdvancedToggle){showAdvanced=!showAdvanced;render();return;}
        if(id==TvsPrevious){tvPage=std::max(0,tvPage-1);renaming.clear();render();return;}
        if(id==TvsNext){++tvPage;renaming.clear();render();return;}
        if(id==RenameCancel){renaming.clear();render();return;}
        if(id==RenameSave){saveName();return;}
        if(id>=RowRename&&id<RowRename+16){
            const auto index=static_cast<std::size_t>(id-RowRename);if(index>=screen.tvRows.size())return;
            renaming=screen.tvRows[index].id;std::string current;
            for(const auto& tv:view.tvs)if(tv.id==renaming)current=tv.name;
            label(RenameEdit,current);render();SetFocus(node(RenameEdit));SendMessageW(node(RenameEdit),EM_SETSEL,0,-1);return;
        }
        if(id>=RowRevoke&&id<RowRevoke+16){
            const auto index=static_cast<std::size_t>(id-RowRevoke);if(index>=screen.tvRows.size())return;
            if(ask("Remove this TV's access and disconnect its active stream? Other TVs keep their access.","Revoke TV",MB_ICONWARNING)==IDYES)
                run(HostAction::Revoke,screen.tvRows[index].id);
            return;
        }
        if(id==StartupToggle||id==MinimizedToggle){
            const bool startup=id==StartupToggle?!view.startWithWindows:view.startWithWindows,minimized=id==MinimizedToggle?!view.startMinimized:view.startMinimized;
            run(HostAction::SaveStartup,nlohmann::json{{"startWithWindows",startup},{"startMinimized",minimized}}.dump());return;
        }
        if(id==UpdateToggle){run(HostAction::SaveWindowPreferences,preferencesArgument(view.preferences.language,!view.preferences.checkUpdates));return;}
        if(id==hostui::Stop||id==hostui::Start||id==StartStop){
            const bool stop=id==hostui::Stop||(id==StartStop&&view.running);
            if(stop){restore();if(ask("Disconnect active streams? Games stay open on the PC.","Stop gateway",MB_ICONQUESTION)!=IDYES)return;run(HostAction::Stop);}
            else run(HostAction::Start);
            return;
        }
        if(id==Recover){if(ask("Recover an interrupted first-time setup? Incomplete files are preserved. Existing identities and pairings are never reset.","Recover setup",MB_ICONQUESTION)==IDYES)run(HostAction::RecoverSetup);return;}
        if(id==hostui::OpenTv){restore();page=hostui::TvAccess;run(HostAction::OpenTv);return;}
        if(id==PairingButton){run(screen.pairingOpen?HostAction::CloseTv:HostAction::OpenTv);return;}
        if(id>=StepButton&&id<StepButton+3){
            const auto& step=screen.steps[static_cast<std::size_t>(id-StepButton)];
            if(step.action==StepAction::PairSunshine)run(HostAction::PairSunshine);
            else if(step.action==StepAction::CheckSunshine)run(HostAction::TestSunshine);
            else if(step.action==StepAction::PairTv){page=hostui::TvAccess;run(HostAction::OpenTv);}
            return;
        }
    }
};
LRESULT CALLBACK procedure(HWND window,UINT message,WPARAM wParam,LPARAM lParam){
    auto* ui=reinterpret_cast<Ui*>(GetWindowLongPtrW(window,GWLP_USERDATA));
    if(message==WM_NCCREATE){ui=static_cast<Ui*>(reinterpret_cast<CREATESTRUCTW*>(lParam)->lpCreateParams);
        ui->window=window;SetWindowLongPtrW(window,GWLP_USERDATA,reinterpret_cast<LONG_PTR>(ui));}
    if(!ui)return DefWindowProcW(window,message,wParam,lParam);
    if(message==ShowWindowRequest){ui->restore();return 0;}
    if(message==ui->taskbarCreated&&ui->built){
        ui->tray.shellRestarted();ui->render();if(!ui->tray.available()&&!IsWindowVisible(window))ui->restore();return 0;
    }
    if(message==WindowsTray::Callback){
        const auto event=LOWORD(lParam);
        if(event==WM_LBUTTONDBLCLK||event==NIN_SELECT||event==NIN_KEYSELECT)ui->restore();
        else if(event==WM_CONTEXTMENU||event==WM_RBUTTONUP)ui->tray.menu(ui->view.running,ui->busy);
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
        else{ui->shape.clear();ui->layout();}return 0;
    }
    if(message==WM_GETMINMAXINFO){auto* sizes=reinterpret_cast<MINMAXINFO*>(lParam);
        sizes->ptMinTrackSize={ui->style.px(900),ui->style.px(740)};return 0;}
    if(message==WM_DPICHANGED){
        ui->style.setDpi(HIWORD(wParam));ui->style.fonts(window);const auto* rect=reinterpret_cast<RECT*>(lParam);
        SetWindowPos(window,nullptr,rect->left,rect->top,rect->right-rect->left,rect->bottom-rect->top,SWP_NOACTIVATE|SWP_NOZORDER);
        ui->shape.clear();ui->layout();return 0;
    }
    if(message==WM_TIMER&&wParam==Tick){ui->tick();return 0;}
    if(message==Completed){ui->finish();return 0;}
    if(message==WM_CLOSE){
        if(ui->tray.available())ui->hide();else ui->requestExit();return 0;
    }
    if(message==WM_QUERYENDSESSION)return TRUE;
    if(message==WM_ENDSESSION&&wParam){ui->closing=true;if(!ui->busy){if(ui->view.running)ui->run(HostAction::Stop);else DestroyWindow(window);}return 0;}
    if(message==WM_DESTROY){ui->tray.remove();RemovePropW(window,ui->profileProperty.c_str());KillTimer(window,Tick);PostQuitMessage(0);return 0;}
    if(message==WM_COMMAND&&!ui->closing){
        const auto id=LOWORD(wParam),code=HIWORD(wParam);
        if(id==LanguageList){
            if(code==CBN_SELCHANGE){const auto index=SendMessageW(ui->node(LanguageList),CB_GETCURSEL,0,0);
                if(index>=0&&index<4)ui->run(HostAction::SaveWindowPreferences,ui->preferencesArgument(Languages[index],ui->view.preferences.checkUpdates));}
            return 0;
        }
        if(id==ThemeList){
            if(code==CBN_SELCHANGE){const auto index=SendMessageW(ui->node(ThemeList),CB_GETCURSEL,0,0);
                if(index>=0&&index<4){
                    ui->view.preferences.theme=Themes[index];
                    ui->applyCurrentTheme();
                    ui->run(HostAction::SaveWindowPreferences,ui->preferencesArgument(ui->view.preferences.language,ui->view.preferences.checkUpdates,Themes[index]));
                }}
            return 0;
        }
        if(id==HostEdit){if(code==EN_KILLFOCUS)ui->saveHost();return 0;}
        if(id==RenameEdit||id==Address||id==PortEdit)return 0;
        if(code!=BN_CLICKED&&code!=0)return 0;
        ui->command(id);return 0;
    }
    return DefWindowProcW(window,message,wParam,lParam);
}
}
int runWindowsGatewayUi(HostOperation operation,const HostUiOptions& options){
    winui::enableDpiAwareness();Ui ui;ui.operation=std::move(operation);ui.pc=localPcInfo();ui.view=options.initial;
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
    ui.tray.add(window);ui.build();
    if(options.startSaved){
        // A manual launch opens the window even when an older profile saved tray ON.
        ui.backgroundStart=options.startupLaunch&&ui.view.startMinimized&&ui.tray.available()&&ui.view.startupWarning.empty();
        if(!ui.backgroundStart)ui.restore();ui.run(HostAction::StartSaved);
    }else{ui.restore();SetFocus(ui.node(StartStop));}
    MSG message{};int read;
    while((read=GetMessageW(&message,nullptr,0,0))>0){
        // Enter in the host field saves it; Enter while renaming a TV saves the name.
        if(message.message==WM_KEYDOWN&&message.wParam==VK_RETURN){
            if(message.hwnd==ui.node(HostEdit)){ui.saveHost();continue;}
            if(message.hwnd==ui.node(RenameEdit)){ui.saveName();continue;}
        }
        if(!IsDialogMessageW(window,&message)){TranslateMessage(&message);DispatchMessageW(&message);}
    }
    if(ui.worker.joinable())ui.worker.join();if(IsWindow(window))DestroyWindow(window);return read<0?1:0;
}
}
