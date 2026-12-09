#pragma once
#include "gateway/LanSignaling.h"
#include <rtc/configuration.hpp>
#include <filesystem>

namespace gateway {
inline rtc::WebSocketServerConfiguration signalingConfiguration(std::uint16_t port,bool lanWebSocket,
    const std::filesystem::path& certificate,const std::filesystem::path& key,
    const std::string& password,std::size_t maxMessageSize){
    (void)gatewayPort(std::to_string(port));
    if(!std::filesystem::is_regular_file(certificate)||!std::filesystem::is_regular_file(key))
        throw std::invalid_argument("Private gateway identity certificate/key files are required");
    rtc::WebSocketServerConfiguration configuration;
    configuration.port=port;
    // Unset bindAddress lets libdatachannel select its dual-stack listener.
    configuration.enableTls=!lanWebSocket;
    if(configuration.enableTls){
        configuration.certificatePemFile=certificate.string();configuration.keyPemFile=key.string();
        if(!password.empty())configuration.keyPemPass=password;
    }
    configuration.connectionTimeout=std::chrono::seconds(10);
    configuration.maxMessageSize=maxMessageSize;
    return configuration;
}
}
