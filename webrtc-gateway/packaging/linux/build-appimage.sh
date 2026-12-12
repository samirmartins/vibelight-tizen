#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT_DIR="${1:-$ROOT/dist}"
VERSION="${2:-5.0.2}"
ARCH="$(uname -m)"
APPDIR="$OUT_DIR/VibeLight-Gateway.AppDir"

rm -rf "$APPDIR"
mkdir -p "$APPDIR/usr/bin" "$APPDIR/usr/share/applications" "$APPDIR/usr/share/icons/hicolor/512x512/apps"

g++ -std=c++20 -O2 \
  -I"$ROOT/src" -I"$ROOT/shared" -I"$ROOT/third_party/json/single_include" \
  "$ROOT/src/gateway/LinuxGatewayMain.cpp" \
  "$ROOT/src/gateway/LinuxGatewayUi.cpp" \
  "$ROOT/src/gateway/HostViewModel.cpp" \
  "$ROOT/src/gateway/HostText.cpp" \
  "$ROOT/src/gateway/HostWindowLayout.cpp" \
  "$ROOT/src/gateway/HostWindowStyle.cpp" \
  "$ROOT/src/gateway/HostWindowController.cpp" \
  "$ROOT/src/gateway/TvLabels.cpp" \
  "$ROOT/src/gateway/ThemePalette.cpp" \
  "$ROOT/src/gateway/UiPreferences.cpp" \
  "$ROOT/src/gateway/PrivateRuntimeFile.cpp" \
  "$ROOT/src/platform/LinuxProcessPolicy.cpp" \
  "$ROOT/src/platform/SocketBufferPolicy.cpp" \
  $(pkg-config --cflags --libs gtk+-3.0) -lcrypto -lpthread \
  -o "$APPDIR/usr/bin/vibelight-gateway"

cp "$ROOT/packaging/linux/vibelight-gateway.desktop" "$APPDIR/vibelight-gateway.desktop"
cp "$ROOT/packaging/linux/vibelight-gateway.desktop" "$APPDIR/usr/share/applications/vibelight-gateway.desktop"
cp "$ROOT/resources/vibelight-gateway.png" "$APPDIR/vibelight-gateway.png"
cp "$ROOT/resources/vibelight-gateway.png" "$APPDIR/usr/share/icons/hicolor/512x512/apps/vibelight-gateway.png"

cat > "$APPDIR/AppRun" <<'EOF'
#!/usr/bin/env bash
HERE="$(dirname "$(readlink -f "${0}")")"
exec "$HERE/usr/bin/vibelight-gateway" "$@"
EOF
chmod +x "$APPDIR/AppRun"

OUT_FILE="$OUT_DIR/VibeLight-Gateway-v${VERSION}-${ARCH}.AppImage"
if command -v appimagetool >/dev/null 2>&1; then
  ARCH="$ARCH" appimagetool --appimage-extract-and-run "$APPDIR" "$OUT_FILE"
else
  # Fallback self-extracting AppImage-compatible bundle when appimagetool is absent
  tar -czf "$OUT_DIR/appdir.tar.gz" -C "$APPDIR" .
  cat > "$OUT_FILE" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
ARCHIVE_LINE=$(awk '/^__APPDIR_ARCHIVE__$/{print NR + 1; exit 0; }' "$0")
tail -n +"$ARCHIVE_LINE" "$0" | tar -xz -C "$TMP"
exec "$TMP/AppRun" "$@"
__APPDIR_ARCHIVE__
EOF
  cat "$OUT_DIR/appdir.tar.gz" >> "$OUT_FILE"
  chmod +x "$OUT_FILE"
  rm -f "$OUT_DIR/appdir.tar.gz"
fi
echo "Built $OUT_FILE ($(stat -c%s "$OUT_FILE") bytes)"
