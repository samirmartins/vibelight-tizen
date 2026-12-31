# Install and update VibeLight Tizen

VibeLight Tizen requires Tizen 5.5 or newer. The TV and the device used for installation must be on the same network.

This is the Markdown installation reference. The illustrated guide is online in
[English](https://vibelight.samirmartins.com.br/?lang=en#install),
[Português (Brasil)](https://vibelight.samirmartins.com.br/pt-br/?lang=pt-br#install)
and [Español](https://vibelight.samirmartins.com.br/es/?lang=es#install).
It covers [v5.0.3](https://github.com/samirmartins/vibelight-tizen/releases/tag/v5.0.3).

## Apps2Samsung (recommended)

1. Download and open [Apps2Samsung](https://github.com/Apps2Samsung/Apps2Samsung/releases/latest).
2. On the TV, open **Apps / App Settings**, enter `12345`, enable **Developer Mode**, enter the installer device's IP address and restart the TV. Menu details vary by model.
3. Select your TV in Apps2Samsung or enter its IP address.
4. Search for **VibeLight Tizen by samirmartins** in the catalog and follow the installation prompts. Sign in to Samsung if requested.

Alternatively, [download the latest WGT](https://github.com/samirmartins/vibelight-tizen/releases/latest) and install it manually through Apps2Samsung.

**Current installation package:** `VibeLight-v5.0.3-samirmartins.wgt`

For the lowest latency, disable [picture processing](TV-PICTURE-SETTINGS.md) or enable Game Mode on your TV. If audio is delayed, select Standard sound mode and disable Adaptive Sound and Auto Volume while streaming.

The in-app **Ultra-low video latency** setting controls the video decoder and defaults to **OFF**. It is unavailable on Tizen 5.5 and may cause instability on some TVs, particularly on Tizen 9.0+.

### Updates

When updating VibeLight, reuse your existing signing profile and avoid uninstalling the app to help preserve your settings and pairings.

## Tizen Studio (alternative)

If Apps2Samsung fails:

1. Install Tizen Studio with the **TV Extensions** and **Samsung Certificate Extension**.
2. Connect the TV in **Device Manager**, choose **Permit to install applications**, and create a Samsung certificate profile containing the TV's DUID.
3. Import the downloaded WGT through **File > Import > Tizen > Tizen Project**.
4. Repackage/sign with that profile, then run it on the TV. For an update, import
   the existing author certificate instead of creating a replacement.

The downloaded WGT must be repackaged and signed for the TV; installing it unchanged may fail. See Samsung's [Tizen Studio instructions](https://developer.samsung.com/smarttv/develop/faq/tizen-studio.html).

## After installing

Connect your TV and PC to the same network. Open **Devices** to discover your PC automatically or select **Add device** to enter its IP address manually.

### WASM on PC

1. Open [VibeShine](https://github.com/Nonary/VibeShine) or
   [Sunshine](https://app.lizardbyte.dev/Sunshine/) on the PC.
2. Select the PC on the TV. If the PC offers both transports, select **WASM (Default)**.
3. Enter the PIN shown on the TV in the host's web interface, then choose a game in
   the TV library. See the [illustrated PIN guide](https://vibelight.samirmartins.com.br/#pair-pin).

### WebRTC on PC (experimental)

1. Build and run the VibeLight Gateway on your PC. The gateway is currently available as source code only.
2. Follow the gateway's setup to connect it to the PC's VibeShine or Sunshine
   instance and select **Pair a TV**.
3. Select the gateway on the TV and choose **WebRTC** or **Both** when offered.
   Compare the code and approve the TV in the gateway. If discovery is unavailable,
   use the address shown in the gateway.
4. Open the library. On a dual PC, **Open via WebRTC** in the PC menu opens the
   WebRTC library. Its header badge identifies the active transport.

[Release notes](RELEASE_NOTES.md) · [Build from source](build-tools/README.md#local-compilation-and-packaging)
