#include "platform/WindowsProcessPolicy.h"

#include <windows.h>
#include <mmsystem.h>

namespace gateway::platform {
namespace {
struct PriorityClassEntry {
    ProcessPriority priority;
    DWORD value;
};
constexpr PriorityClassEntry PriorityClasses[] = {
    {ProcessPriority::Idle, IDLE_PRIORITY_CLASS},
    {ProcessPriority::BelowNormal, BELOW_NORMAL_PRIORITY_CLASS},
    {ProcessPriority::Normal, NORMAL_PRIORITY_CLASS},
    {ProcessPriority::AboveNormal, ABOVE_NORMAL_PRIORITY_CLASS},
    {ProcessPriority::High, HIGH_PRIORITY_CLASS},
    {ProcessPriority::Realtime, REALTIME_PRIORITY_CLASS},
};

// Layout of PROCESS_POWER_THROTTLING_STATE (Windows 10 1709+); declared here so
// older MinGW headers are not required to know the timer-resolution bit.
struct PowerThrottlingState {
    ULONG version;
    ULONG controlMask;
    ULONG stateMask;
};
constexpr ULONG PowerThrottlingCurrentVersion = 1;
constexpr int ProcessPowerThrottlingClass = 4;
}

std::optional<ProcessPriority> WindowsProcessPolicyApi::priority()
{
    const DWORD value = GetPriorityClass(GetCurrentProcess());
    for (const auto& entry : PriorityClasses) {
        if (entry.value == value) return entry.priority;
    }
    return std::nullopt;
}

bool WindowsProcessPolicyApi::setPriority(ProcessPriority priority)
{
    for (const auto& entry : PriorityClasses) {
        if (entry.priority == priority) return SetPriorityClass(GetCurrentProcess(), entry.value) != FALSE;
    }
    return false;
}

bool WindowsProcessPolicyApi::setThrottlingOptOut(bool optOut)
{
    const auto masks = powerThrottlingMasks(optOut);
    PowerThrottlingState state{PowerThrottlingCurrentVersion, masks.control, masks.state};
    return SetProcessInformation(GetCurrentProcess(),
                                 static_cast<PROCESS_INFORMATION_CLASS>(ProcessPowerThrottlingClass),
                                 &state, sizeof(state)) != FALSE;
}

bool WindowsProcessPolicyApi::setHighResolutionTimer(bool enabled)
{
    static HMODULE avrt = LoadLibraryExW(L"avrt.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
    using SetFn = HANDLE(WINAPI*)(LPCWSTR, LPDWORD);
    using RevertFn = BOOL(WINAPI*)(HANDLE);
    static thread_local HANDLE mmcssHandle = nullptr;
    if (avrt) {
        if (enabled && !mmcssHandle) {
            if (auto fn = reinterpret_cast<SetFn>(GetProcAddress(avrt, "AvSetMmThreadCharacteristicsW"))) {
                DWORD taskIndex = 0;
                mmcssHandle = fn(L"Games", &taskIndex);
            }
        } else if (!enabled && mmcssHandle) {
            if (auto fn = reinterpret_cast<RevertFn>(GetProcAddress(avrt, "AvRevertMmThreadCharacteristics"))) {
                fn(mmcssHandle);
            }
            mmcssHandle = nullptr;
        }
    }
    return (enabled ? timeBeginPeriod(1) : timeEndPeriod(1)) == TIMERR_NOERROR;
}

} // namespace gateway::platform
