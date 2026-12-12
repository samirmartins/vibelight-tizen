#!/usr/bin/env bash
# Compares two folders made by wine-flow.sh and says which steps look different (the pairing countdown is blanked).
#   tools/windows/compare-flow.sh <before> <after>
set -euo pipefail
DOCKER="${DOCKER:-docker}"
IMAGE="${WINE_IMAGE:-vibelight-wine:local}"
"$DOCKER" run --rm -v "$(cd "$1" && pwd)":/a:ro -v "$(cd "$2" && pwd)":/b:ro "$IMAGE" sh -c '
bad=0
for f in /a/*.png; do
  n=$(basename $f)
  [ -f /b/$n ] || { echo "MISSING $n"; bad=1; continue; }
  case $n in *pairing-open*) mask="-fill black -draw \"rectangle 760,108 950,156\"";; *) mask="";; esac
  eval convert $f $mask /tmp/a.png; eval convert /b/$n $mask /tmp/b.png
  d=$(compare -metric AE /tmp/a.png /tmp/b.png null: 2>&1 || true)
  printf "%-34s %s\n" $n "$d"; [ "$d" = 0 ] || bad=1
done
for t in exit.txt; do [ "$(cat /a/$t)" = "$(cat /b/$t)" ] || { echo "DIFFERENT $t"; bad=1; }; done
exit $bad'
