#!/usr/bin/env bash
# Builds the real Windows gateway window (tests/WindowsGatewayUiHarness.cpp) and photographs its three pages under Wine.
#   tools/windows/wine-capture.sh <prism|emerald|midnight|classic> <full|setup> [output directory]
# Use it before and after a change to the Windows window and compare the images (ImageMagick: compare -metric AE a.png b.png null:).
# The image is built once with: docker build -t vibelight-wine:local -f tools/windows/Dockerfile.wine tools/windows
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DOCKER="${DOCKER:-docker}"
IMAGE="${WINE_IMAGE:-vibelight-wine:local}"
THEME="${1:-prism}"; STATE="${2:-full}"
OUT="${3:-$ROOT/build/wine-capture}"
mkdir -p "$OUT"
"$DOCKER" run --rm -v "$ROOT":/src:ro -v "$OUT":/shots "$IMAGE" sh -c '
set -e
cd /tmp
/opt/llvm-mingw/bin/aarch64-w64-mingw32-clang++ -std=c++20 -O1 -DUNICODE -D_UNICODE -I/src/src -I/src/resources -I/src/third_party/json/single_include \
  /src/tests/WindowsGatewayUiHarness.cpp /src/src/gateway/WindowsGatewayUi.cpp /src/src/gateway/WindowsUiStyle.cpp /src/src/gateway/WindowsTray.cpp \
  /src/src/gateway/HostViewModel.cpp /src/src/gateway/HostText.cpp /src/src/gateway/ThemePalette.cpp /src/src/gateway/TvLabels.cpp \
  /src/src/gateway/UiPreferences.cpp /src/src/gateway/PrivateRuntimeFile.cpp /src/src/gateway/HostWindowLayout.cpp /src/src/gateway/HostWindowStyle.cpp /src/src/gateway/HostWindowController.cpp \
  -static -lws2_32 -liphlpapi -lshell32 -lgdi32 -luser32 -ladvapi32 -lcrypt32 -lcomctl32 -o harness.exe
export WINEPREFIX=/tmp/wp WINEDEBUG=-all WINEARCH=win64 DISPLAY=:99
Xvfb :99 -screen 0 1280x900x24 >/dev/null 2>&1 &
sleep 2
wineboot -i >/dev/null 2>&1 || true
wine harness.exe '"$THEME $STATE"' >/tmp/wine.log 2>&1 &
sleep 10
wid=$(xdotool search --name "VibeLight WebRTC" | head -1)
shot() { sleep 2; import -window $wid /shots/'"$THEME-$STATE"'-$1.png; }
shot overview
xdotool mousemove --window $wid 91 190 click 1; shot tvs
xdotool mousemove --window $wid 91 240 click 1; shot settings
'
