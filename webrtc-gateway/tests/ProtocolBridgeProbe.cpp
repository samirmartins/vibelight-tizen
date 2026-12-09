// Test-only bridge into the real C++ parser. No host, sockets or production entrypoint.
#include "gateway/GatewayProtocol.h"
#include "moonlight/control/MoonlightSession.h"
#include "moonlight/control/SunshineHttpClient.h"
#include <iostream>
#include <string>

int main() {
    std::string line;
    while (std::getline(std::cin, line)) {
        try {
            const auto message = gateway::protocol::parseClientMessage(line);
            const gateway::StreamSettings* settings = nullptr;
            std::string appId;
            if (const auto* start = std::get_if<gateway::protocol::StartSessionRequest>(&message.payload)) {
                settings = &start->settings; appId = start->appId;
            } else if (const auto* target = std::get_if<gateway::protocol::SwitchSessionRequest>(&message.payload)) {
                settings = &target->settings; appId = target->appId;
            } else if(const auto* resume=std::get_if<gateway::protocol::ResumeSessionRequest>(&message.payload)){
                settings=&resume->settings;appId=resume->appId;
            }
            if (settings) {
                auto result = gateway::protocol::makeSessionStatus("fixture", 1, *settings);
                result["appId"] = appId;
                result["requestType"] = message.type;
                const auto config = gateway::moonlight::MoonlightSession::createStreamConfiguration(*settings);
                result["moonlight"] = {{"width",config.width},{"height",config.height},{"fps",config.fps},
                    {"bitrate",config.bitrate},{"colorRange",config.colorRange},{"colorSpace",config.colorSpace},
                    {"clientRefreshRateX100",config.clientRefreshRateX100},{"videoFormats",config.supportedVideoFormats},
                    {"audioConfiguration",config.audioConfiguration}};
                result["hostQuery"] = nlohmann::json::object();
                for (const auto& [key,value] : gateway::moonlight::SunshineHttpClient::makeLaunchQuery(
                         7,config,*settings)) result["hostQuery"][key] = value;
                std::cout << result.dump() << '\n';
            } else {
                std::cout << nlohmann::json({{"type", message.type}}).dump() << '\n';
            }
        } catch (const gateway::protocol::ProtocolError& error) {
            std::cout << nlohmann::json({{"error", error.code()}}).dump() << '\n';
        }
    }
}
