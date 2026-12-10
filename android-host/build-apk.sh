#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
OUT_DIR="${1:-$ROOT/dist}"
VERSION="${2:-5.0.2}"
mkdir -p "$OUT_DIR"
cd "$ROOT"
AAPT_ARG=""
if [ -x /usr/bin/aapt2 ]; then
  AAPT_ARG="-Pandroid.aapt2FromMavenOverride=/usr/bin/aapt2"
fi
gradle test assembleDebug --no-daemon $AAPT_ARG
cp "$ROOT/app/build/outputs/apk/debug/app-debug.apk" "$OUT_DIR/VibeLight-Android-Host-v${VERSION}.apk"
echo "Built $OUT_DIR/VibeLight-Android-Host-v${VERSION}.apk"
