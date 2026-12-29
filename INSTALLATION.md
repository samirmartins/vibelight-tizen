# Install and update VibeLight Tizen

VibeLight Tizen requires Tizen 5.5 or newer. The TV and the device used for installation must be on the same network.

This is the Markdown installation reference. The illustrated guide is online in
[English](https://vibelight.samirmartins.com.br/?lang=en#install),
[Português (Brasil)](https://vibelight.samirmartins.com.br/pt-br/?lang=pt-br#install)
and [Español](https://vibelight.samirmartins.com.br/es/?lang=es#install).
It covers [v5.0.1](https://github.com/samirmartins/vibelight-tizen/releases/tag/v5.0.1).
The WebRTC instructions below apply to the v5.0.2 preview.

## Apps2Samsung (recommended)

1. Download a `.wgt` from the [latest release](https://github.com/samirmartins/vibelight-tizen/releases/latest).
2. On the TV, open **Apps / App Settings**, enter `12345`, enable **Developer Mode**, enter the installer device's IP address and restart the TV. Menu details vary by model.
3. Download [Apps2Samsung](https://github.com/Apps2Samsung/Apps2Samsung/releases/latest), open it, and select the TV or enter its IP address.
4. Select your downloaded `.wgt` and follow the signing/installation prompts. The option's name varies by Apps2Samsung version. Sign in to Samsung if requested.

Starting in v5.0.0, VibeLight ships a single release package (`VibeLight-v5.0.1-samirmartins.wgt` for the current release).
The separate ForceGM variant has been discontinued. For the lowest latency, turn off the TV's
[picture processing](TV-PICTURE-SETTINGS.md) or enable Game Mode directly on the TV.

The in-app **Ultra-low video latency** setting (called **Game Mode** in v4.0.2)
controls the decoder and defaults to **OFF**. It can be unstable on some TVs/system
versions (a compatibility warning is shown on Tizen 9.0+); leave it off on the
previously tested Tizen 9 configuration.

### Updates

Updates from previous Normal or ForceGM releases share the same application identity. Updates preserve settings
and pairing only when the author certificate remains compatible and the installer
does not uninstall the app. Reuse your Apps2Samsung signing profile and existing
author certificate. Review automatic recovery after a certificate/install error:
it may remove the app and its data. Check the installer's messages before
proceeding; a clean reinstall requires pairing again.

## Tizen Studio (alternative)

If Apps2Samsung fails:

1. Install Tizen Studio with the **TV Extensions** and **Samsung Certificate Extension**.
2. Connect the TV in **Device Manager**, choose **Permit to install applications**, and create a Samsung certificate profile containing the TV's DUID.
3. Import the downloaded WGT through **File > Import > Tizen > Tizen Project**.
4. Repackage/sign with that profile, then run it on the TV. For an update, import
   the existing author certificate instead of creating a replacement.

The downloaded WGT must be repackaged and signed for the TV; installing it unchanged may fail. See Samsung's [Tizen Studio instructions](https://developer.samsung.com/smarttv/develop/faq/tizen-studio.html).

## After installing

All three paths use the same TV app. Under **PCs**, choose **Find PCs** or
**Add Host**. Keep the TV and the host on the same LAN.

### WASM on PC

1. Open [VibeShine](https://github.com/Nonary/VibeShine) or
   [Sunshine](https://app.lizardbyte.dev/Sunshine/) on the PC.
2. Select the PC on the TV. If the PC offers both transports, select **WASM (Default)**.
3. Enter the PIN shown on the TV in the host's web interface, then choose a game in
   the TV library. See the [illustrated PIN guide](https://vibelight.samirmartins.com.br/#pair-pin).

### v5.0.2 preview packages

- `VibeLight-v5.0.2-samirmartins.wgt` — update the Normal TV app for PC streaming over WASM.
- `VibeLight-Android-Kit-v5.0.2.zip` — install the APK on Android 10+ and the phone-badge Game Mode WGT on a Samsung TV from 2022 or later. Both TV apps can coexist and pair independently.

### WebRTC on PC

1. For developers testing a local build, open the VibeLight Gateway on the PC. Windows and Linux installers are outside the preview packages.
2. Follow the gateway's setup to connect it to the PC's VibeShine or Sunshine
   instance and select **Pair a TV**.
3. Select the gateway on the TV and choose **WebRTC** or **Both** when offered.
   Compare the code and approve the TV in the gateway. If discovery is unavailable,
   use the address shown in the gateway.
4. Open the library. On a dual PC, **Open via WebRTC** in the PC menu opens the
   WebRTC library. Its header badge identifies the active transport.

### WebRTC on Android

1. Install and open the VibeLight Host APK on an Android 10 or newer phone.
2. Open **TVs and settings** and select **Pair a TV**. In the TV app, choose the
   phone under **Find PCs**, or type the address shown on the phone under **Add Host**.
3. Compare the pairing code on both screens and approve it on the phone. Choose
   the phone on the TV to open its library.
4. Pick the apps to expose under **Apps**. In **Home**, turn on the host and
   grant screen capture when you are ready to stream. On the TV, select
   **Android screen** or an allowed app.

Check your installed version against the [release notes](RELEASE_NOTES.md). Building from source uses the separate
[local compilation and packaging guide](build-tools/README.md#local-compilation-and-packaging).
