#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT_DIR="${1:-$ROOT/dist}"
VERSION="${2:-5.0.2}"
ARCH="$(uname -m)"
APPDIR="$OUT_DIR/VibeLight-Gateway.AppDir"

rm -rf "$APPDIR"
mkdir -p "$APPDIR/usr/bin" "$APPDIR/usr/share/applications" "$APPDIR/usr/share/icons/hicolor/512x512/apps"

# The real gateway, the same program the Windows service runs, built with CMake. The tools/linux/Dockerfile.host image has
# everything it needs (libdatachannel in /opt/libdatachannel, GTK3, OpenSSL, libcurl, pugixml, dav1d).
BUILD_DIR="${BUILD_DIR:-$ROOT/build/appimage-$ARCH}"
PREFIX="${LIBDATACHANNEL_PREFIX:-/opt/libdatachannel}"
cmake -S "$ROOT/tools/linux" -B "$BUILD_DIR" -G Ninja -DCMAKE_BUILD_TYPE=Release \
  -DVIBELIGHT_LINUX_VERSION="$VERSION" -DCMAKE_PREFIX_PATH="$PREFIX" > "$BUILD_DIR.log" 2>&1 || { tail -30 "$BUILD_DIR.log"; exit 1; }
ninja -C "$BUILD_DIR" vibelight_gateway_linux
BINARY="$(find "$BUILD_DIR" -name vibelight_gateway_linux -type f | head -n 1)"
install -m 0755 "$BINARY" "$APPDIR/usr/bin/vibelight-gateway"
strip "$APPDIR/usr/bin/vibelight-gateway" || true

# What the usual desktop does not bring comes along: the gateway's own libraries and the ones with versions that differ
# between distributions. GTK, curl, glibc and the C++ runtime come from the system the AppImage runs on.
mkdir -p "$APPDIR/usr/lib"
LIBRARY_PATH_FOR_LDD="$(dirname "$(find "$BUILD_DIR" -name 'libmoonlight-common-c.so' | head -n 1)")"
LD_LIBRARY_PATH="$LIBRARY_PATH_FOR_LDD" ldd "$APPDIR/usr/bin/vibelight-gateway" \
  | awk '/=> \// {print $3}' \
  | grep -E '/(libpugixml|libdav1d|libssl|libcrypto|libmoonlight-common-c)\.so' \
  | while read -r library; do cp -L "$library" "$APPDIR/usr/lib/"; done
test -f "$APPDIR/usr/lib/libmoonlight-common-c.so" || { echo "libmoonlight-common-c.so was not bundled" >&2; exit 1; }

cp "$ROOT/packaging/linux/vibelight-gateway.desktop" "$APPDIR/vibelight-gateway.desktop"
cp "$ROOT/packaging/linux/vibelight-gateway.desktop" "$APPDIR/usr/share/applications/vibelight-gateway.desktop"
cp "$ROOT/resources/vibelight-gateway.png" "$APPDIR/vibelight-gateway.png"
cp "$ROOT/resources/vibelight-gateway.png" "$APPDIR/usr/share/icons/hicolor/512x512/apps/vibelight-gateway.png"

cat > "$APPDIR/AppRun" <<'EOF'
#!/usr/bin/env bash
HERE="$(dirname "$(readlink -f "${0}")")"
export LD_LIBRARY_PATH="$HERE/usr/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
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
# What appimagetool's runtime sets: the file itself, which the start-up entry must point to (not the folder removed on exit).
export APPIMAGE="$(readlink -f "$0")"
"$TMP/AppRun" "$@"
exit $?
__APPDIR_ARCHIVE__
EOF
  cat "$OUT_DIR/appdir.tar.gz" >> "$OUT_FILE"
  chmod +x "$OUT_FILE"
  rm -f "$OUT_DIR/appdir.tar.gz"
fi
echo "Built $OUT_FILE ($(stat -c%s "$OUT_FILE") bytes)"
