#pragma once
#include "gateway/LanSignaling.h"
#include <nlohmann/json.hpp>

namespace gateway {
struct WindowsStartupPreferences {
    bool startWithWindows=true,startMinimized=false,setupComplete=false;
    std::uint16_t gatewayPort=8000;
    bool operator==(const WindowsStartupPreferences&)const=default;
};
inline WindowsStartupPreferences decodeStartupPreferences(const nlohmann::json& value){
    if(!value.is_object()||(value.size()!=4&&value.size()!=5)||value.at("version")!=1||
        !value.at("startWithWindows").is_boolean()||!value.at("startMinimized").is_boolean()||
        !value.at("setupComplete").is_boolean()||(value.size()==5&&!value.contains("gatewayPort")))
        throw std::invalid_argument("Invalid saved Windows preferences");
    WindowsStartupPreferences result{value.at("startWithWindows").get<bool>(),
        value.at("startMinimized").get<bool>(),value.at("setupComplete").get<bool>()};
    if(value.contains("gatewayPort")){
        const auto& port=value.at("gatewayPort");
        if(!port.is_number_integer())throw std::invalid_argument("Invalid saved gateway port");
        result.gatewayPort=gateway::gatewayPort(port.dump());
    }
    return result;
}
inline nlohmann::json encodeStartupPreferences(const WindowsStartupPreferences& value){
    (void)gateway::gatewayPort(std::to_string(value.gatewayPort));
    return {{"version",1},{"startWithWindows",value.startWithWindows},{"startMinimized",value.startMinimized},
        {"setupComplete",value.setupComplete},{"gatewayPort",value.gatewayPort}};
}
}
