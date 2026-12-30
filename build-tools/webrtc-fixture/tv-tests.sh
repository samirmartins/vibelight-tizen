#!/usr/bin/env bash
# Runs the TV's Node tests that need the fixture (wasm/webrtc-tests/*) in the build-tools/webrtc-fixture image.
#   build-tools/webrtc-fixture/tv-tests.sh [node --test arguments, default: every wasm/webrtc-tests/*.test.mjs]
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
"$DOCKER" run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp -e GRADLE_USER_HOME=/gradle-home -e VL_HARNESS=/repo/build-tools/webrtc-fixture/harness.sh \
  -v "$CACHE":/gradle-home -v "$ROOT":/repo -w /repo vibelight-webrtc-fixture:local \
  sh -c '(cd build-tools/webrtc-fixture && gradle --no-daemon -q writeHarnessClasspath) && "$@"' sh "$@"
