#pragma once
#ifdef _WIN32
#include <winsock2.h>
#include <ws2tcpip.h>
#else
#include <arpa/inet.h>
#endif
#include <algorithm>
#include <array>
#include <charconv>
#include <cstdint>
#include <stdexcept>
#include <string>
#include <string_view>

namespace gateway {
inline std::uint16_t gatewayPort(std::string_view value){
    if(value.empty())throw std::invalid_argument("Gateway port must be an integer from 1 to 65535");
    unsigned port=0;const auto result=std::from_chars(value.data(),value.data()+value.size(),port);
    if(value.size()>5||result.ec!=std::errc{}||result.ptr!=value.data()+value.size()||port<1||port>65535)
        throw std::invalid_argument("Gateway port must be an integer from 1 to 65535");
    return static_cast<std::uint16_t>(port);
}
inline bool localSignalingIpv4(const unsigned char* bytes){
    return bytes[0]==10||bytes[0]==127||(bytes[0]==172&&bytes[1]>=16&&bytes[1]<=31)||
        (bytes[0]==192&&bytes[1]==168)||(bytes[0]==169&&bytes[1]==254&&bytes[2]>0&&bytes[2]<255);
}
// OS address parsing; no DNS. This exposure limit does not authenticate the LAN.
inline bool localSignalingAddress(std::string_view address){
    if(address.empty()||address.size()>128||address.find('\0')!=std::string_view::npos)return false;
    const auto zone=address.find('%');
    if(zone!=std::string_view::npos){
        const auto scope=address.substr(zone+1);
        if(scope.empty()||!std::all_of(scope.begin(),scope.end(),[](char c){return c>='0'&&c<='9';}))return false;
        address=address.substr(0,zone);
    }
    std::array<unsigned char,16> bytes{};const std::string text(address);
    if(inet_pton(AF_INET,text.c_str(),bytes.data())==1)return zone==std::string_view::npos&&localSignalingIpv4(bytes.data());
    if(inet_pton(AF_INET6,text.c_str(),bytes.data())!=1)return false;
    const bool linkLocal=bytes[0]==0xfe&&(bytes[1]&0xc0)==0x80;
    if(zone!=std::string_view::npos)return linkLocal;
    const bool loopback=std::all_of(bytes.begin(),bytes.begin()+15,[](auto byte){return byte==0;})&&bytes[15]==1;
    const bool mapped=std::all_of(bytes.begin(),bytes.begin()+10,[](auto byte){return byte==0;})&&bytes[10]==0xff&&bytes[11]==0xff;
    return loopback||linkLocal||(bytes[0]&0xfe)==0xfc||(mapped&&localSignalingIpv4(bytes.data()+12));
}
inline bool localSignalingPeer(std::string_view peer){
    // libdatachannel 0.24.5 concatenates hostname + ':' + service, without IPv6
    // brackets. Split the service from the right, or accept bracketed authorities.
    std::string_view address=peer,port;
    if(peer.starts_with('[')){
        const auto end=peer.find(']');
        if(end==std::string_view::npos||end+1>=peer.size()||peer[end+1]!=':')return false;
        address=peer.substr(1,end-1);port=peer.substr(end+2);
    }else if(const auto colon=peer.rfind(':');colon!=std::string_view::npos){
        address=peer.substr(0,colon);port=peer.substr(colon+1);
    }else return localSignalingAddress(address); // Existing address-only IPv4 callers.
    try{(void)gatewayPort(port);}catch(const std::invalid_argument&){return false;}
    return localSignalingAddress(address);
}
}
