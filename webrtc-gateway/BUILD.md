# Gateway builds and local acceptance

Build and package only from an isolated checkout and private build directories.
No TV-native code or settings are required by the standalone gateway entrypoints.

## Windows x64

The build uses the locked source graph in `tools/windows/sources.lock.json` and
the SHA-256 checked Meson, Ninja and dav1d archives from
`tools/windows/build-tools.lock.json`. The five checked-in vendor trees are
verified against `DEPENDENCIES.json`, retaining original upstream provenance
and recording the inherited checkout adaptations separately.

Use Python 3.12 to prepare the **public** dependencies into a new cache, or
reuse an already verified cache. This explicit acquisition step is the only
step that needs the dependency network; the build itself never fetches them.

```sh
python3 -B tools/windows/acquire_sources.py /path/to/new-cache
python3 -B tools/windows/verify_sources.py --sources /path/to/new-cache/sources
docker build -t vibelight-windows-build -f tools/windows/Dockerfile tools/windows
```

The image uses a fixed Ubuntu base digest and the package versions declared in
`toolchain.lock`. Retain the selected local image for rebuilding: the moving
distribution archive may not retain every locked package indefinitely.
The build checks the installed package versions, rather than substituting newer
versions silently. In the example below, run from the **repository root**
(the parent of `webrtc-gateway`). Create an empty build directory and a separate
artifact directory first.

```sh
docker run --rm --network none --user "$(id -u):$(id -g)" \
  -v "$PWD:/src:ro" \
  -v /path/to/new-cache/sources:/sources:ro \
  -v /path/to/new-cache/tool-archives:/archives:ro \
  -v /path/to/empty-build:/build \
  -v /path/to/artifacts:/out \
  -e VIBELIGHT_WINDOWS_SOURCES=/sources \
  -e VIBELIGHT_WINDOWS_TOOL_ARCHIVES=/archives \
  -e VIBELIGHT_BUILD_DIR=/build/windows \
  -e VIBELIGHT_ARTIFACT_DIR=/out \
  vibelight-windows-build bash /src/webrtc-gateway/tools/windows/build_inside.sh
```

OpenSSL and dav1d are compiled from verified sources and the remaining
dependency graph is built statically by CMake. The build uses the TV widget's
product version, the public repository for the opt-in release check, a fixed
source-date epoch, and a PE linker timestamp disabled. It refuses to overwrite
a previous executable. The executable embeds the third-party license texts.
Verify the final artifact with `file`, `objdump -p` (only Windows system DLLs
are expected), and `sha256sum`. Native Windows service, DPAPI/ACL, UI,
Sunshine and hardware/TV gameplay acceptance are separate from cross-compilation.

## Linux x86_64 AppImage

Build on a supported older baseline (the existing `tools/linux/Dockerfile.host`
Ubuntu 22.04 image) rather than compiling on a newer distribution and
assuming its newer ABI is present elsewhere. Example from the repository root:

```sh
docker build -t vibelight-linux-build -f webrtc-gateway/tools/linux/Dockerfile.host webrtc-gateway/tools/linux
docker run --rm --user "$(id -u):$(id -g)" \
  -v "$PWD:/src:ro" -v /path/to/build:/build \
  -v /path/to/artifacts:/out -v /path/to/appimage-tools:/appimage-tools \
  -e BUILD_DIR=/build/linux -e APPIMAGE_TOOLS_DIR=/appimage-tools \
  vibelight-linux-build bash /src/webrtc-gateway/packaging/linux/build-appimage.sh /out 5.0.2
```

The packaging helper verifies pinned AppImage tooling hashes and refuses to
overwrite an existing artifact or AppDir. With the two verified tools cached,
the same command can use `--network none`. AppRun provides the shipped
Moonlight, dav1d and pugixml libraries; the binary must not carry an absolute
build RUNPATH. GTK 3, libcurl, OpenSSL 3, the C++ runtime, glibc and their
transitive runtime dependencies are intentionally supplied by the destination
distribution. Mixing a bundled older OpenSSL with a newer system libcurl is
unsafe. This is not a promise of compatibility with every Linux distribution,
architecture, headless installation or desktop. Use
`packaging/linux/check-appdir.sh <extracted AppDir>` to validate the actual
loader and relocations on each target. If FUSE is not available, use the
AppImage runtime's `--appimage-extract-and-run` behavior.

## Native regression tests

Run the standalone Linux CMake build with `Debug` and CTest to keep assertions
active. Add `-DVIBELIGHT_RTC_TEST_SOURCES=/path/to/verified/sources` for the
native RTP retransmission case. Run a separate configure with
`-DVIBELIGHT_BUILD_LINUX_HOST=OFF -DVIBELIGHT_RTC_LOOPBACK_TEST=ON` and the same
verified sources for the five opt-in RTC loopback tests. The loopback runner
does not establish physical display, encoding or network performance.

```sh
python3 -B tests/test_build_recipes.py
python3 -B tests/test_appimage_build.py
```

Set `VIBELIGHT_TEST_APPDIR` for the latter to validate the actual extracted
image. Packaging, software loopbacks and simulated displays do not prove that
physical gameplay has zero regression.
