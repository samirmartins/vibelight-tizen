#!/usr/bin/env bash
# Drives the real Windows gateway window under Wine through a fixed series of presses and photographs each step: the pages,
# the certificate, renaming and revoking a TV, pairing, the switches, the language and theme lists, stop and start, and exit.
# Run it before and after a change to the Windows window and compare the two folders of images (the countdown of the
# pairing screen changes every second and is blanked by the comparison in tools/windows/compare-flow.sh).
#   tools/windows/wine-flow.sh [output directory] [source directory]
# The image is built once with: docker build -t vibelight-wine:local -f tools/windows/Dockerfile.wine tools/windows
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DOCKER="${DOCKER:-docker}"
IMAGE="${WINE_IMAGE:-vibelight-wine:local}"
OUT="${1:-$ROOT/build/wine-flow}"
SRC="${2:-$ROOT}"
mkdir -p "$OUT"; rm -f "$OUT"/*.png "$OUT"/exit.txt
"$DOCKER" run --rm --hostname vibelight-harness -v "$SRC":/src:ro -v "$OUT":/shots "$IMAGE" sh -c '
set -e
cd /tmp
/opt/llvm-mingw/bin/aarch64-w64-mingw32-clang++ -std=c++20 -O1 -DUNICODE -D_UNICODE -I/src/src -I/src/resources -I/src/third_party/json/single_include \
  /src/tests/WindowsGatewayUiHarness.cpp /src/src/gateway/WindowsGatewayUi.cpp /src/src/gateway/WindowsUiStyle.cpp /src/src/gateway/WindowsTray.cpp \
  /src/src/gateway/HostViewModel.cpp /src/src/gateway/HostText.cpp /src/src/gateway/ThemePalette.cpp /src/src/gateway/TvLabels.cpp \
  /src/src/gateway/UiPreferences.cpp /src/src/gateway/PrivateRuntimeFile.cpp $(ls /src/src/gateway/HostWindowLayout.cpp /src/src/gateway/HostWindowStyle.cpp /src/src/gateway/HostWindowController.cpp 2>/dev/null) \
  -static -lws2_32 -liphlpapi -lshell32 -lgdi32 -luser32 -ladvapi32 -lcrypt32 -lcomctl32 -o harness.exe
export WINEPREFIX=/tmp/wp WINEDEBUG=-all WINEARCH=win64 DISPLAY=:99
Xvfb :99 -screen 0 1280x900x24 >/dev/null 2>&1 &
sleep 2
wineboot -i >/dev/null 2>&1 || true
wine harness.exe prism flow >/tmp/wine.log 2>&1 &
sleep 10
wid=$(xdotool search --name "VibeLight WebRTC" | head -1)
n=0
shot() { n=$((n+1)); sleep 2; import -window $wid /shots/$(printf %02d $n)-$1.png; }
click() { xdotool mousemove --window $wid $1 $2 click 1; }
# Overview, then TVs and the certificate
shot overview
click 91 190; shot tvs
click 894 418; shot certificate-shown
click 894 418; shot certificate-hidden
# Rename the first TV
click 684 279; shot rename-open
xdotool key ctrl+a; xdotool type --delay 80 "Den TV"; xdotool key Return; shot renamed
# Revoke the second TV (asks first)
click 859 337; shot revoke-asks
xdotool key y; shot revoked
# Pairing opens and closes
click 864 172; shot pairing-open
click 864 172; shot pairing-closed
# Settings: switches, advanced, language, theme
click 91 240; shot settings
click 914 159; shot startup-switch
click 914 539; shot updates-switch
click 587 669; shot advanced-open
click 587 669; shot advanced-closed
click 824 266; xdotool key Down Down Return; shot language-portuguese
click 824 308; xdotool key Down Return; shot theme-changed
# Stop, start, exit
click 91 140; click 879 46; shot stop-asks
xdotool key y; shot stopped
click 879 46; shot started
click 90 697; shot exit-asks
xdotool key y; sleep 3
if pgrep -f harness.exe >/dev/null; then echo alive > /shots/exit.txt; else echo exited > /shots/exit.txt; fi
'
