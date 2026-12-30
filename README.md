<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/vibelight-readme-logo.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/images/vibelight-readme-logo-light.png">
    <img src="docs/images/vibelight-readme-logo-light.png" alt="VibeLight Tizen logo" width="260">
  </picture>
  <p>
    <a href="https://github.com/samirmartins/vibelight-tizen/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/samirmartins/vibelight-tizen/ci.yml?label=tests" alt="Tests"></a>
    <img src="https://img.shields.io/badge/coverage-95.2%25-brightgreen" alt="Coverage 95.2%">
    <a href="https://github.com/samirmartins/vibelight-tizen/releases/latest"><img src="https://img.shields.io/github/v/release/samirmartins/vibelight-tizen" alt="Latest release"></a>
    <img src="https://img.shields.io/badge/Tizen-5.5%2B-blue" alt="Tizen 5.5+">
    <a href="LICENSE"><img src="https://img.shields.io/github/license/samirmartins/vibelight-tizen" alt="License"></a>
  </p>
</div>

**VibeLight-Tizen** is an independently maintained, vibe-coded **fork of [Moonlight Tizen](https://github.com/brightcraft/moonlight-tizen)** for Samsung Smart TVs.

Stream PC games through [VibeShine](https://github.com/Nonary/VibeShine) (recommended), [Sunshine](https://app.lizardbyte.dev/Sunshine/) or NVIDIA GameStream. The goal: keep improving VibeLight on Tizen OS toward a **console-like experience**, with **smoother gameplay and low latency**, without sacrificing image quality.

---

## Start here

Install VibeLight on a Samsung TV with **Tizen 5.5+** and put your streaming
device on the same network.

1. [Download the WGT](https://github.com/samirmartins/vibelight-tizen/releases/latest).
   For the lowest latency, turn off the TV's
   [picture processing](TV-PICTURE-SETTINGS.md) or turn on Game Mode on the TV.
2. [Install VibeLight on the TV](INSTALLATION.md). Preserve the signing profile when
   updating; uninstalling can remove pairing and preferences.
3. [WASM on PC](INSTALLATION.md#wasm-on-pc) connects directly to VibeShine or Sunshine.
   The v5.0.2 preview also supports [WebRTC on PC](INSTALLATION.md#webrtc-on-pc) through the
   Windows or Linux gateway and [WebRTC on Android](INSTALLATION.md#webrtc-on-android)
   for the phone's screen and selected apps.

## v5.0.2 preview packages

- `VibeLight-v5.0.2-samirmartins.wgt` — update the Normal TV app for PC streaming over WASM.
- `VibeLight-Android-Kit-v5.0.2.zip` — install the APK on Android 10+ and the phone-badge Game Mode WGT on a Samsung TV from 2022 or later. Both TV apps can coexist and pair independently.

The PC WebRTC gateway is available in source only for this preview.

## Documentation

**[Visual guide — installation, settings and controls](https://vibelight.samirmartins.com.br/)**

[English](https://vibelight.samirmartins.com.br/?lang=en) · [Português (Brasil)](https://vibelight.samirmartins.com.br/pt-br/?lang=pt-br) · [Español](https://vibelight.samirmartins.com.br/es/?lang=es)

Illustrated setup, controller mapping and searchable answers. Settings →
General & about → Guide and help opens a QR code for your phone and an offline
controls reference on the TV.

**Latest release: [v5.0.1](https://github.com/samirmartins/vibelight-tizen/releases/tag/v5.0.1)** ·
[Changelog](CHANGELOG.md#v501) · [v5.0.2 preview notes](RELEASE_NOTES.md).

## Interface

![VibeLight 5.0.2 preview with fictional games in four library layouts, controller mapping, diagnostics, stream menu, shortcuts, text entry and Wake and Play](docs/images/interface.gif)

Actual VibeLight interface · Fictional games · AI-generated cover artwork<br>
Simulated PCs and session data · [Image credits and licenses](docs/images/ATTRIBUTION.md).

## Features

- **Four visual themes & console-style Library layouts:** **Midnight** (default horizontal rail + hero showcase), **Emerald** (2-panel split dashboard with pinned header), **Prism** (horizontal square carousel + bottom dock) and **Classic** (preserved grid), with live preview, adaptive **Lunar Titanium** branding, and themed in-game menu and stream startup panel.
- **Wake and play:** with the PC off, Play offers to turn it on over the network (Wake-on-LAN, if the PC is set up for it) and starts the game when it answers. Choose Ask, Wake and play, or Try to play anyway in Settings → PCs and library.
- Six settings categories: Picture, Sound, Controls, PCs and library, Diagnosis,
  General and about. English, Brazilian Portuguese and Spanish menus.
- Refresh PC and library checks the PC and updates the game list; Restart app is a separate maintenance action.
- Statistics start only after explicit in-game activation. Hiding the overlay
  keeps recording until that session ends. Every new session starts inactive.
- Only the **last 10 session summaries**, stored **on the TV**, with A/B comparison
  and technical details. **No statistics are uploaded.** Partial coverage is identified.
- Defaults: H.264, 1080p, 60 FPS, 30 Mbps; frame pacing ON, rumble ON, mouse mode OFF.
  The adaptive audio buffer has a default 100 ms ceiling, not fixed 100 ms latency.
- Experimental 120 FPS on TVs that support it.
- Ultra-low video latency may be unstable on some TVs/system versions (a compatibility
  warning is shown on Tizen 9.0+). It remains OFF by default.

## Development and feedback

[Validation and local build notes](build-tools/README.md) ·
[Samsung build instructions](README.Samsung.md) ·
[Contributing](.github/CONTRIBUTING.md) ·
[Report an issue](https://github.com/samirmartins/vibelight-tizen/issues).
For a playback issue, optionally enable Statistics in that game, leave the
session, then read Settings → Diagnosis → Last diagnosis or History. Recording
is local; sharing a redacted screenshot in an issue is a separate, manual choice.
Keep private network details and signing credentials out of screenshots and logs.
Include the version and build from General & about → System information.
To remove one local diagnosis, open its record and choose Delete diagnosis.

## Credits

- **[BrightCraft](https://github.com/brightcraft/moonlight-tizen)** — fork foundation.
- **[ruanformigoni](https://github.com/ruanformigoni/moonlight-tizen)** — initial Web Audio foundation.
- **[Moonlight Game Streaming Project](https://github.com/moonlight-stream)** — core streaming libraries.
- **Earlier upstream work:** [Samsung Developers Forum](https://github.com/SamsungDForum/moonlight-chrome), [KyroFrCode](https://github.com/KyroFrCode/moonlight-chrome-tizen), [OneLiberty](https://github.com/OneLiberty/moonlight-chrome-tizen) and [ToyPoodleGaming](https://github.com/toypoodlegaming/moonlight-chrome-tizen).
- **OpenAI Codex** — development assistance.

And to **every contributor** to those projects.
