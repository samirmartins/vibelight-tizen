#!/usr/bin/env bash
# Check the embedded license material, optionally against the actual APK.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
LICENSES="$ROOT/app/src/main/assets/licenses"
cmp "$ROOT/../LICENSE" "$LICENSES/GPL-3.0.txt"
for file in Apache-2.0.txt WebRTC-LICENSE.txt WebRTC-PATENTS.txt WebRTC-release-NOTICE.md THIRD_PARTY_NOTICES.md; do
  test -s "$LICENSES/$file"
done
(
  cd "$LICENSES"
  sha256sum -c <<'HASHES'
ab00a482b6a3902e40211b43c5d0441962ea99b6cc7c25c0f243fa270b78d482  WebRTC-LICENSE.txt
01462e2068d1a04c2274f3389773014c14ed9bc3446b28303543bd3e3c064145  WebRTC-PATENTS.txt
bb8a8a3c8c9898f79fa537d71273a10d700ba6f1205d81d3c9c525dfcd3ec93e  WebRTC-release-NOTICE.md
HASHES
)
if [[ $# == 1 ]]; then
  for path in "$LICENSES/"*; do
    unzip -p "$1" "assets/licenses/$(basename "$path")" | cmp - "$path"
  done
fi
echo 'Android license assets: PASS'
