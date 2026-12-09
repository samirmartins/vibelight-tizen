#include "gateway/WindowsGatewayDiscovery.h"
#include "../../../shared/discovery.hpp"
#include <array>
#include <map>

namespace gateway {
bool WindowsGatewayDiscovery::start(std::string name,std::chrono::milliseconds lifetime,std::function<bool()> available,std::uint16_t gatewayPort){
    stop();
    if(!vibelight::discovery::validName(name))name="VibeLight PC";
    if(!gatewayPort||lifetime.count()<1||lifetime>std::chrono::minutes(15)||!available)return false;
    WSADATA data{};if(WSAStartup(MAKEWORD(2,2),&data))return false;winsock_=true;
    socket_=::socket(AF_INET,SOCK_DGRAM,IPPROTO_UDP);
    network_=WSACreateEvent();stopping_=CreateEventW(nullptr,TRUE,FALSE,nullptr);
    const BOOL exclusive=TRUE;sockaddr_in address{};address.sin_family=AF_INET;address.sin_port=htons(vibelight::discovery::Port);
    if(socket_==INVALID_SOCKET||network_==WSA_INVALID_EVENT||!stopping_||
        setsockopt(socket_,SOL_SOCKET,SO_EXCLUSIVEADDRUSE,reinterpret_cast<const char*>(&exclusive),sizeof(exclusive))||
        bind(socket_,reinterpret_cast<sockaddr*>(&address),sizeof(address))||WSAEventSelect(socket_,network_,FD_READ)){
        stop();return false;
    }
    try{thread_=std::thread([this,name=std::move(name),lifetime,available=std::move(available),gatewayPort]{
        const auto deadline=GetTickCount64()+static_cast<ULONGLONG>(lifetime.count());
        HANDLE events[]={stopping_,network_};std::map<ULONG,ULONGLONG> recent;ULONGLONG window=0;unsigned sent=0;
        while(true){
            const auto before=GetTickCount64();if(before>=deadline)break;
            const auto result=WaitForMultipleObjects(2,events,FALSE,static_cast<DWORD>(deadline-before));
            if(result!=WAIT_OBJECT_0+1)break;
            WSANETWORKEVENTS ready{};if(WSAEnumNetworkEvents(socket_,network_,&ready))break;
            // Winsock re-arms FD_READ if further datagrams remain.
            std::array<char,vibelight::discovery::QueryBytes+1> bytes{};sockaddr_in peer{};int size=sizeof(peer);
            const int count=recvfrom(socket_,bytes.data(),static_cast<int>(bytes.size()),0,reinterpret_cast<sockaddr*>(&peer),&size);
            if(count<=0||size!=sizeof(peer)||peer.sin_family!=AF_INET)continue;
            const auto ip=ntohl(peer.sin_addr.s_addr);if(!ip||(ip>>24)>=224)continue;
            const auto token=vibelight::discovery::readQuery(std::string(bytes.data(),count));if(token.empty())continue;
            const auto now=GetTickCount64();if(now-window>=1000){window=now;sent=0;recent.clear();}
            if(sent>=32||(recent.count(ip)&&now-recent[ip]<250)||!available())continue;
            const auto response=vibelight::discovery::reply(token,name,gatewayPort);
            (void)sendto(socket_,response.data(),static_cast<int>(response.size()),0,reinterpret_cast<sockaddr*>(&peer),sizeof(peer));
            recent[ip]=now;++sent;
        }
        closesocket(socket_);socket_=INVALID_SOCKET;
    });}catch(...){stop();return false;}
    return true;
}
void WindowsGatewayDiscovery::stop(){
    if(stopping_)SetEvent(stopping_);if(thread_.joinable())thread_.join();
    if(socket_!=INVALID_SOCKET){closesocket(socket_);socket_=INVALID_SOCKET;}
    if(network_!=WSA_INVALID_EVENT){WSACloseEvent(network_);network_=WSA_INVALID_EVENT;}
    if(stopping_){CloseHandle(stopping_);stopping_=nullptr;}
    if(winsock_){WSACleanup();winsock_=false;}
}
}
