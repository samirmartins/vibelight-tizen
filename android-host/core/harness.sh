#!/usr/bin/env bash
# Starts the phone-side host the TV's tests drive (see HarnessMain.kt). Needs java; builds its classpath once.
set -euo pipefail
cd "$(dirname "$0")"
[ -f build/harness.classpath ] || gradle --no-daemon -q writeHarnessClasspath >&2
exec java -cp "$(cat build/harness.classpath)" com.vibelight.host.core.HarnessMainKt
