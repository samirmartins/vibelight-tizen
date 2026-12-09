#include "gateway/ReleaseCheck.h"

#include <iostream>
#include <stdexcept>
#include <string>

namespace {
void require(bool value, const std::string& message) {
    if (!value) throw std::runtime_error(message);
}
nlohmann::json release(const std::string& version, bool exe = true, bool draft = false, bool prerelease = false) {
    const std::string tag = "v" + version, root = "https://github.com/jdoe/vibelight-tizen-webrtc";
    auto assets = nlohmann::json::array();
    const auto asset = [&](const std::string& name) {
        return nlohmann::json{{"name", name}, {"state", "uploaded"}, {"size", 1000},
            {"browser_download_url", root + "/releases/download/" + tag + "/" + name}};
    };
    assets.push_back(asset("VibeLight-WebRTC-Label-" + version + ".wgt"));
    if (exe) assets.push_back(asset("VibeLight-WebRTC-Label-" + version + ".exe"));
    return {{"tag_name", tag}, {"draft", draft}, {"prerelease", prerelease}, {"html_url", root + "/releases/tag/" + tag}, {"assets", assets}};
}
}

int main() {
    using namespace gateway;
    try {
        const ReleaseIdentity identity{"0.1.0", "jdoe/vibelight-tizen-webrtc", "Label"};
        require(releaseEndpoint(identity) == "https://api.github.com/repos/jdoe/vibelight-tizen-webrtc/releases/latest", "Endpoint");
        require(newerRelease(identity, release("0.2.0")) == std::optional<std::string>("0.2.0"), "A newer release with the PC gateway is found");
        require(newerRelease(identity, release("0.10.0")) == std::optional<std::string>("0.10.0"), "Versions compare as numbers");
        require(!newerRelease(identity, release("0.1.0")), "The same version is not newer");
        require(!newerRelease(identity, release("0.0.9")), "An older version is not newer");
        require(!newerRelease(identity, release("0.2.0", false)), "A release without the PC gateway is ignored");
        require(!newerRelease(identity, release("0.2.0", true, true)), "Drafts are ignored");
        require(!newerRelease(identity, release("0.2.0", true, false, true)), "Pre-releases are ignored");
        auto foreign = release("0.2.0");
        foreign["assets"][1]["browser_download_url"] = "https://example.invalid/VibeLight-WebRTC-Label-0.2.0.exe";
        require(!newerRelease(identity, foreign), "Assets must come from the product's own releases");
        auto tag = release("0.2.0");
        tag["tag_name"] = "0.2.0";
        require(!newerRelease(identity, tag), "Tags need the v prefix");
        require(!newerRelease(identity, nlohmann::json::array()), "Unexpected JSON is ignored");
        require(!newerRelease({"0.1", "jdoe/x", "Label"}, release("0.2.0")), "An invalid installed version disables the check");
        require(!newerRelease({"0.1.0", "jdoe/x", "Label"}, release("0.2.0")), "Another repository's release is ignored");
    } catch (const std::exception& error) {
        std::cerr << "ReleaseCheckTest failed: " << error.what() << '\n';
        return 1;
    }
    std::cout << "ReleaseCheckTest passed\n";
    return 0;
}
