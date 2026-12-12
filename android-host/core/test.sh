#!/usr/bin/env bash
# Runs the core's tests (JUnit, and the TV's real client code under Node) in the vibelight-android-core image.
#   android-host/core/test.sh [gradle arguments, default: test]
# Build the image once: docker build -t vibelight-android-core:local -f android-host/docker/Dockerfile.core android-host/docker
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DOCKER="${DOCKER:-docker}"
CACHE="${GRADLE_CACHE:-/tmp/vibelight-gradle-home}"
mkdir -p "$CACHE"
"$DOCKER" run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp -e GRADLE_USER_HOME=/gradle-home \
  -v "$CACHE":/gradle-home -v "$ROOT":/repo -w /repo/android-host/core vibelight-android-core:local \
  "${COMMAND:-gradle}" --no-daemon --console=plain "${@:-test}"
