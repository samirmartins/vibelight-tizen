#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
OUT_DIR="${1:-$ROOT/dist}"
VERSION="${2:-5.0.2}"
MODE="${3:---release}"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo 'Invalid APK version.' >&2; exit 1; }
case "$MODE" in
  --release|--sign-only) SUFFIX="" ;;
  --debug) SUFFIX="-debug" ;;
  *) echo 'Usage: build-apk.sh [output-dir] [version] [--release|--sign-only|--debug]' >&2; exit 1 ;;
esac
ARTIFACT="$OUT_DIR/VibeLight-Android-Host-v${VERSION}${SUFFIX}.apk"
[[ ! -e "$ARTIFACT" ]] || { echo 'Refusing to overwrite an existing APK.' >&2; exit 1; }
SDK_TOOLS="${ANDROID_SDK_ROOT:-${ANDROID_HOME:-}}/build-tools/34.0.0"
for tool in apksigner aapt zipalign; do
  [[ -x "$SDK_TOOLS/$tool" ]] || { echo "Missing Android SDK build tool: $tool" >&2; exit 1; }
done

# Signing assets are deliberately excluded from the Gradle build, environment
# variable passwords, command-line passwords and source tree. Only apksigner reads them.
if [[ "$MODE" != --debug ]]; then
  KEY_DIR="${VIBELIGHT_ANDROID_KEY_DIR:?Set VIBELIGHT_ANDROID_KEY_DIR to the private release signing directory.}"
  KEY_DIR="$(realpath -e "$KEY_DIR")"
  REPO="$(realpath "$ROOT/..")"
  case "$KEY_DIR/" in "$REPO/"*) echo 'Signing directory must be outside the repository.' >&2; exit 1 ;; esac
  [[ -d "$KEY_DIR" && "$(stat -c %a "$KEY_DIR")" == 700 && -O "$KEY_DIR" ]] || {
    echo 'Signing directory must be owned by the current user and mode 0700.' >&2; exit 1; }
  for file in release.p12 storepass; do
    [[ -f "$KEY_DIR/$file" && ! -L "$KEY_DIR/$file" && -O "$KEY_DIR/$file" && "$(stat -c %a "$KEY_DIR/$file")" == 600 ]] || {
      echo 'Release signing files must be regular, owner-only (0600) files.' >&2; exit 1; }
  done
fi

mkdir -p "$OUT_DIR"
OUT_DIR="$(realpath "$OUT_DIR")"
ARTIFACT="$OUT_DIR/$(basename "$ARTIFACT")"
cd "$ROOT"
# Core tests (including the TV's actual client under Node when available) run first.
if [[ "$MODE" != --sign-only ]]; then
  (cd core && gradle test --no-daemon)
fi
TEMP_APK="$(mktemp "$OUT_DIR/.vibelight-apk.XXXXXXXX")"
trap 'rm -f "$TEMP_APK" "$TEMP_APK.idsig"' EXIT
if [[ "$MODE" != --debug ]]; then
  if [[ "$MODE" == --release ]]; then gradle assembleRelease --no-daemon; fi
  # PKCS#12 uses one password. apksigner retries the key using the store password.
  "$SDK_TOOLS/apksigner" sign --ks "$KEY_DIR/release.p12" --ks-type PKCS12 \
    --ks-key-alias vibelight-android --ks-pass "file:$KEY_DIR/storepass" \
    --v4-signing-enabled false --out "$TEMP_APK" \
    "$ROOT/app/build/outputs/apk/release/app-release-unsigned.apk"
  expected="$(keytool -exportcert -keystore "$KEY_DIR/release.p12" -storetype PKCS12 \
    -alias vibelight-android -storepass:file "$KEY_DIR/storepass" | sha256sum | cut -d' ' -f1)"
else
  gradle assembleDebug --no-daemon
  cp "$ROOT/app/build/outputs/apk/debug/app-debug.apk" "$TEMP_APK"
fi
verification="$("$SDK_TOOLS/apksigner" verify --print-certs "$TEMP_APK")"
if [[ "$MODE" != --debug ]]; then
  actual="$(printf '%s\n' "$verification" | sed -n 's/^Signer #1 certificate SHA-256 digest: //p')"
  [[ "$actual" == "$expected" ]] || { echo 'Release certificate mismatch.' >&2; exit 1; }
fi
"$SDK_TOOLS/zipalign" -c 4 "$TEMP_APK"
metadata="$("$SDK_TOOLS/aapt" dump badging "$TEMP_APK")"
[[ "$metadata" == *"package: name='com.vibelight.host'"* && "$metadata" == *"versionName='$VERSION'"* ]] || {
  echo 'APK package or version does not match the requested release.' >&2; exit 1; }
# Atomic publication in the output directory without replacing any prior installer.
ln "$TEMP_APK" "$ARTIFACT"
echo "Built and verified $ARTIFACT"
