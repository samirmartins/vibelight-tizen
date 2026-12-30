#!/usr/bin/env bash
# Runs the core's tests (JUnit, and the TV's real client code under Node) in the vibelight-webrtc-fixture image.
#   build-tools/webrtc-fixture/test.sh [gradle arguments, default: test]
# Build the image once: docker build -t vibelight-webrtc-fixture:local build-tools/webrtc-fixture
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DOCKER="${DOCKER:-docker}"
CACHE="${GRADLE_CACHE:-/tmp/vibelight-gradle-home}"
mkdir -p "$CACHE"
"$DOCKER" run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp -e GRADLE_USER_HOME=/gradle-home \
  -v "$CACHE":/gradle-home -v "$ROOT":/repo -w /repo/build-tools/webrtc-fixture vibelight-webrtc-fixture:local \
  "${COMMAND:-gradle}" --no-daemon --console=plain "${@:-test}"
