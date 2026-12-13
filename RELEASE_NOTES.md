# VibeLight Tizen v5.0.2

## Highlights

- **Unified Normal `.wgt` (WASM + WebRTC):** single Tizen package without `use.game.mode`, keeping the WASM gameplay path 100% frozen and identical to v5.0.1 while bundling the v0.1.2 WebRTC client engine (ES2018 / Chromium 69) with zero-cost lazy isolation.
- **Unified PC discovery, dual-sync pairing and Library badge:** parallel WASM (`47989`) + WebRTC (`8000`, found by scanning the local network) discovery, 1 card per PC in Hosts (`WASM`, `WebRTC`, `WASM · WebRTC`, `Android · WebRTC`), and a compact `WASM`/`WebRTC` badge in the Library header across all 4 layouts and 4 themes.
- **Centered TV launcher icon & custom-domain guide QR:** recentered the Prism symbol in `res/icon.png` (`dx = 0.0 px`) and updated the bundled guide QR to `https://vibelight.samirmartins.com.br/`.
- **WebRTC PC Gateway (Windows `.exe` + Linux `.AppImage`):** 4 VibeLight themes (`Prism`, `Emerald`, `Midnight`, `Classic`), Prism icon, signaling port preference, logs folder shortcut, 2–4 MiB UDP media buffers, Linux QoS/process policy parity, and dead `resume-v1` removal.
- **Android Host `.apk` (Android 10+, no root):** native Kotlin host speaking the Gateway v1 protocol with the `"Android Screen"` card, launchable apps with simple filtering, 4 themes, and EN / PT-BR / ES strings.
