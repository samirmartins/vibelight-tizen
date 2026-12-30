#!/usr/bin/env bash
# Distinguish an available-backend run from a complete acceptance gate.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
for flag in "$@"; do
  case "$flag" in
    --require-harness) [[ -n "${VL_HARNESS:-}" ]] || { echo 'Required WebRTC harness is not configured (VL_HARNESS).' >&2; exit 1; } ;;
    --require-gateway) [[ -n "${VL_GATEWAY_PORT:-}" ]] || { echo 'Required PC gateway is not configured (VL_GATEWAY_PORT).' >&2; exit 1; } ;;
    *) echo "Unknown acceptance flag: $flag" >&2; exit 2 ;;
  esac
done
report=$(mktemp)
trap 'rm -f "$report"' EXIT
timeout --kill-after=5s "${VL_TEST_TIMEOUT:-240}s" node --test --test-reporter=tap wasm/webrtc-tests/*.test.mjs | tee "$report"
# Explicitly permitted skips are tied to genuinely absent independent backends.
while IFS= read -r line; do
  case "$line" in
    *'needs the build-tools/webrtc-fixture harness') [[ -z "${VL_HARNESS:-}" ]] || { echo 'Unexpected WebRTC harness skip.' >&2; exit 1; } ;;
    *'needs a running gateway (build-tools/webrtc-fixture/gateway-acceptance.sh)') [[ -z "${VL_GATEWAY_PORT:-}" ]] || { echo 'Unexpected gateway skip.' >&2; exit 1; } ;;
    *) echo 'Unexpected test skip; inspect the TAP report.' >&2; exit 1 ;;
  esac
done < <(grep -E '^ok .*# SKIP' "$report" || true)
if [[ -z "${VL_HARNESS:-}" ]]; then echo 'NOT RUN: WebRTC harness acceptance (run build-tools/webrtc-fixture/tv-tests.sh).'; fi
if [[ -z "${VL_GATEWAY_PORT:-}" ]]; then echo 'NOT RUN: real PC gateway acceptance (run build-tools/webrtc-fixture/gateway-acceptance.sh).'; fi
echo 'WebRTC tests passed for all configured backends; physical TV and PC playback are separate.'
