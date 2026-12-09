#include "moonlight/MoonlightMediaBridge.h"
#include <array>
#include <atomic>
#include <condition_variable>
#include <future>
#include <iostream>
#include <mutex>
#include <stdexcept>
#include <thread>
#include <vector>
extern "C" {
int audioHarnessInit(AUDIO_RENDERER_CALLBACKS*,int,int,void(*)(void));
int audioHarnessOffer(int,int,unsigned short);
int audioHarnessDecode(void);
void audioHarnessDirect(int);
void audioHarnessDestroy(void);
}
namespace {
void require(bool ok,const char* text){if(!ok)throw std::runtime_error(text);}
std::atomic<int> losses=0;
void loss(){++losses;}
struct Frame {std::vector<std::uint8_t> bytes;std::uint32_t timestamp;};
class Sender:public gateway::MediaSender {
public:
    std::vector<Frame> audio;
    std::function<void()> gate;
    void sendVideoAccessUnit(gateway::VideoCodec,gateway::VideoAccessUnit,std::uint32_t) override {}
    void sendOpusPacket(std::span<const std::uint8_t> packet,std::uint32_t timestamp) override {
        if(gate)gate();audio.push_back({{packet.begin(),packet.end()},timestamp});
    }
};
struct Session {
    Sender sender;
    gateway::MoonlightMediaBridge bridge;
    AUDIO_RENDERER_CALLBACKS* callbacks;
    Session(int samples,int channels,bool diagnostics,bool encrypted,bool direct=false,bool high=true)
      :bridge(sender,[&]{auto s=gateway::defaultStreamSettings();s.audioChannels=channels;s.bitrateKbps=high?20000:10000;return s;}(),
         diagnostics?gateway::MoonlightMediaBridge::Logger([](const std::string&){}):gateway::MoonlightMediaBridge::Logger{}),
       callbacks(bridge.audioCallbacks()) {
        OPUS_MULTISTREAM_CONFIGURATION config{};config.sampleRate=48000;config.channelCount=channels;
        config.streams=channels==2?1:high?channels:channels==6?4:5;config.coupledStreams=channels==2?1:high?0:channels==6?2:3;config.samplesPerFrame=samples;
        for(int i=0;i<channels;i++)config.mapping[i]=i;
        require(callbacks->init(0,&config,&bridge,0)==0,"Audio bridge init failed");callbacks->start();
        require(audioHarnessInit(callbacks,encrypted,direct,loss)==0,"Production audio init failed");
    }
    ~Session(){audioHarnessDestroy();callbacks->stop();callbacks->cleanup();}
};
void offer(int ordinal,bool placeholder=false,int value=1){require(audioHarnessOffer(value,placeholder,static_cast<unsigned short>(65520+ordinal)),"Queue offer failed");}
void check(int samples,int channels,bool diagnostics,bool encrypted,bool high){
    losses=0;
    {
        Session s(samples,channels,diagnostics,encrypted,false,high);
        for(int i=0;i<=30;i++)offer(i,i%7==0&&i!=30);
        require(losses==0,"Loss callbacks ran on the producer before decode");
        require(audioHarnessDecode()==1,"Flushed queue did not retain its newest packet");
        require(s.sender.audio.size()==1&&s.sender.audio[0].timestamp==30U*samples,
            "Local overflow compressed the leading audio RTP timeline");
        require(losses==30,"Overflow did not account for every real and placeholder interval exactly once");
        offer(31,true);require(audioHarnessDecode(),"Missing placeholder");
        offer(32);require(audioHarnessDecode(),"Missing recovered packet");
        require(s.sender.audio.back().timestamp==32U*samples,"Explicit loss was double counted after overflow");
        if(encrypted){
            offer(33,false,0xee);require(audioHarnessDecode(),"Missing corrupt encrypted packet");
            offer(34);require(audioHarnessDecode(),"Missing packet after decrypt failure");
            require(s.sender.audio.back().timestamp==34U*samples,"Decryption failure compressed audio RTP time");
        }else{
            offer(33);require(audioHarnessDecode(),"Missing packet");offer(34);require(audioHarnessDecode(),"Missing packet");
        }
        for(int i=35;i<=95;i++)offer(i,i%7==0&&i!=95);
        require(audioHarnessDecode(),"Missing packet after repeated overflow");
        require(s.sender.audio.back().timestamp==95U*samples,"Repeated overflow changed interval ordering");
        require(!audioHarnessDecode(),"Flushed audio remained queued");
        for(const auto& frame:s.sender.audio)require(frame.bytes==std::vector<std::uint8_t>({1,0x23,0x45}),"Encoded Opus payload changed");
    }
    {
        Session fresh(samples,channels,diagnostics,encrypted,false,high);
        const auto before=losses.load();
        for(int i=0;i<40;i++){offer(i);require(audioHarnessDecode(),"Healthy packet missing");}
        require(losses==before,"Healthy FIFO delivery introduced loss callbacks");
        require(fresh.sender.audio.size()==40,"Healthy FIFO delivery changed packet count");
        for(unsigned i=0;i<40;i++)require(fresh.sender.audio[i].timestamp==i*samples,"Healthy audio cadence or session reset changed");
        fresh.callbacks->stop();offer(40);audioHarnessDecode();
        require(fresh.sender.audio.size()==40,"Stopped audio was forwarded");
    }
}
void blockedDecoder(){
    using namespace std::chrono_literals;
    Session s(240,2,false,false);
    std::promise<void> entered,released;auto release=released.get_future().share();
    std::atomic<bool> first=true;
    s.sender.gate=[&]{if(first.exchange(false)){entered.set_value();release.wait();}};
    offer(0);auto decoder=std::async(std::launch::async,[]{return audioHarnessDecode();});
    auto ready=entered.get_future().wait_for(5s);
    if(ready!=std::future_status::ready){released.set_value();decoder.wait();throw std::runtime_error("Decoder did not enter sender");}
    const auto before=losses.load();
    for(int i=1;i<=31;i++)offer(i);
    const bool producerSilent=losses==before;
    released.set_value();require(decoder.get(),"Blocked decoder did not finish");
    require(producerSilent,"Producer emitted out-of-order audio loss callbacks");
    require(audioHarnessDecode(),"Audio did not drain after blocked decoder");
    require(s.sender.audio.size()==2&&s.sender.audio[0].timestamp==0&&s.sender.audio[1].timestamp==31U*240,
        "Concurrent overflow did not preserve the blocked packet before the gap");
}
}
int main(){try{
    for(int samples:{240,480,960})for(int channels:{2,6,8})for(bool diagnostics:{false,true})for(bool encrypted:{false,true})for(bool high:{false,true})check(samples,channels,diagnostics,encrypted,high);
    blockedDecoder();
    {Session s(240,2,false,true,true);audioHarnessDirect(1);audioHarnessDirect(0xee);audioHarnessDirect(1);
     require(s.sender.audio.size()==2&&s.sender.audio[1].timestamp==480,"Direct submit decryption loss was not preserved");}
    std::cout<<"72 queued audio configurations, concurrent overflow, direct submit and reset passed\n";
}catch(const std::exception& error){std::cerr<<error.what()<<'\n';return 1;}}
