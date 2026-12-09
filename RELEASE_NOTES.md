# VibeLight Tizen v5.0.0

## What's new

- **Four configurable visual themes and console-style Library layouts:** choose **Midnight** (default, horizontal cover rail with infinite wrap + cinematic hero showcase), **Emerald** (2-panel split dashboard with pinned header), **Prism** (centered horizontal square carousel with infinite wrap and borderless bottom dock), or **Classic** (last in the list, preserving the v4.0.8 grid).
- **Live theme preview & persistence:** switch from the header selector or *Settings → General and about → Preferences → Theme*; pressing Back reverts cleanly without losing the focused game, and *Restore defaults* returns to Midnight.
- **New Lunar Titanium visual identity:** redesigned TV launcher icon with the `VIBELIGHT` wordmark plus adaptive header mark and startup splash accents that follow the active theme.
- **Complete themed UI:** the in-game menu, stream startup panel, controller mapping editor, profile popup, diagnostics, privacy notices, snackbars, tooltips and dialogs all follow the active theme (while leaving Classic, the hardware video plane and the 9-line performance overlay untouched).
- **Snappy D-pad navigation:** eliminated focus layout reflows, heavy blur repaints, redundant scrolling and synchronous hero-artwork decode stalls when moving quickly between games.
- **Single package release:** the separate ForceGM variant has been discontinued starting in v5.0.0; one `.wgt` updates seamlessly over earlier Normal or ForceGM installations.
- **System Information & Tizen 9.0+ warning:** *System Information* now shows `VibeLight v5.0.0` without a variant suffix, and enabling *Ultra-low video latency* shows the Compatibility Warning on Tizen 9.0 and newer.
- **Unchanged streaming & gameplay core:** native WASM, video/audio pipelines, frame pacing, gamepad publication and diagnostics contracts remain untouched.

## Download

- **`VibeLight-v5.0.0-samirmartins.wgt`:** single release build for Samsung TVs (Tizen 5.5+). For the lowest latency, turn off the TV's [picture processing](https://github.com/samirmartins/vibelight-tizen/blob/master/TV-PICTURE-SETTINGS.md) or enable Game Mode on the TV.

## Installation

Download the `.wgt` file below and follow the
[visual installation guide](https://samirmartins.github.io/vibelight-tizen/#install)
or the [Installation Guide](https://github.com/samirmartins/vibelight-tizen/blob/master/INSTALLATION.md).
