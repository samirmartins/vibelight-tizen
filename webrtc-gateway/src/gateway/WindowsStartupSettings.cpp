#include "gateway/WindowsStartupSettings.h"
#include "gateway/WindowsGatewayUi.h"
#include "gateway/PrivateRuntimeFile.h"
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#include <openssl/evp.h>
#include <nlohmann/json.hpp>
#include <cstring>
#include <stdexcept>

namespace gateway {
namespace {
constexpr auto RunKey=L"Software\\Microsoft\\Windows\\CurrentVersion\\Run";
struct Key {HKEY value=nullptr;~Key(){if(value)RegCloseKey(value);}};
struct RawValue {DWORD type;std::vector<unsigned char> bytes;bool operator==(const RawValue&)const=default;};
std::optional<RawValue> readRun(const std::wstring& name){
    Key key;LONG error=RegOpenKeyExW(HKEY_CURRENT_USER,RunKey,0,KEY_QUERY_VALUE,&key.value);
    if(error==ERROR_FILE_NOT_FOUND)return {};
    if(error!=ERROR_SUCCESS)throw std::runtime_error("Windows startup settings are unavailable");
    DWORD type=0,size=0;error=RegQueryValueExW(key.value,name.c_str(),nullptr,&type,nullptr,&size);
    if(error==ERROR_FILE_NOT_FOUND)return {};
    if(error!=ERROR_SUCCESS||size>16384)throw std::runtime_error("Windows startup entry is invalid");
    RawValue result{type,std::vector<unsigned char>(size)};
    error=RegQueryValueExW(key.value,name.c_str(),nullptr,&result.type,result.bytes.data(),&size);
    if(error!=ERROR_SUCCESS)throw std::runtime_error("Windows startup entry could not be read");
    result.bytes.resize(size);return result;
}
void writeRun(const std::wstring& name,const std::optional<RawValue>& value){
    Key key;
    LONG error=value?RegCreateKeyExW(HKEY_CURRENT_USER,RunKey,0,nullptr,0,KEY_SET_VALUE,nullptr,&key.value,nullptr):
        RegOpenKeyExW(HKEY_CURRENT_USER,RunKey,0,KEY_SET_VALUE,&key.value);
    if(!value&&error==ERROR_FILE_NOT_FOUND)return;
    if(error!=ERROR_SUCCESS)throw std::runtime_error("Windows startup could not be changed");
    error=value?RegSetValueExW(key.value,name.c_str(),0,value->type,value->bytes.data(),static_cast<DWORD>(value->bytes.size())):
        RegDeleteValueW(key.value,name.c_str());
    if(error!=ERROR_SUCCESS&&!(error==ERROR_FILE_NOT_FOUND&&!value))throw std::runtime_error("Windows startup could not be changed");
}
RawValue runValue(const std::wstring& command){
    RawValue value{REG_SZ,std::vector<unsigned char>((command.size()+1)*sizeof(wchar_t))};
    std::memcpy(value.bytes.data(),command.c_str(),value.bytes.size());return value;
}
struct FindProfile {std::wstring property;HWND window=nullptr;};
BOOL CALLBACK findProfile(HWND window,LPARAM data){
    auto& search=*reinterpret_cast<FindProfile*>(data);wchar_t name[64]{};GetClassNameW(window,name,64);
    if(std::wstring(name)==L"VibeLightGatewayManager"&&GetPropW(window,search.property.c_str())){search.window=window;return FALSE;}
    return TRUE;
}
}
std::wstring quoteWindowsArgument(const std::wstring& argument){
    if(argument.find(L'\0')!=std::wstring::npos)throw std::invalid_argument("Invalid Windows argument");
    std::wstring result=L"\"";std::size_t slashes=0;
    for(wchar_t character:argument){
        if(character==L'\\'){++slashes;continue;}
        result.append(character==L'\"'?slashes*2+1:slashes,L'\\');slashes=0;result+=character;
    }
    result.append(slashes*2,L'\\');result+=L'\"';return result;
}
std::filesystem::path currentWindowsExecutable(){
    std::wstring path(32768,0);const DWORD size=GetModuleFileNameW(nullptr,path.data(),static_cast<DWORD>(path.size()));
    if(!size||size>=path.size())throw std::runtime_error("Unable to locate this gateway executable");
    path.resize(size);return std::filesystem::path(path);
}
std::wstring WindowsStartupSettings::profileName(const std::filesystem::path& root){
    auto normalized=std::filesystem::absolute(root).lexically_normal().wstring();
    const auto rootSize=std::filesystem::absolute(root).root_path().wstring().size();
    while(normalized.size()>rootSize&&(normalized.back()==L'\\'||normalized.back()==L'/'))normalized.pop_back();
    if(!normalized.empty())CharLowerBuffW(normalized.data(),static_cast<DWORD>(normalized.size()));
    unsigned char digest[32]{};unsigned size=0;
    if(EVP_Digest(normalized.data(),normalized.size()*sizeof(wchar_t),digest,&size,EVP_sha256(),nullptr)!=1||size!=32)
        throw std::runtime_error("Unable to identify the local gateway profile");
    constexpr wchar_t hex[]=L"0123456789abcdef";std::wstring result=L"VibeLightWebRTC-";
    for(unsigned i=0;i<16;++i){result+=hex[digest[i]>>4];result+=hex[digest[i]&15];}return result;
}
WindowsStartupSettings::WindowsStartupSettings(std::filesystem::path root,std::filesystem::path executable):
    root_(std::filesystem::absolute(root).lexically_normal()),executable_(std::move(executable)),valueName_(profileName(root_)){
    if(!executable_.is_absolute()||executable_.native().find(L'\0')!=std::wstring::npos)
        throw std::invalid_argument("An absolute gateway executable path is required");
}
WindowsStartupPreferences WindowsStartupSettings::load()const{
    const auto contents=readPrivateRuntimeFile(root_/"windows-ui.private");if(!contents)return {};
    try{
        if(contents->size()>512)throw std::runtime_error("Oversized settings");
        const auto value=nlohmann::json::parse(*contents);
        return decodeStartupPreferences(value);
    }catch(...){throw std::runtime_error("Saved Windows options are invalid; private files were preserved");}
}
std::wstring WindowsStartupSettings::command()const{
    const auto result=quoteWindowsArgument(executable_.wstring())+L" --manage --startup "+quoteWindowsArgument(L"--data-dir="+root_.wstring());
    if(result.size()>260)throw std::runtime_error("Move the gateway to a shorter path before enabling Windows startup");
    return result;
}
bool WindowsStartupSettings::registered()const{
    const auto value=readRun(valueName_);return value&&*value==runValue(command());
}
void WindowsStartupSettings::save(const WindowsStartupPreferences& preferences)const{
    const auto previousPreferences=load(); // Never overwrite corrupt or redirected storage.
    const auto previous=readRun(valueName_);
    const std::optional<RawValue> next=preferences.startWithWindows?std::optional<RawValue>(runValue(command())):std::nullopt;
    const bool changed=previous!=next;
    if(changed)writeRun(valueName_,next);
    try{
        const auto path=root_/"windows-ui.private";
        if(previousPreferences!=preferences||!std::filesystem::exists(path))
            writePrivateRuntimeFile(path,encodeStartupPreferences(preferences).dump());
    }catch(...){
        // Do not overwrite a concurrent external change when rolling back our own entry.
        if(changed&&readRun(valueName_)==next)writeRun(valueName_,previous);
        throw;
    }
}
bool WindowsStartupSettings::showExisting(const std::filesystem::path& root,bool restore){
    FindProfile search{L"VibeLightProfile."+profileName(root)};
    EnumWindows(findProfile,reinterpret_cast<LPARAM>(&search));
    if(!search.window)return false;
    return !restore||PostMessageW(search.window,hostui::ShowWindowRequest,0,0)!=0;
}
}
