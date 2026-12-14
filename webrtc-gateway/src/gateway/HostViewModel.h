#pragma once

#include "gateway/HostText.h"
#include "gateway/HostView.h"

#include <cstdint>
#include <optional>
#include <string>
#include <vector>

namespace gateway::hostview {

// What the gateway window shows for a gateway state, already in the window's language. The Win32 window only
// draws this; every decision (titles, chips, which action a step offers, what runs by itself) is made here.
enum class Chip { Idle, Ok, Warning, Error };
enum class StepAction { None, PairSunshine, CheckSunshine, PairTv };

struct Step {
    std::string title, detail, chip, actionLabel;
    Chip kind = Chip::Idle;
    StepAction action = StepAction::None;
    bool done = false;
};
struct StreamCard { std::string game, tv, video, bitrate, duration; };
struct TvRow { std::string id, title, detail; bool streaming = false; };

struct Screen {
    // Sidebar
    std::string version, running;
    Chip runningKind = Chip::Idle;
    // Overview
    std::string title, subtitle, startStop, pin, port;
    std::vector<Step> steps;
    std::optional<StreamCard> stream;
    // TVs
    bool pairingOpen = false;
    std::string countdown, tvHeader;
    std::vector<TvRow> tvRows;
    // Settings
    std::string updateStatus;
    // What the window runs by itself
    bool checkSunshine = false, pollPairing = false, autoFinishSetup = false;
    // Sunshine is paired but the PC's network adapter is not known yet: ask again every few seconds, quietly.
    bool recheckWake = false;
};

// nowSeconds: Unix time; utcOffsetSeconds: the PC's local offset, for dates and times of day.
Screen describe(const HostView& view, hosttext::Language language, std::int64_t nowSeconds, std::int64_t utcOffsetSeconds);
// The opt-in release check runs at most once a day.
bool updateDue(const UiPreferences& preferences, std::int64_t nowSeconds);

// The Sunshine step after an action answered with `code`. A pairing that ends without success goes back to
// "Pairing needed", so the Pair button returns.
std::string sunshineStateAfter(HostAction action, const std::string& code, bool ok, const std::string& current);

} // namespace gateway::hostview
