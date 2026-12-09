#include "gateway/GatewayProtocol.h"
#include <iostream>
#include <stdexcept>

using Json=nlohmann::json;
void reject(const Json& message) {
    try { (void)gateway::protocol::parseClientMessage(message.dump()); }
    catch(const gateway::protocol::ProtocolError&) { return; }
    throw std::runtime_error("Ignored or truncated configuration was accepted");
}
int main() {
    try {
        const Json base={{"version",1},{"type","start-session"},{"appId","7"},
            {"video",{{"width",1920},{"height",1080},{"fps",60},{"codec","h264"},{"bitrateKbps",30000},{"hdr",false}}},
            {"audio",{{"channels",2}}}};
        for(const auto* field:{"width","height","fps","bitrateKbps"}) {
            auto message=base;message["video"][field]=base["video"][field].get<double>()+0.25;reject(message);
            message=base;message["video"][field]=9223372036854775807LL;reject(message);
        }
        {auto message=base;message["audio"]["channels"]=2.25;reject(message);}
        for(const auto* field:{"framePacing","audioJitterMs","unknownOption"}) {
            auto message=base;message["video"][field]=true;reject(message);
            message=base;message[field]=true;reject(message);
        }
        {auto message=base;message["audio"]["jitterMs"]=100;reject(message);}
        const auto parsed=gateway::protocol::parseClientMessage(base.dump());
        const auto& start=std::get<gateway::protocol::StartSessionRequest>(parsed.payload);
        if(start.settings.width!=1920 || start.settings.bitrateKbps!=30000 || start.settings.audioChannels!=2)
            throw std::runtime_error("Valid configuration changed");
        {
            auto measured=base;measured["video"]["refreshRateX100"]=5994;
            const auto result=gateway::protocol::parseClientMessage(measured.dump());
            if(std::get<gateway::protocol::StartSessionRequest>(result.payload).settings.refreshRateX100!=5994)
                throw std::runtime_error("Measured refresh rate was not preserved");
            auto upper=base;upper["video"]["refreshRateX100"]=24000;
            (void)gateway::protocol::parseClientMessage(upper.dump());
        }
        for(const long long low : {1999LL, 0LL, -1LL, 24001LL, 9223372036854775807LL}) {
            auto message=base;message["video"]["refreshRateX100"]=low;reject(message);
        }
        {auto message=base;message["video"]["refreshRateX100"]=5994.5;reject(message);}
        {auto message=base;message["video"]["refreshRateX100"]="5994";reject(message);}
        {auto message=base;message["refreshRateX100"]=5994;reject(message);}
        {auto message=base;message["video"]["unknownOption"]=true;reject(message);}
        std::cout<<"Configuration: unknown options and numeric truncation rejected; valid values preserved\n";
    } catch(const std::exception& error) {std::cerr<<error.what()<<'\n';return 1;}
}
