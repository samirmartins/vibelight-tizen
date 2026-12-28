#!/usr/bin/env bash
# Runs the TV's Node tests that need the phone-side host (wasm/webrtc-tests/*) in the android-host/core image.
#   android-host/core/tv-tests.sh [node --test arguments, default: every wasm/webrtc-tests/*.test.mjs]
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DOCKER="${DOCKER:-docker}"
CACHE="${GRADLE_CACHE:-/tmp/vibelight-gradle-home}"
mkdir -p "$CACHE"
if [[ "$#" == 0 ]]; then
  set -- bash build-tools/run-webrtc-tests.sh --require-harness
else
  set -- node --test "$@"
fi
"$DOCKER" run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp -e GRADLE_USER_HOME=/gradle-home -e VL_HARNESS=/repo/android-host/core/harness.sh \
  -v "$CACHE":/gradle-home -v "$ROOT":/repo -w /repo vibelight-android-core:local \
  sh -c '(cd android-host/core && gradle --no-daemon -q writeHarnessClasspath) && "$@"' sh "$@"
