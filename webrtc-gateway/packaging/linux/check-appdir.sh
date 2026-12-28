#!/usr/bin/env bash
# Validate the mounted/extracted image using the current distribution's loader.
set -euo pipefail
appdir="$(cd "${1:?AppDir required}" && pwd)"
lib="$appdir/usr/lib"
binary="$appdir/usr/bin/vibelight-gateway"
for elf in "$binary" "$lib"/*; do
  # No absolute build or machine-specific fallback. AppRun supplies the library directory.
  if readelf -d "$elf" | grep -Eq '\((RPATH|RUNPATH)\)'; then
    echo "Unexpected RPATH or RUNPATH in $(basename "$elf")" >&2
    exit 1
  fi
done
# System GTK/curl/OpenSSL belong to the running system: do not mix incompatible copies.
for item in "$lib"/*; do
  case "$(basename "$item")" in
    libmoonlight-common-c.so|libdav1d.so.*|libpugixml.so.*) ;;
    *) echo "Unexpected bundled library: $(basename "$item")" >&2; exit 1 ;;
  esac
done
resolved="$(LD_LIBRARY_PATH="$lib" ldd "$binary")"
if grep -Eq 'not found|undefined symbol' <<< "$resolved"; then
  echo "$resolved" >&2
  exit 1
fi
for required in libmoonlight-common-c libdav1d libpugixml; do
  if ! grep -F "$required.so" <<< "$resolved" | grep -Fq "=> $lib/"; then
    echo "Missing bundled dependency: $required" >&2
    exit 1
  fi
done
relocations="$(LD_LIBRARY_PATH="$lib" ldd -r "$binary" 2>&1)"
if grep -Eq 'not found|undefined symbol' <<< "$relocations"; then
  echo "$relocations" >&2
  exit 1
fi
echo "AppDir loader and bundled/system dependency policy passed."
