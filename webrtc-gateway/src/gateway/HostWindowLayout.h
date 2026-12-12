#pragma once

#include "gateway/HostViewModel.h"

#include <string>
#include <vector>

namespace gateway::hostlayout {

// Where the gateway window puts its controls, in 96-dpi pixels, with no operating-system calls. WindowsGatewayUi.cpp
// (Ui::layout) places the Windows window with these same numbers; the Linux window asks for them here so that both
// show the same window. Control numbers are the Windows ones.
enum Id {
    // What the tray menu and the system ask for (the first three are also the tray's Start, Stop and Pair a TV).
    Start = 101, Stop, OpenTv, Exit = 121, Restore, Overview = 201, TvAccess, Settings,
    Brand = 300, Version, RunningChip, Title, Subtitle, StartStop, Notice, SetupLabel,
    StepTitle = 310, StepDetail = 313, StepChip = 316, StepButton = 319, PinText = 322,
    StreamLabel = 330, StreamGame, StreamTv, KpiLabel = 333, KpiValue = 336,
    AddressLabel = 340, Address, CopyAddress, PortText, OtherAddresses,
    PairingLabel = 350, PairingText, Countdown, PairingButton, TvHeader, EmptyTvs, TvsPrevious, TvsNext,
    RenameEdit = 360, RenameSave, RenameCancel, CertificateLabel, CertificateToggle, CertificateText,
    RowTitle = 400, RowDetail = 420, RowChip = 440, RowRename = 460, RowRevoke = 480,
    SettingsNote = 500, WindowsLabel, StartupToggle, StartupText, StartupHint, MinimizedToggle, MinimizedText, TrayHint,
    LanguageText, LanguageList, ThemeText, ThemeList, SunshineLabel, HostText, HostEdit, HostHint, HostChip,
    UpdatesLabel, UpdateToggle, UpdateText, UpdateStatus, LogsText, LogsHint, OpenLogs, CopyLogs,
    AdvancedToggle, AdvancedHint, PortLabel, PortEdit, PortSave, Recover
};

inline constexpr int RowsPerPage = 6;
inline constexpr int SidebarWidth = 180;
inline constexpr int MinimumWidth = 900, MinimumHeight = 740;

struct Rect { int x = 0, y = 0, w = 0, h = 0; };
struct Placed { int id = 0; Rect rect; bool visible = true; };
struct Mark { Rect bounds; bool done = false; int number = 0; };

struct Input {
    int page = Overview;
    int width = 0, height = 0; // the client area, in 96-dpi pixels
    const hostview::Screen* screen = nullptr;
    bool showCertificate = false, showAdvanced = false, multipleAddresses = false;
    int tvPage = 0;
    std::string renaming; // the id of the TV being renamed, if any
};

struct Result {
    std::vector<Placed> controls; // every control not listed here is hidden
    std::vector<Rect> cards;
    std::vector<Mark> marks;
    int tvPage = 0; // the requested page, kept inside the list
};

Result compute(const Input& input);

} // namespace gateway::hostlayout
