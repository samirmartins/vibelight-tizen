#include "gateway/HostViewModel.h"

#include <algorithm>
#include <cstdio>

namespace gateway::hostview {
namespace {
using hosttext::Language;

std::string two(std::int64_t value)
{
    char buffer[8];
    std::snprintf(buffer, sizeof buffer, "%02lld", static_cast<long long>(value));
    return buffer;
}
std::int64_t localDay(std::int64_t seconds, std::int64_t offset)
{
    const auto local = seconds + offset;
    return local >= 0 ? local / 86400 : (local - 86399) / 86400;
}
// Day and month of a Unix time in the PC's local time (civil-from-days).
std::string dayMonth(std::int64_t seconds, std::int64_t offset)
{
    std::int64_t z = localDay(seconds, offset) + 719468;
    const std::int64_t era = (z >= 0 ? z : z - 146096) / 146097;
    const std::int64_t doe = z - era * 146097;
    const std::int64_t yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    const std::int64_t doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    const std::int64_t mp = (5 * doy + 2) / 153;
    const std::int64_t day = doy - (153 * mp + 2) / 5 + 1;
    const std::int64_t month = mp < 10 ? mp + 3 : mp - 9;
    return two(day) + "/" + two(month);
}
std::string timeOfDay(std::int64_t seconds, std::int64_t offset)
{
    const auto local = seconds + offset - localDay(seconds, offset) * 86400;
    return two(local / 3600) + ":" + two(local / 60 % 60);
}
std::string lastSeen(Language language, std::int64_t seen, std::int64_t now, std::int64_t offset)
{
    using hosttext::format;
    using hosttext::text;
    if (seen <= 0) return text(language, "never");
    if (now - seen < 120) return text(language, "now");
    const auto days = localDay(now, offset) - localDay(seen, offset);
    if (days <= 0) return format(text(language, "today {0}"), {timeOfDay(seen, offset)});
    if (days == 1) return text(language, "yesterday");
    return format(text(language, "{0} days ago"), {std::to_string(days)});
}
std::string codecName(const std::string& codec)
{
    if (codec == "h264") return "H.264";
    if (codec == "hevc") return "HEVC";
    if (codec == "av1") return "AV1";
    return codec;
}
std::string megabits(int kbps)
{
    char buffer[32];
    if (kbps % 1000 == 0) std::snprintf(buffer, sizeof buffer, "%d Mbps", kbps / 1000);
    else std::snprintf(buffer, sizeof buffer, "%.1f Mbps", kbps / 1000.0);
    return buffer;
}
std::string duration(std::int64_t seconds)
{
    seconds = std::max<std::int64_t>(0, seconds);
    return two(seconds / 3600) + ":" + two(seconds / 60 % 60) + ":" + two(seconds % 60);
}
std::string tvName(Language language, const std::string& id, const std::vector<TvInfo>& tvs)
{
    for (const auto& tv : tvs)
        if (tv.id == id && !tv.name.empty()) return tv.name;
    return hosttext::format(hosttext::text(language, "Unnamed TV {0}"), {id.substr(0, 8)});
}
bool newer(const std::string& candidate, const std::string& installed)
{
    int a[3]{}, b[3]{};
    if (std::sscanf(candidate.c_str(), "%d.%d.%d", &a[0], &a[1], &a[2]) != 3
        || std::sscanf(installed.c_str(), "%d.%d.%d", &b[0], &b[1], &b[2]) != 3) return false;
    return std::lexicographical_compare(b, b + 3, a, a + 3);
}
}

bool updateDue(const UiPreferences& preferences, std::int64_t nowSeconds)
{
    return preferences.checkUpdates && nowSeconds - preferences.lastUpdateCheck >= 86400;
}

Screen describe(const HostView& view, Language language, std::int64_t now, std::int64_t offset)
{
    using hosttext::format;
    const auto t = [&](std::string_view english) { return hosttext::text(language, english); };
    Screen screen;
    screen.version = format(t("WebRTC gateway {0}"), {view.version});
    screen.running = t(view.running ? "Gateway running" : "Gateway stopped");
    screen.runningKind = view.running ? Chip::Ok : Chip::Idle;
    screen.startStop = t(view.running ? "Stop gateway" : "Start gateway");
    screen.port = view.gatewayPort == 8000 ? "" : format(t("Port {0}"), {std::to_string(view.gatewayPort)});

    // Step 1: Sunshine.
    const auto& state = view.sunshineState;
    const bool paired = state == "Paired (last check)";
    Step sunshine{t("Sunshine"), view.host.empty() ? "localhost" : view.host};
    if (paired) { sunshine.chip = t("Paired"); sunshine.kind = Chip::Ok; sunshine.done = true; }
    else if (state == "Pairing needed") { sunshine.chip = t("Pairing needed"); sunshine.kind = Chip::Warning; sunshine.action = StepAction::PairSunshine; }
    else if (state == "Check connection") { sunshine.chip = t("Unreachable"); sunshine.kind = Chip::Error; sunshine.action = StepAction::CheckSunshine; }
    else if (state == "Pairing in progress") { sunshine.chip = t("Pairing..."); sunshine.kind = Chip::Warning; }
    else { sunshine.chip = t("Not checked"); sunshine.kind = Chip::Idle; sunshine.action = StepAction::CheckSunshine; }
    if (sunshine.action == StepAction::PairSunshine) sunshine.actionLabel = t("Pair with Sunshine");
    if (sunshine.action == StepAction::CheckSunshine) sunshine.actionLabel = t("Check again");
    // Not checked yet: the window checks by itself (checkSunshine below), so the step offers nothing.
    if (state != "Check connection" && sunshine.action == StepAction::CheckSunshine) { sunshine.action = StepAction::None; sunshine.actionLabel.clear(); }
    if (!view.running) { sunshine.action = StepAction::None; sunshine.actionLabel.clear(); }

    // Step 2: TVs.
    const auto count = view.devices.size();
    Step tvs{t("TVs"), count == 0 ? t("No TV authorized yet") : count == 1 ? t("1 TV authorized")
        : format(t("{0} TVs authorized"), {std::to_string(count)})};
    tvs.done = count > 0;
    tvs.kind = count > 0 ? Chip::Ok : Chip::Warning;
    tvs.chip = t(count > 0 ? "Ready" : "Not ready");
    if (view.running) { tvs.action = StepAction::PairTv; tvs.actionLabel = t(count > 0 ? "Add another TV" : "Pair a TV"); }

    // Step 3: Wake-on-LAN.
    Step wake{t("Wake-on-LAN")};
    if (!paired) { wake.detail = t("Pair Sunshine first."); wake.chip = t("Not ready"); wake.kind = Chip::Idle; }
    else if (!view.hostMacReported.has_value()) { wake.detail = t("Checking the PC's network adapter..."); wake.chip = t("Not checked"); wake.kind = Chip::Idle; }
    else if (*view.hostMacReported) { wake.detail = t("The TV knows this PC's network adapter."); wake.chip = t("Ready"); wake.kind = Chip::Ok; wake.done = true; }
    else { wake.detail = t("The PC has not reported its network adapter. Use a cable or enter the MAC on the TV."); wake.chip = t("Not ready"); wake.kind = Chip::Warning; }
    screen.steps = {sunshine, tvs, wake};

    if (!view.pin.empty()) screen.pin = format(t("Enter this PIN in Sunshine: {0}"), {view.pin});
    screen.checkSunshine = view.running && state == "Not checked";
    screen.recheckWake = view.running && paired && !view.hostMacReported.value_or(false);
    screen.pollPairing = view.running && state == "Pairing in progress";
    screen.autoFinishSetup = view.running && paired && count > 0 && !view.setupComplete && view.startupEditable;

    if (view.running && view.stream) {
        const auto& stream = *view.stream;
        std::string video = std::to_string(stream.width) + "x" + std::to_string(stream.height) + " · "
            + std::to_string(stream.fps) + " FPS · " + codecName(stream.codec);
        if (stream.hdr) video += " · HDR";
        screen.stream = StreamCard{stream.game, tvName(language, stream.tvId, view.tvs), video, megabits(stream.bitrateKbps),
            duration(now - stream.startedAt)};
    }

    if (!view.running) { screen.title = t("Start your gateway"); screen.subtitle = t("Start the gateway, then pair Sunshine and your TV."); }
    else if (screen.stream) { screen.title = t("Streaming now"); screen.subtitle = t("Your TV can stream from this PC."); }
    else if (paired && count > 0) { screen.title = t("Ready to play"); screen.subtitle = t("Your TV can stream from this PC."); }
    else { screen.title = t("Set up VibeLight"); screen.subtitle = t("Finish the steps below."); }

    // TVs page.
    screen.pairingOpen = view.running && view.pairingRemainingMs > 0;
    if (screen.pairingOpen) {
        const auto seconds = static_cast<std::int64_t>((view.pairingRemainingMs + 999) / 1000);
        screen.countdown = two(seconds / 60) + ":" + two(seconds % 60);
    }
    screen.tvHeader = format(t("AUTHORIZED TVS ({0} OF 16)"), {std::to_string(count)});
    for (const auto& id : view.devices) {
        const auto label = std::find_if(view.tvs.begin(), view.tvs.end(), [&](const TvInfo& tv) { return tv.id == id; });
        const TvInfo info = label != view.tvs.end() ? *label : TvInfo{id};
        TvRow row{id, tvName(language, id, view.tvs)};
        row.detail = (info.pairedAt > 0 ? format(t("Paired {0}"), {dayMonth(info.pairedAt, offset)}) : t("paired before names"))
            + " · " + format(t("last seen {0}"), {lastSeen(language, info.lastSeen, now, offset)});
        row.streaming = view.running && view.stream && view.stream->tvId == id;
        screen.tvRows.push_back(row);
    }

    // Settings.
    const auto& preferences = view.preferences;
    if (!preferences.checkUpdates) screen.updateStatus = t("Off. Nothing is requested from the internet.");
    else if (!preferences.latestVersion.empty() && newer(preferences.latestVersion, view.version))
        screen.updateStatus = format(t("Version {0} is available on the VibeLight WebRTC releases page."), {preferences.latestVersion});
    else if (preferences.lastUpdateCheck > 0) screen.updateStatus = format(t("{0} is the latest version."), {view.version});
    else screen.updateStatus = t("Checks GitHub once a day. Only public release data is read.");
    return screen;
}

std::string sunshineStateAfter(HostAction action, const std::string& code, bool ok, const std::string& current)
{
    if (code == "paired" || code == "already-paired" || code == "reachable") return "Paired (last check)";
    if (code == "not-paired") return "Pairing needed";
    if (code == "unreachable" || code == "tls-pinning-failed" || code == "protocol-failed") return "Check connection";
    if (code == "pairing-started" || code == "pairing-in-progress") return "Pairing in progress";
    if (action == HostAction::PairSunshine || action == HostAction::PairStatus) return "Pairing needed";
    if (action == HostAction::SaveHost && ok) return "Not checked";
    return current;
}

} // namespace gateway::hostview
