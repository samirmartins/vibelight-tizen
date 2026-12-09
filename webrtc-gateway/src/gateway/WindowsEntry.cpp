#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#include <shellapi.h>
#include <cstdio>
#include <string>
#include <vector>
#include "gateway/WindowsUiStyle.h"
#include "gateway/GatewayArguments.h"

int vibelightGatewayMain(int argc,char** argv);

int WINAPI wWinMain(HINSTANCE,HINSTANCE,PWSTR,int){
    int count=0;LPWSTR* arguments=CommandLineToArgvW(GetCommandLineW(),&count);
    if(!arguments)return 1;
    std::vector<std::string> strings;strings.reserve(count);
    try{for(int i=0;i<count;++i)strings.push_back(gateway::winui::utf8(arguments[i]));}
    catch(...){LocalFree(arguments);return 1;}LocalFree(arguments);
    std::vector<char*> values;for(auto& value:strings)values.push_back(value.data());values.push_back(nullptr);
    const bool managed=gateway::managedGatewayInvocation(count,values.data());
    // Explicit CLI use may attach an existing terminal; never allocate or launch one.
    if(!managed){
        const HANDLE output=GetStdHandle(STD_OUTPUT_HANDLE),error=GetStdHandle(STD_ERROR_HANDLE);
        if(AttachConsole(ATTACH_PARENT_PROCESS)){
            if(!output||output==INVALID_HANDLE_VALUE)std::freopen("CONOUT$","w",stdout);
            if(!error||error==INVALID_HANDLE_VALUE)std::freopen("CONOUT$","w",stderr);
        }
    }
    const int result=vibelightGatewayMain(count,values.data());
    if(result&&managed)MessageBoxW(nullptr,L"VibeLight could not open its private setup. Close any other instance and check the application folder. Existing pairings were preserved.",
        L"VibeLight WebRTC",MB_OK|MB_ICONERROR);
    return result;
}
