# VibeLight Tizen v5.0.1

## What's new

- **Independent Library layouts and Color palettes (16 combinations):** mix and match any of the 4 layouts (**Split**, **Grid**, **Showcase**, **Carousel**) with any of the 4 palettes (**Prism**, **Emerald**, **Midnight**, **Classic**) from the new 2-column **Appearance** picker in the header or *Settings → General & about → Preferences* (**Library layout** and **Colors**), with live preview and full rollback on Back.
- **New default appearance (`Split + Prism`):** new installations and *Restore defaults* open directly in **Split + Prism**, while users upgrading from v5.0.0 keep their previous layout and color automatically.
- **720p viewport fix for Split layout:** compacted the left spotlight sidebar on 720p screens so all four action buttons (including **Profile**) stay visible without clipping.
- **Classic palette support across all layouts:** added safe fallback tokens so Split, Showcase and Carousel render cleanly under the Classic palette while keeping `Grid + Classic` faithful to v4.0.8.
- **Unchanged streaming & gameplay core:** native WASM, video/audio pipelines, frame pacing, gamepad publication and diagnostics contracts remain untouched.

## Download

- **`VibeLight-v5.0.1-samirmartins.wgt`:** single release build for Samsung TVs (Tizen 5.5+). For the lowest latency, turn off the TV's [picture processing](https://github.com/samirmartins/vibelight-tizen/blob/master/TV-PICTURE-SETTINGS.md) or enable Game Mode on the TV.

## Installation

Download the `.wgt` file below and follow the
[visual installation guide](https://vibelight.samirmartins.com.br/#install)
or the [Installation Guide](https://github.com/samirmartins/vibelight-tizen/blob/master/INSTALLATION.md).
