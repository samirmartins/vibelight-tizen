#include "moonlight/MoonlightMediaBridge.h"
#include <algorithm>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <stdexcept>
#include <vector>
namespace {
void require(bool ok,const char* text){if(!ok)throw std::runtime_error(text);}
struct Sender:gateway::MediaSender {
    std::vector<std::uint8_t> bytes;int frames=0;
    void sendVideoAccessUnit(gateway::VideoCodec,gateway::VideoAccessUnit data,std::uint32_t timestamp) override {
        require(timestamp>=90000,"Video RTP timestamp changed");frames++;
        bytes.assign(reinterpret_cast<const std::uint8_t*>(data.data()),reinterpret_cast<const std::uint8_t*>(data.data())+data.size());
    }
    void sendOpusPacket(std::span<const std::uint8_t>,std::uint32_t) override {}
};
void check(const char* fixture,bool fullRange,const char* status,bool logging){
    std::ifstream file(std::filesystem::path(__FILE__).parent_path()/"fixtures"/fixture,std::ios::binary);
    require(bool(file),"HDR fixture missing");std::vector<char> bytes{std::istreambuf_iterator<char>(file),{}};
    Sender sender;auto settings=gateway::defaultStreamSettings(1920,1080,gateway::VideoCodec::AV1);settings.hdr=true;settings.fullRange=fullRange;
    std::vector<std::string> logs;bool failed=false;
    gateway::MoonlightMediaBridge bridge(sender,settings,logging?gateway::MoonlightMediaBridge::Logger([&](const std::string& text){logs.push_back(text);}):gateway::MoonlightMediaBridge::Logger{},[&](const std::string&){failed=true;});
    auto* callbacks=bridge.videoCallbacks();require(callbacks->setup(VIDEO_FORMAT_AV1_MAIN10,1920,1080,60,&bridge,0)==0,"HDR AV1 setup failed");callbacks->start();
    LENTRY entry{nullptr,bytes.data(),static_cast<int>(bytes.size()),BUFFER_TYPE_PICDATA};
    DECODE_UNIT unit{};unit.frameType=FRAME_TYPE_IDR;unit.frameNumber=1;unit.rtpTimestamp=90000;unit.bufferList=&entry;unit.fullLength=bytes.size();unit.hdrActive=true;unit.colorspace=COLORSPACE_REC_2020;
    require(callbacks->submitDecodeUnit(&unit)==DR_OK&&!failed,"Color verification rejected a previously compatible stream");
    require(sender.bytes==std::vector<std::uint8_t>(bytes.begin(),bytes.end()),"HDR color verification rewrote the encoded payload");
    if(logging){
        if(!std::any_of(logs.begin(),logs.end(),[&](const auto& text){return text.find(status)!=std::string::npos;})) {
            for(const auto& text:logs)std::cerr<<fixture<<": "<<text<<'\n';
            throw std::runtime_error("Encoded HDR color status was not distinguished from host-reported Rec.2020");
        }
        const auto before=logs.size();
        for(int i=0;i<20;i++){unit.frameNumber++;unit.frameType=FRAME_TYPE_PFRAME;unit.rtpTimestamp+=1500;require(callbacks->submitDecodeUnit(&unit)==DR_OK,"Later frame rejected");}
        require(logs.size()==before,"Stable HDR verification kept logging during gameplay");
    }else require(logs.empty(),"Disabled logger received color diagnostics");
    callbacks->stop();callbacks->cleanup();
}
}
int main(){try{
    for(bool logging:{false,true}){
        check("av1-hdr10-limited.obu",false,"HDR10 color metadata matches",logging);
        check("av1-hdr10-full.obu",true,"HDR10 color metadata matches",logging);
        check("av1-hdr10-limited.obu",true,"HDR10 color metadata conflicts",logging);
        check("av1-hdr10-full.obu",false,"HDR10 color metadata conflicts",logging);
        check("av1-main10-bt709.obu",false,"HDR10 color metadata conflicts",logging);
        check("av1-main10.obu",false,"encoded colors unverified",logging);
    }
    std::cout<<"12 HDR color/range/logging cases passed without changing passthrough\n";
}catch(const std::exception& error){std::cerr<<error.what()<<'\n';return 1;}}
