#!/usr/bin/env bash
# Runs the TV's code against the real PC gateway (Linux build, test media source) and clicks its approval window.
#   build-tools/webrtc-fixture/gateway-acceptance.sh <gateway binary folder, built by tools/linux>
# Images: vibelight-linux-acceptance:local (webrtc-gateway/tools/linux/Dockerfile.acceptance) and vibelight-webrtc-fixture:local.
# The gateway's test source reads samples/test-720p60.h264 and samples/test-tone-48k-stereo.opus from its working folder
# (SAMPLES, default ~/.cache/vl-samples): a few seconds made with ffmpeg are enough, the files are not part of the repository.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DOCKER="${DOCKER:-docker}"
BUILD="${1:?folder with gateway/vibelight_gateway_linux}"
PORT="${VL_GATEWAY_PORT:-18000}"
NAME="vl-gateway-acceptance"
"$DOCKER" rm -f "$NAME" >/dev/null 2>&1 || true
# The gateway needs a display for its approval window; a loop answers "Authorize TV" like the owner would.
"$DOCKER" run -d --name "$NAME" --network host -v "$BUILD":/build:ro -v "${SAMPLES:-$HOME/.cache/vl-samples}":/gateway:ro -w /gateway vibelight-linux-acceptance:local sh -c '
  export HOME=/tmp/home; mkdir -p $HOME/trust
  openssl req -x509 -newkey rsa:2048 -nodes -keyout $HOME/trust/k.pem -out $HOME/trust/c.pem -subj /CN=vl-acceptance -days 2 >/dev/null 2>&1
  xvfb-run -a -s "-screen 0 1280x900x24" sh -c "
    /build/gateway/vibelight_gateway_linux --source=test --lan-websocket --pair-tv --port='"$PORT"' --tls-cert=\$HOME/trust/c.pem --tls-key=\$HOME/trust/k.pem --tv-trust-file=\$HOME/trust/tvs.private > /tmp/gateway.log 2>&1 &
    while true; do
      id=\$(xdotool search --name \"Authorize TV\" 2>/dev/null | head -1)
      if [ -n \"\$id\" ]; then sleep 1; xdotool mousemove 557 391 click 1; sleep 3; fi
      sleep 0.5
    done"' >/dev/null
finish() {
  # What the gateway printed and, if asked, where each of its threads is (a hung gateway shows itself here).
  [ -n "${CHROME_PID:-}" ] && kill "$CHROME_PID" 2>/dev/null
  "$DOCKER" exec "$NAME" tail -25 /tmp/gateway.log 2>/dev/null
  [ -n "${DEBUG_STACKS:-}" ] && "$DOCKER" exec "$NAME" sh -c 'gdb -p $(pgrep -x vibelight_gateway_linux | head -1) -batch -ex "thread apply all bt 12" 2>&1 | grep -E "^Thread|^#" | head -80'
  "$DOCKER" rm -f "$NAME" >/dev/null 2>&1
}
trap finish EXIT TERM INT
for _ in $(seq 1 60); do "$DOCKER" exec "$NAME" sh -c 'grep -q "pairing is available" /tmp/gateway.log' 2>/dev/null && break || sleep 2; done
# A real browser, when there is one: the picture and the sound must really arrive (needs no display: headless).
CHROME_PORT=""
if command -v chromium >/dev/null 2>&1; then
  CHROME_PORT="${VL_CHROME_PORT:-9333}"
  chromium --headless=new --no-sandbox --disable-gpu --autoplay-policy=no-user-gesture-required --disable-features=WebRtcHideLocalIpsWithMdns \
    --remote-debugging-port="$CHROME_PORT" --user-data-dir="$(mktemp -d)" about:blank >/dev/null 2>&1 &
  CHROME_PID=$!
  sleep 4
fi
"$DOCKER" run --rm --network host -e VL_GATEWAY_PORT="$PORT" -e VL_CHROME_PORT="$CHROME_PORT" --user "$(id -u):$(id -g)" -v "$ROOT":/repo -w /repo vibelight-webrtc-fixture:local \
  node --test --test-concurrency=1 ${ACCEPT_FILES:-wasm/webrtc-tests/gateway-acceptance.test.mjs wasm/webrtc-tests/browser/media-acceptance.mjs}
