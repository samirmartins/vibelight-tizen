#!/usr/bin/env bash
# Offline, pinned static x64 build. Inputs must be mounted separately from output.
set -euo pipefail
gateway="$(cd "$(dirname "$0")/../.." && pwd)"
sources="${VIBELIGHT_WINDOWS_SOURCES:?Set the verified dependency source root}"
archives="${VIBELIGHT_WINDOWS_TOOL_ARCHIVES:?Set the pinned tool archive root}"
build="${VIBELIGHT_BUILD_DIR:?Set a new, empty build directory}"
out="${VIBELIGHT_ARTIFACT_DIR:?Set the artifact directory}"
jobs="${VIBELIGHT_BUILD_JOBS:-4}"
export LC_ALL=C TZ=UTC SOURCE_DATE_EPOCH="${SOURCE_DATE_EPOCH:-0}" PYTHONDONTWRITEBYTECODE=1
while IFS='=' read -r package version; do
  actual="$(dpkg-query -W -f='${Version}' "$package")"
  test "$actual" = "$version" || { echo "Toolchain package mismatch: $package" >&2; exit 1; }
done < "$gateway/tools/windows/toolchain.lock"
mkdir -p "$build" "$out"
test -z "$(find "$build" -mindepth 1 -maxdepth 1 -print -quit)" || { echo "Build directory must be empty" >&2; exit 1; }
version="$(python3 -c 'import sys,xml.etree.ElementTree as e;print(e.parse(sys.argv[1]).getroot().attrib["version"])' "$gateway/../res/config.xml")"
artifact="$out/VibeLight-Gateway-v$version-x64.exe"
test ! -e "$artifact" || { echo "Refusing to overwrite artifact" >&2; exit 1; }
python3 "$gateway/tools/windows/verify_sources.py" --sources "$sources"
python3 "$gateway/tools/windows/prepare_build_tools.py" "$archives" "$build/tools"
tools="$build/tools"
crypto="$build/openssl-prefix"
export PYTHONPATH="$tools/python" PATH="$tools/bin:$PATH"
mkdir "$build/openssl"
(cd "$build/openssl" && perl "$sources/openssl/Configure" mingw64 \
  --cross-compile-prefix=x86_64-w64-mingw32- --prefix="$crypto" --libdir=lib \
  -D_WIN32_WINNT=0x0A00 no-shared no-module no-apps no-tests)
make -C "$build/openssl" -j"$jobs" build_libs
make -C "$build/openssl" install_sw
prefix="$build/prefix"
davbuild="$build/dav1d"
python3 -m mesonbuild.mesonmain setup "$davbuild" "$tools/dav1d-1.5.1" \
  --cross-file="$tools/dav1d-1.5.1/package/crossfiles/x86_64-w64-mingw32.meson" \
  --prefix="$prefix" --libdir=lib --buildtype=release --default-library=static \
  -Denable_asm=false -Denable_tools=false -Denable_tests=false
python3 -m mesonbuild.mesonmain compile -C "$davbuild" -j"$jobs"
python3 -m mesonbuild.mesonmain install -C "$davbuild"
cmake -S "$gateway/tools/windows" -B "$build/gateway" -G "Unix Makefiles" \
  -DCMAKE_TOOLCHAIN_FILE="$gateway/tools/windows/mingw-x64.cmake" -DCMAKE_BUILD_TYPE=Release \
  -DBUILD_TESTING=OFF -DVIBELIGHT_WINDOWS_SOURCES="$sources" \
  -DOPENSSL_ROOT_DIR="$crypto" -DOPENSSL_USE_STATIC_LIBS=TRUE \
  -DOPENSSL_INCLUDE_DIR="$crypto/include" -DOPENSSL_CRYPTO_LIBRARY="$crypto/lib/libcrypto.a" \
  -DOPENSSL_SSL_LIBRARY="$crypto/lib/libssl.a" \
  -DLIB_EAY:FILEPATH="$crypto/lib/libcrypto.a" -DSSL_EAY:FILEPATH="$crypto/lib/libssl.a" \
  -DDAV1D_INCLUDE_DIR="$prefix/include" -DDAV1D_LIBRARY="$prefix/lib/libdav1d.a" \
  -DCMAKE_FIND_USE_PACKAGE_REGISTRY=OFF -DCMAKE_FIND_USE_SYSTEM_PACKAGE_REGISTRY=OFF
cmake --build "$build/gateway" --target vibelight_gateway -j"$jobs"
python3 "$gateway/tools/windows/verify_sources.py" --sources "$sources"
install -m0755 "$build/gateway/bin/vibelight_gateway.exe" "$artifact"
echo "Windows x64 gateway built; runtime not executed."
