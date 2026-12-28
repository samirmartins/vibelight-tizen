# VibeLight gateway core

Moonlight sessions, enrollment, signaling, compressed media, input and Windows tray/service sources, taken from the frozen
`26fbbbe` prototype (see `UPSTREAM.json` and `DEPENDENCIES.json`). No old executable, DLL, private
state or signing input is reused.

- **Configuration:** real resolution, FPS, bitrate, range, host audio and SOPS; absent fields keep defaults, unknown or
  overflowing values fail (`MoonlightStreamConfiguration.cpp`, `SunshineLaunchQuery.cpp`).
- **Video:** H.264 4K High and HEVC/AV1 Main10 HDR; dav1d validates AV1 sequence headers and failed HDR validation stops media.
- **Input:** mapping/tuning, keyboard, relative mouse, scroll, rumble and release; `video.refreshRateX100` accepts 2000–24000.
- **Recovery:** `resumeOnly` needs the same running app and never launches or cancels another (`client contract`).
- **Network:** dual-stack listener on port 8000; `--manage --port=8123` saves another port for launches and startup.
- **Host data:** Moonlight supplies `connection-status`, NVHTTP serverinfo supplies `gateway-status.hostMac`; the TV sends
  Wake-on-LAN itself. LAN WebSocket enrollment is separate from the pinned HTTPS link to VibeShine.

Checks: `python3 -B tools/windows/verify_sources.py --vendored-only` and the standalone Linux CMake/CTest suite.
See [BUILD.md](BUILD.md) for verified offline Windows builds, Linux packaging and regression commands. The Windows EXE can
be cross-compiled and linked, but service,
DPAPI/ACL, HTTPS pinning, pairing and media still need Windows and TV acceptance.

`Dependencies` · `Upstream` · `Notices`
