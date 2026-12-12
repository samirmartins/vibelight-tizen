#include "gateway/HostWindowLayout.h"

#include <algorithm>

namespace gateway::hostlayout {

Result compute(const Input& input)
{
    Result result;
    const auto& screen = *input.screen;
    const int w = input.width, h = input.height;
    const int x = 210, cw = std::max(620, w - x - 28), right = x + cw;
    const auto place = [&](int id, int px, int py, int pw, int ph, bool visible = true) {
        result.controls.push_back({id, {px, py, std::max(1, pw), std::max(1, ph)}, visible});
    };
    const auto card = [&](int px, int py, int pw, int ph) { result.cards.push_back({px, py, pw, ph}); };

    place(Brand, 22, 28, 150, 36); place(Version, 23, 68, 150, 20);
    place(Overview, 14, 120, 154, 40); place(TvAccess, 14, 170, 154, 40); place(Settings, 14, 220, 154, 40);
    place(RunningChip, 14, h - 104, 154, 26); place(Exit, 22, h - 66, 136, 34);
    place(Title, x, 24, cw - 200, 38); place(Subtitle, x, 66, cw - 200, 22);
    place(Notice, x, h - 34, cw, 22);

    if (input.page == Overview) {
        place(StartStop, right - 170, 28, 170, 36);
        int y = 104;
        const int stepHeight = 62, steps = static_cast<int>(screen.steps.size());
        const int setupHeight = 40 + steps * stepHeight + (screen.pin.empty() ? 0 : 34);
        card(x, y, cw, setupHeight); place(SetupLabel, x + 20, y + 12, cw - 40, 18);
        for (int i = 0; i < steps; ++i) {
            const int top = y + 38 + i * stepHeight;
            const auto& step = screen.steps[static_cast<std::size_t>(i)];
            result.marks.push_back({{x + 20, top + 10, 28, 28}, step.done, i + 1});
            place(StepTitle + i, x + 62, top + 6, cw - 360, 22); place(StepDetail + i, x + 62, top + 30, cw - 300, 20);
            const bool action = step.action != hostview::StepAction::None;
            place(StepChip + i, right - (action ? 330 : 160), top + 12, 140, 24);
            place(StepButton + i, right - 180, top + 8, 160, 32, action);
        }
        if (!screen.pin.empty()) place(PinText, x + 62, y + 38 + steps * stepHeight, cw - 80, 28);
        y += setupHeight + 16;
        if (screen.stream) {
            card(x, y, cw, 128); place(StreamLabel, x + 20, y + 12, 200, 18); place(StreamTv, right - 260, y + 10, 240, 24);
            place(StreamGame, x + 20, y + 34, cw - 40, 32);
            const int kpiWidth = (cw - 40) / 3;
            for (int i = 0; i < 3; ++i) {
                place(KpiLabel + i, x + 20 + i * kpiWidth, y + 74, kpiWidth - 10, 18);
                place(KpiValue + i, x + 20 + i * kpiWidth, y + 94, kpiWidth - 10, 26);
            }
            y += 128 + 16;
        }
        card(x, y, cw, 84); place(AddressLabel, x + 20, y + 12, cw - 200, 18); place(Address, x + 20, y + 34, cw - 330, 32);
        place(PortText, right - 300, y + 40, 110, 22, !screen.port.empty());
        place(CopyAddress, right - 180, y + 12, 160, 30); place(OtherAddresses, right - 180, y + 46, 160, 26, input.multipleAddresses);
    } else if (input.page == TvAccess) {
        card(x, 104, cw, 96); place(PairingLabel, x + 20, 116, cw - 240, 18); place(PairingText, x + 20, 138, cw - 250, 52);
        place(Countdown, right - 200, 112, 180, 40, screen.pairingOpen); place(PairingButton, right - 180, 156, 160, 32);
        int y = 216;
        const int rows = static_cast<int>(screen.tvRows.size());
        const int pages = std::max(1, (rows + RowsPerPage - 1) / RowsPerPage);
        result.tvPage = std::min(input.tvPage, pages - 1);
        const int first = result.tvPage * RowsPerPage, shown = std::min(RowsPerPage, rows - first);
        const int listHeight = 44 + std::max(1, shown) * 58 + (pages > 1 ? 40 : 0);
        card(x, y, cw, listHeight); place(TvHeader, x + 20, y + 12, cw - 40, 18);
        if (!rows) place(EmptyTvs, x + 20, y + 44, cw - 40, 24);
        for (int i = 0; i < shown; ++i) {
            const int index = first + i, top = y + 40 + i * 58;
            const auto& row = screen.tvRows[static_cast<std::size_t>(index)];
            if (input.renaming == row.id) {
                place(RenameEdit, x + 20, top + 4, cw - 420, 28); place(RenameSave, right - 360, top + 4, 160, 30);
                place(RenameCancel, right - 190, top + 4, 170, 30);
            } else {
                place(RowTitle + index, x + 20, top + 4, cw - 480, 22);
                place(RowRename + index, right - 360, top + 8, 160, 30); place(RowRevoke + index, right - 190, top + 8, 170, 30);
            }
            place(RowDetail + index, x + 20, top + 28, cw - 400, 20);
            place(RowChip + index, right - 490, top + 10, 120, 24, row.streaming);
        }
        if (pages > 1) {
            place(TvsPrevious, x + 20, y + listHeight - 38, 120, 28); place(TvsNext, x + 150, y + listHeight - 38, 120, 28);
        }
        y += listHeight + 16;
        card(x, y, cw, input.showCertificate ? 110 : 52); place(CertificateLabel, x + 20, y + 16, cw - 200, 20);
        place(CertificateToggle, right - 120, y + 12, 100, 28);
        if (input.showCertificate) place(CertificateText, x + 20, y + 48, cw - 40, 52);
    } else {
        place(SettingsNote, x, 66, cw, 22);
        int y = 104;
        card(x, y, cw, 246); place(WindowsLabel, x + 20, y + 12, 200, 18);
        place(StartupText, x + 20, y + 38, cw - 140, 22); place(StartupHint, x + 20, y + 60, cw - 140, 20);
        place(StartupToggle, right - 80, y + 40, 60, 30);
        place(MinimizedText, x + 20, y + 94, cw - 140, 22); place(TrayHint, x + 20, y + 116, cw - 140, 20);
        place(MinimizedToggle, right - 80, y + 96, 60, 30);
        place(LanguageText, x + 20, y + 152, 200, 24); place(LanguageList, right - 260, y + 148, 240, 200);
        place(ThemeText, x + 20, y + 194, 200, 24); place(ThemeList, right - 260, y + 190, 240, 200);
        y += 246 + 14;
        card(x, y, cw, 108); place(SunshineLabel, x + 20, y + 12, 200, 18);
        place(HostEdit, x + 20, y + 34, cw - 220, 30); place(HostChip, right - 180, y + 38, 160, 24); place(HostHint, x + 20, y + 72, cw - 40, 20);
        y += 108 + 14;
        card(x, y, cw, 146); place(UpdatesLabel, x + 20, y + 12, 300, 18);
        place(UpdateText, x + 20, y + 36, cw - 140, 22); place(UpdateStatus, x + 20, y + 58, cw - 140, 20);
        place(UpdateToggle, right - 80, y + 38, 60, 30);
        place(LogsText, x + 20, y + 90, 200, 22); place(LogsHint, x + 20, y + 112, cw - 360, 20);
        place(OpenLogs, right - 330, y + 94, 150, 30); place(CopyLogs, right - 170, y + 94, 150, 30);
        y += 146 + 14;
        card(x, y, cw, input.showAdvanced ? 140 : 46); place(AdvancedToggle, x + 20, y + 10, cw - 40, 26);
        if (input.showAdvanced) {
            place(PortLabel, x + 20, y + 48, 220, 22); place(PortEdit, x + 240, y + 44, 100, 28); place(PortSave, x + 352, y + 44, 120, 28);
            place(AdvancedHint, x + 20, y + 86, cw - 240, 40); place(Recover, right - 200, y + 90, 180, 30);
        }
    }
    return result;
}

} // namespace gateway::hostlayout
