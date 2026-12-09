#pragma once
#include <string>
#include <string_view>
#include <stdexcept>

namespace gateway::moonlight {
inline std::string hostSessionVerb(std::string_view applicationId,int runningAppId,bool resumeOnly){
    if(runningAppId!=0){
        if(std::to_string(runningAppId)!=applicationId)
            throw std::runtime_error("Sunshine is already streaming a different application");
        return "resume";
    }
    if(resumeOnly)throw std::runtime_error("The previous game is no longer running; automatic launch was refused");
    return "launch";
}
}
