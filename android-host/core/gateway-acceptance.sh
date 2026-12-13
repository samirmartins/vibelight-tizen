#!/usr/bin/env bash
# Runs the TV's code against the real PC gateway (Linux build, test media source) and clicks its approval window.
#   android-host/core/gateway-acceptance.sh <gateway binary folder, built by tools/linux>
# Images: vibelight-linux-acceptance:local (webrtc-gateway/tools/linux/Dockerfile.acceptance) and vibelight-android-core:local.
# The gateway's test source reads samples/test-720p60.h264 and samples/test-tone-48k-stereo.opus from its working folder
# (SAMPLES, default /tmp/gw-samples): a few seconds made with ffmpeg are enough, the files are not part of the repository.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DOCKER="${DOCKER:-docker}"
BUILD="${1:?folder with gateway/vibelight_gateway_linux}"
PORT="${VL_GATEWAY_PORT:-18000}"
NAME="vl-gateway-acceptance"
"$DOCKER" rm -f "$NAME" >/dev/null 2>&1 || true
# The gateway needs a display for its approval window; a loop answers "Authorize TV" like the owner would.
"$DOCKER" run -d --name "$NAME" --network host -v "$BUILD":/build:ro -v "${SAMPLES:-/tmp/gw-samples}":/gateway:ro -w /gateway vibelight-linux-acceptance:local sh -c '
  export HOME=/tmp/home; mkdir -p $HOME/trust
  openssl req -x509 -newkey rsa:2048 -nodes -keyout $HOME/trust/k.pem -out $HOME/trust/c.pem -subj /CN=vl-acceptance -days 2 >/dev/null 2>&1
  xvfb-run -a -s "-screen 0 1280x900x24" sh -c "
    /build/gateway/vibelight_gateway_linux --source=test --lan-websocket --pair-tv --port='"$PORT"' --tls-cert=\$HOME/trust/c.pem --tls-key=\$HOME/trust/k.pem --tv-trust-file=\$HOME/trust/tvs.private > /tmp/gateway.log 2>&1 &
    while true; do
      id=\$(xdotool search --name \"Authorize TV\" 2>/dev/null | head -1)
      if [ -n \"\$id\" ]; then sleep 1; xdotool mousemove 557 391 click 1; sleep 3; fi
      sleep 0.5
    done"' >/dev/null
trap '"$DOCKER" logs "$NAME" 2>&1 | tail -5; "$DOCKER" exec "$NAME" cat /tmp/gateway.log 2>/dev/null | tail -20; "$DOCKER" rm -f "$NAME" >/dev/null 2>&1' EXIT
for _ in $(seq 1 60); do "$DOCKER" exec "$NAME" sh -c 'grep -q "pairing is available" /tmp/gateway.log' 2>/dev/null && break || sleep 2; done
"$DOCKER" run --rm --network host -e VL_GATEWAY_PORT="$PORT" --user "$(id -u):$(id -g)" -v "$ROOT":/repo -w /repo vibelight-android-core:local \
  node --test wasm/webrtc-tests/gateway-acceptance.test.mjs
