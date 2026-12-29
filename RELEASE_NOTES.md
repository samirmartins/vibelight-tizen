# VibeLight Tizen v5.0.2

## What's new

- Mirror your Android screen or launch selected apps from the TV. Connect a controller directly to the phone.
- Keep the Normal app for PC streaming and install the Android Game Mode app alongside it with independent pairings.
- Identify WASM and WebRTC sessions from the Library badge. WASM remains the default for PC. The PC WebRTC gateway is source-only for this preview.
- The Android sender requests low-delay playback and advertises capture sizes across rotations to compatible TVs. Actual latency depends on the hardware and network.
- Review video buffering in the local WebRTC diagnosis. On the phone, enable send-delay measurements for the active session.

## Downloads

- `VibeLight-v5.0.2-samirmartins.wgt` — update the Normal TV app for PC streaming over WASM.
- `VibeLight-Android-Kit-v5.0.2.zip` — install the APK on Android 10+ and the phone-badge Game Mode WGT on a Samsung TV from 2022 or later. Both TV apps can coexist and pair independently.

## Installation

Follow the [installation guide](INSTALLATION.md). Extract the Android kit before installing its two components. Update each app in place to retain its data. On older compatible TVs, use the Normal app for Android mirroring.
