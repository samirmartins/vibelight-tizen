# VibeLight Tizen v5.0.2

## Highlights

- **Unified Normal `.wgt` (WASM + WebRTC):** single Tizen package without `use.game.mode`, preserving the frozen WASM gameplay source contract of v5.0.1 while bundling the v0.1.2 WebRTC client engine (ES2018 / Chromium 69) with zero-cost lazy isolation.
- **Unified PC discovery, dual-sync pairing and Library badge:** parallel WASM (`47989`) + WebRTC (`8000`, found by scanning the local network) discovery, one card for an explicitly associated PC in Hosts (`WASM`, `WebRTC`, `WASM · WebRTC`, `Android · WebRTC`), and a compact `WASM`/`WebRTC` badge in the Library header across all 4 layouts and 4 themes.
- **Centered TV launcher icon & custom-domain guide QR:** recentered the Prism symbol in `res/icon.png` (`dx = 0.0 px`) and updated the bundled guide QR to `https://vibelight.samirmartins.com.br/`.
- **WebRTC PC Gateway (Windows `.exe` + Linux `.AppImage`):** 4 VibeLight themes (`Prism`, `Emerald`, `Midnight`, `Classic`), Prism icon, signaling port preference, logs folder shortcut, 2–4 MiB UDP media buffers, Linux QoS/process policy parity, and dead `resume-v1` removal.
- **Android Host `.apk` (Android 10+, no root):** native Kotlin host speaking the Gateway v1 protocol with the `"Android Screen"` card, launchable apps with simple filtering, 4 themes, and EN / PT-BR / ES strings.


## Candidate reliability updates

- WebRTC video, mouse and keyboard capture, D-pad and touch selection, stream menu, shortcuts, typed text, opt-in statistics
  and local diagnosis history use the same application surface without calling the WASM stream path.
- A selected WebRTC host returns to its Library after Settings or a stream; hidden/replaced menus release old connections and
  stale replies cannot change the current host.
- Discovery publishes results during the fast eight-second sweep, then tries remaining/slow targets within an additional
  eight-second budget. Cancellation prevents late card changes. Unproven same-address host records remain separate; explicit
  paired PC associations provide a single dual-transport card.
- Android admits at most the configured number of sockets including handshakes, expires unfinished pairing and serializes
  media teardown. Unsupported video/audio/bitrate requests are refused before streaming; compatible session adjustments are
  disclosed, and an app launch failure offers Android Screen instead of claiming a successful launch.
- Artwork work is concentrated on the visible Library and adjacent cards. Retained encoded thumbnails have a 32 MiB budget
  without reducing the existing dimensions or hero artwork.
- The Windows offline dependency recipe and Linux AppImage dependency checks are reproducible locally. The Android release APK
  is signed with a stable release key; a previously installed debug build uses a different signature and must be uninstalled
  (its local pairing/setting data will not migrate automatically).

This is a release candidate, not a claim of measured performance on every Samsung TV, Android device, Windows version or
Linux distribution. WebRTC signaling uses the established trusted local-network protocol; do not expose the gateway to the
Internet or untrusted networks. No signaling-protocol or authentication-architecture migration is included.
