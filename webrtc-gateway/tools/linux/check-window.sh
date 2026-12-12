#!/usr/bin/env bash
# Draws the Linux gateway window (every theme, the three pages of a paired gateway and the first page of a new one) in the
# gateway's own image and compares it with the reference images in tests/golden/linux. Fonts come from that image, so the
# drawing is the same every time.
#   tools/linux/check-window.sh            compare; images that differ are written to build/window-check/
#   tools/linux/check-window.sh --update   draw the references again (look at them before committing them)
# The image is built once with: docker build -t vibelight-linux-gateway:local tools/linux
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DOCKER="${DOCKER:-docker}"
IMAGE="${GATEWAY_IMAGE:-vibelight-linux-gateway:local}"
MODE="--check"
[[ "${1:-}" == "--update" ]] && MODE="--update"
mkdir -p "$ROOT/tests/golden/linux" "$ROOT/build/window-check"
rm -f "$ROOT/build/window-check/"*.png
"$DOCKER" run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp -v "$ROOT":/src "$IMAGE" sh -c '
set -e
cd /tmp
g++ -std=c++20 -O1 -I/src/src -I/src/shared -I/src/third_party/json/single_include \
  /src/tests/LinuxGatewayUiSnapshot.cpp /src/src/gateway/LinuxGatewayUi.cpp /src/src/gateway/HostWindowController.cpp /src/src/gateway/LinuxTvApproval.cpp \
  /src/src/gateway/HostViewModel.cpp /src/src/gateway/HostText.cpp /src/src/gateway/HostWindowLayout.cpp /src/src/gateway/HostWindowStyle.cpp \
  /src/src/gateway/ThemePalette.cpp /src/src/gateway/TvLabels.cpp /src/src/gateway/UiPreferences.cpp /src/src/gateway/PrivateRuntimeFile.cpp \
  $(pkg-config --cflags --libs gtk+-3.0) -lcrypto -lpthread -o snapshot
xvfb-run -a -s "-screen 0 1280x900x24" ./snapshot '"$MODE"' /src/tests/golden/linux /src/build/window-check 2>&1 | grep -v "Gtk-WARNING\|dbus\|AT-SPI"
'
