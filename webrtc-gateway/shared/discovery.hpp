#pragma once
#include <string>
#include <cstdint>

// Discovery is an unauthenticated hint, never a certificate or authorization.
namespace vibelight { namespace discovery {
constexpr unsigned short Port=8001;
constexpr std::size_t QueryBytes=256,MaxName=96,MaxHosts=16;
inline bool nonce(const std::string& value){
    if(value.size()!=32)return false;
    for(char c:value)if(!((c>='0'&&c<='9')||(c>='a'&&c<='f')))return false;
    return true;
}
inline bool validName(const std::string& value){
    if(value.empty()||value.size()>MaxName)return false;
    for(unsigned char c:value)if(c<32||c==127)return false;
    return true;
}
inline std::string query(const std::string& token){
    if(!nonce(token))return {};
    std::string result="VBL-RTC-QUERY/1\n"+token+"\n";result.resize(QueryBytes,'\0');return result;
}
inline std::string readQuery(const std::string& value){
    const std::string prefix="VBL-RTC-QUERY/1\n";
    if(value.size()!=QueryBytes||value.compare(0,prefix.size(),prefix)!=0||value[prefix.size()+32]!='\n')return {};
    for(std::size_t i=prefix.size()+33;i<value.size();++i)if(value[i])return {};
    const auto token=value.substr(prefix.size(),32);return nonce(token)?token:std::string{};
}
inline std::string reply(const std::string& token,const std::string& name,std::uint16_t gatewayPort=8000){
    return nonce(token)&&validName(name)&&gatewayPort?"VBL-RTC-HOST/1\n"+token+"\n"+std::to_string(gatewayPort)+"\n"+name:std::string{};
}
inline std::string readReply(const std::string& value,const std::string& token,std::uint16_t gatewayPort=8000){
    const auto prefix="VBL-RTC-HOST/1\n"+token+"\n"+std::to_string(gatewayPort)+"\n";
    if(!nonce(token)||value.size()>QueryBytes||value.compare(0,prefix.size(),prefix)!=0)return {};
    const auto name=value.substr(prefix.size());return validName(name)?name:std::string{};
}
}}
