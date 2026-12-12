#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
OUT_DIR="${1:-$ROOT/dist}"
VERSION="${2:-5.0.2}"
mkdir -p "$OUT_DIR"
cd "$ROOT"
# The platform-free core has its own build: its tests (and the TV's real client code under Node, when present) run first.
(cd core && gradle test --no-daemon)
gradle assembleDebug --no-daemon
cp "$ROOT/app/build/outputs/apk/debug/app-debug.apk" "$OUT_DIR/VibeLight-Android-Host-v${VERSION}.apk"
echo "Built $OUT_DIR/VibeLight-Android-Host-v${VERSION}.apk"
