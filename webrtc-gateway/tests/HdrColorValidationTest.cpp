#include "media/HevcSpsParser.h"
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
    // Cover HevcSpsParser edge cases (3-byte start code, RBSP 0x03, sub-layers, chroma 4:4:4, conformance window, truncation).
    {
        struct BitWriter {
            std::vector<std::uint8_t> out;
            std::uint8_t cur = 0; int bits = 0;
            void putBits(std::uint32_t v, int n) {
                for (int i = n - 1; i >= 0; --i) {
                    cur = static_cast<std::uint8_t>((cur << 1) | ((v >> i) & 1U));
                    if (++bits == 8) { out.push_back(cur); cur = 0; bits = 0; }
                }
            }
            void putUe(std::uint32_t v) {
                std::uint32_t x = v + 1; int len = 0;
                for (std::uint32_t t = x; t > 1; t >>= 1) ++len;
                putBits(0, len); putBits(x, len + 1);
            }
            std::vector<std::uint8_t> finish() {
                if (bits) out.push_back(static_cast<std::uint8_t>(cur << (8 - bits)));
                return out;
            }
        };
        auto buildSps = [](int maxSubLayers, bool subProf, bool subLvl, int chroma, bool confWin, int bdLuma, int bdChroma, bool use3Byte) {
            BitWriter w;
            w.putBits(0, 4); // vps_id
            w.putBits(maxSubLayers, 3);
            w.putBits(1, 1); // temporal_id_nesting
            w.putBits(0, 3); // profile_space + tier
            w.putBits(2, 5); // Main10
            w.putBits(0, 32); // profile_compat
            w.putBits(0, 32); w.putBits(0, 16); // constraint flags (48 bits)
            w.putBits(120, 8); // level_idc
            for (int i = 0; i < maxSubLayers; ++i) { w.putBits(subProf ? 1 : 0, 1); w.putBits(subLvl ? 1 : 0, 1); }
            if (maxSubLayers > 0) w.putBits(0, (8 - maxSubLayers) * 2);
            for (int i = 0; i < maxSubLayers; ++i) {
                if (subProf) { w.putBits(0, 32); w.putBits(0, 32); w.putBits(0, 24); }
                if (subLvl) w.putBits(0, 8);
            }
            w.putUe(0); // sps_id
            w.putUe(chroma);
            if (chroma == 3) w.putBits(0, 1);
            w.putUe(1920); w.putUe(1080);
            w.putBits(confWin ? 1 : 0, 1);
            if (confWin) { w.putUe(0); w.putUe(0); w.putUe(0); w.putUe(0); }
            w.putUe(bdLuma); w.putUe(bdChroma);
            auto rbspBytes = w.finish();
            std::vector<std::uint8_t> nal;
            if (use3Byte) nal = {0, 0, 1, 66, 1}; else nal = {0, 0, 0, 1, 66, 1};
            int zeros = 0;
            for (auto b : rbspBytes) {
                if (zeros >= 2 && b <= 3) { nal.push_back(0x03); zeros = 0; }
                nal.push_back(b); zeros = (b == 0) ? zeros + 1 : 0;
            }
            return nal;
        };
        const auto sps1 = buildSps(1, true, true, 3, true, 2, 2, true);
        const auto parsed1 = gateway::parseHevcSps(sps1);
        require(parsed1.has_value() && parsed1->chromaFormatIdc == 3 && !parsed1->isMain10_420(), "4:4:4 sublayer SPS parsed");
        // Truncate at every byte length to cover all early-return failure branches.
        for (std::size_t len = 0; len < sps1.size(); ++len) {
            (void)gateway::parseHevcSps(std::span<const std::uint8_t>(sps1.data(), len));
        }
        const auto badBd = buildSps(0, false, false, 1, false, 12, 2, false);
        require(!gateway::parseHevcSps(badBd).has_value(), "Invalid bit depth >8 rejected");
        const std::vector<std::uint8_t> noStart{1, 2, 3, 4};
        require(!gateway::parseHevcSps(noStart).has_value(), "No start code returns nullopt");
        // Exp-Golomb >31 leading zeros
        auto zeroBurst = buildSps(0, false, false, 1, false, 2, 2, true);
        zeroBurst.resize(20);
        for (int i = 0; i < 6; ++i) zeroBurst.push_back(0);
        (void)gateway::parseHevcSps(zeroBurst);
    }
    std::cout<<"12 HDR color/range/logging cases passed without changing passthrough\n";
}catch(const std::exception& error){std::cerr<<error.what()<<'\n';return 1;}}
