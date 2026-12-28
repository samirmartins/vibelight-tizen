#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT_DIR="${1:-$ROOT/dist}"
VERSION="${2:-5.0.2}"
ARCH="$(uname -m)"
APPDIR="$OUT_DIR/VibeLight-Gateway.AppDir"

OUT_FILE="$OUT_DIR/VibeLight-Gateway-v${VERSION}-${ARCH}.AppImage"
test ! -e "$OUT_FILE" && test ! -e "$APPDIR" || { echo "Refusing to overwrite an artifact or AppDir" >&2; exit 1; }
mkdir -p "$APPDIR/usr/bin" "$APPDIR/usr/share/applications" "$APPDIR/usr/share/icons/hicolor/512x512/apps"

# The real gateway, the same program the Windows service runs, built with CMake. The tools/linux/Dockerfile.host image has
# everything it needs (libdatachannel in /opt/libdatachannel, GTK3, OpenSSL, libcurl, pugixml, dav1d).
BUILD_DIR="${BUILD_DIR:-$ROOT/build/appimage-$ARCH}"
PREFIX="${LIBDATACHANNEL_PREFIX:-/opt/libdatachannel}"
mkdir -p "$(dirname "$BUILD_DIR")"
cmake -S "$ROOT/tools/linux" -B "$BUILD_DIR" -G Ninja -DCMAKE_BUILD_TYPE=Release \
  -DVIBELIGHT_LINUX_VERSION="$VERSION" -DCMAKE_PREFIX_PATH="$PREFIX" -DCMAKE_SKIP_RPATH=ON > "$BUILD_DIR.log" 2>&1 || { tail -30 "$BUILD_DIR.log"; exit 1; }
ninja -C "$BUILD_DIR" -j "${VIBELIGHT_BUILD_JOBS:-4}" vibelight_gateway_linux
BINARY="$(find "$BUILD_DIR" -name vibelight_gateway_linux -type f | head -n 1)"
install -m 0755 "$BINARY" "$APPDIR/usr/bin/vibelight-gateway"
strip "$APPDIR/usr/bin/vibelight-gateway"

# What the usual desktop does not bring comes along: the gateway's own libraries and the ones with versions that differ
# between distributions. GTK, curl, OpenSSL, glibc and the C++ runtime come from the system the AppImage runs on: the
# system libcurl is linked to the system OpenSSL, and a second, older OpenSSL in the same process makes it fail to
# load (OPENSSL_3.2.0 not found) on newer distributions.
mkdir -p "$APPDIR/usr/lib"
LIBRARY_PATH_FOR_LDD="$(dirname "$(find "$BUILD_DIR" -name 'libmoonlight-common-c.so' | head -n 1)")"
LD_LIBRARY_PATH="$LIBRARY_PATH_FOR_LDD" ldd "$APPDIR/usr/bin/vibelight-gateway" \
  | awk '/=> \// {print $3}' \
  | grep -E '/(libpugixml|libdav1d|libmoonlight-common-c)\.so' \
  | while read -r library; do cp -L "$library" "$APPDIR/usr/lib/"; done
bash "$ROOT/packaging/linux/check-appdir.sh" "$APPDIR"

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

# appimagetool and the AppImage runtime are fetched once, at fixed versions, and checked against their SHA-256 before use.
case "$ARCH" in
  aarch64) TOOL_SHA=f0837e7448a0c1e4e650a93bb3e85802546e60654ef287576f46c71c126a9158; RUNTIME_SHA=00cbdfcf917cc6c0ff6d3347d59e0ca1f7f45a6df1a428a0d6d8a78664d87444 ;;
  x86_64)  TOOL_SHA=ed4ce84f0d9caff66f50bcca6ff6f35aae54ce8135408b3fa33abfc3cb384eb0; RUNTIME_SHA=2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d ;;
  *) echo "No pinned appimagetool for $ARCH" >&2; exit 1 ;;
esac
TOOLS_DIR="${APPIMAGE_TOOLS_DIR:-$ROOT/build/appimage-tools}"
TOOL_VERSION=1.9.1
RUNTIME_VERSION=20251108
mkdir -p "$TOOLS_DIR"
fetch() { # name url sha256
  if ! { [ -f "$TOOLS_DIR/$1" ] && echo "$3  $TOOLS_DIR/$1" | sha256sum -c --quiet -; }; then
    curl -fsSL -o "$TOOLS_DIR/$1" "$2"
    echo "$3  $TOOLS_DIR/$1" | sha256sum -c --quiet - || { echo "$1 does not match its pinned SHA-256" >&2; rm -f "$TOOLS_DIR/$1"; exit 1; }
  fi
}
fetch "appimagetool-$ARCH-$TOOL_VERSION" "https://github.com/AppImage/appimagetool/releases/download/$TOOL_VERSION/appimagetool-$ARCH.AppImage" "$TOOL_SHA"
fetch "runtime-$ARCH-$RUNTIME_VERSION" "https://github.com/AppImage/type2-runtime/releases/download/$RUNTIME_VERSION/runtime-$ARCH" "$RUNTIME_SHA"
chmod +x "$TOOLS_DIR/appimagetool-$ARCH-$TOOL_VERSION"

# --appimage-extract-and-run: the tool itself is an AppImage and builders (containers) often have no FUSE.
ARCH="$ARCH" "$TOOLS_DIR/appimagetool-$ARCH-$TOOL_VERSION" --appimage-extract-and-run \
  --runtime-file "$TOOLS_DIR/runtime-$ARCH-$RUNTIME_VERSION" "$APPDIR" "$OUT_FILE"
echo "Built $OUT_FILE ($(stat -c%s "$OUT_FILE") bytes)"
