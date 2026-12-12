#pragma once

#include "gateway/HostView.h"
#include "gateway/HostViewModel.h"
#include "gateway/HostWindowLayout.h"

#include <cstdint>
#include <functional>
#include <map>
#include <optional>
#include <string>
#include <vector>

namespace gateway::hostwindow {

// Everything the gateway window decides, with no operating-system calls: what each control shows, which are enabled,
// what a press does, what runs by itself and when. The Windows and Linux windows only draw the controls this describes
// and answer the few questions that only their system can answer (Platform).

// What one control shows. A control with `chip` is a status chip, one with `toggle` an on/off switch.
struct ControlState {
    std::string text;
    bool enabled = true;
    std::optional<hostview::Chip> chip; // the chip's kind, once it has one
    std::optional<bool> toggle;
    bool selected = false; // the current page's button in the sidebar
    bool primary = false;  // the main button of the window or of a form
    std::vector<std::string> items; // a drop-down list's entries
    int selectedItem = -1;
    bool operator==(const ControlState&) const = default;
};

enum class Severity { Question, Warning, Information, Exit }; // Exit: the question asked before the program ends

// The computer the window runs on and its time.
struct PcInfo {
    std::string name = "Name unavailable", addresses, primary;
    bool hasLanAddress = false, multipleAddresses = false;
};

// What only the operating system can do.
class Platform {
public:
    virtual ~Platform() = default;
    virtual bool confirm(const std::string& message, const std::string& title, Severity severity) = 0; // true = yes
    virtual void inform(const std::string& message) = 0;
    virtual bool copyText(const std::string& text) = 0;
    virtual bool openFolder(const std::string& path) = 0;
    virtual void quit() = 0; // the window may close and the program end
    virtual bool windowVisible() { return true; }
    virtual void restoreWindow() {} // bring the window forward before a question or a page change
    // After every finished action (for what a system does on its own, like showing the window after a start).
    virtual void actionFinished(HostAction, const HostView&) {}
};

// Runs a gateway action. `done` must be called once, on the thread of the window: at once for a synchronous gateway,
// later for one that works in the background.
using Runner = std::function<void(HostAction, const std::string& argument, std::function<void(HostView)> done)>;

struct Clock {
    std::function<std::int64_t()> monotonicMs, wallSeconds, utcOffsetSeconds;
};

enum class System { Windows, Linux };

struct Options {
    System system = System::Windows;
    Runner run;
    Platform* platform = nullptr;
    Clock clock;
    std::function<PcInfo()> pc;
    std::function<std::string()> systemLanguage; // the desktop's language tag, for the automatic choice
    std::function<void()> changed; // called after anything the window shows or lays out has changed
};

class Controller {
public:
    Controller(Options options, HostView initial);

    // ---- what the window shows
    const std::map<int, ControlState>& controls() const { return controls_; }
    const hostview::Screen& screen() const { return screen_; }
    const HostView& view() const { return view_; }
    const std::string& themeId() const { return theme_; }
    int page() const { return page_; }
    // Changes when what is shown needs the controls placed again (not on every refresh).
    std::uint64_t layoutVersion() const { return layoutVersion_; }
    hostlayout::Result layout(int width, int height);
    bool renaming() const { return !renaming_.empty(); }

    // ---- what the user does
    // A button or switch was pressed; `field` is the text of the entry it belongs to (the new port, the new TV name).
    void command(int id, const std::string& field = {});
    void choose(int id, int index);                        // a drop-down list changed
    void submit(int id, const std::string& fieldText);     // Enter, or leaving the field: the host or a TV name
    void select(int page);
    void tick();                                           // once a second
    void requestExit();
    void endSession();                                     // the operating system is ending the session: no question
    void perform(HostAction action, std::string argument = {}); // an action the window itself starts, such as the saved start-up
    bool busy() const { return busy_; }
    // The window can ask to be shown or restored by the system (tray, second launch); nothing to do here.

    // ---- for tests and screenshots
    void setView(const HostView& view);
    void setSections(bool showCertificate, bool showAdvanced);

private:
    void render();
    void run(HostAction action, std::string argument = {}, bool silent = false);
    void finish(HostAction action, HostView result);
    void automatic();
    void say(const std::string& text);
    bool ask(const char* message, const char* title, Severity severity);
    std::string preferencesArgument(const std::string& language, bool checkUpdates, const std::string& theme = {}, std::uint16_t port = 0) const;
    std::string t(std::string_view english) const;
    hosttext::Language language() const;
    void set(int id, std::string text);
    ControlState& at(int id) { return controls_[id]; }
    void markChanged();

    Options options_;
    HostView view_;
    hostview::Screen screen_;
    PcInfo pc_;
    std::map<int, ControlState> controls_;
    std::string theme_ = "prism", renaming_, notice_, shape_;
    int page_ = hostlayout::Overview, tvPage_ = 0;
    bool busy_ = false, quiet_ = false, closing_ = false, showCertificate_ = false, showAdvanced_ = false;
    bool checkedSunshine_ = false, finishedSetup_ = false;
    HostAction active_ = HostAction::List;
    std::optional<std::pair<HostAction, std::string>> queued_;
    std::int64_t pairingDeadline_ = 0, lastPoll_ = 0, lastPairingPoll_ = 0, lastWakeCheck_ = 0;
    std::uint64_t layoutVersion_ = 1;
    bool notifying_ = false;
};

} // namespace gateway::hostwindow
