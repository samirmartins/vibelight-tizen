# VibeLight Android Host 5.0.2

VibeLight Android Host is part of VibeLight Tizen, distributed under GNU GPL
version 3. The source and build instructions are available at
https://github.com/samirmartins/vibelight-tizen. The full project license is
reproduced verbatim in GPL-3.0.txt.

## Android runtime dependencies

The following direct dependencies and license declarations were verified against
the Maven POMs for the exact versions used by the Android build:

| Maven coordinates | Project | Declared license |
|---|---|---|
| androidx.core:core-ktx:1.13.1 | AndroidX Core | Apache-2.0 |
| androidx.appcompat:appcompat:1.7.0 | AndroidX AppCompat | Apache-2.0 |
| com.google.android.material:material:1.12.0 | Material Components for Android | Apache-2.0 |
| io.github.webrtc-sdk:android:144.7559.15 | WebRTC Android SDK | BSD-3-Clause |

AndroidX: https://developer.android.com/jetpack/androidx

Material Components: https://github.com/material-components/material-components-android

The bundled Kotlin runtime and AndroidX dependencies also use Apache-2.0.
The exact cached POMs for Kotlin stdlib 1.9.25, coroutines core-jvm and android
1.6.4, and representative AndroidX runtime modules declare Apache-2.0.
See Apache-2.0.txt for the full license; see the upstream projects and original
Maven metadata for their respective copyright notices.

Kotlin: https://github.com/JetBrains/kotlin

Kotlin coroutines: https://github.com/Kotlin/kotlinx.coroutines

## WebRTC

The official Android SDK 144.7559.15 release identifies WebRTC source commit
30d5e63ae91da483e06577b5c35ee91cc5e5c3db:
https://github.com/webrtc-sdk/android/releases/tag/v144.7559.15

WebRTC-LICENSE.txt and WebRTC-PATENTS.txt are reproduced verbatim from that
source revision. The original authors are credited in the license.

WebRTC-release-NOTICE.md is the verbatim generated third-party notice from the
official WebRTC build release m144.7559.15, archive webrtc.tar.gz, member
webrtc/NOTICE:
https://github.com/webrtc-sdk/webrtc-build/releases/tag/m144.7559.15

The archive's VERSIONS file confirms the same WebRTC version and source commit.
Its generated notice SHA-256 is
bb8a8a3c8c9898f79fa537d71273a10d700ba6f1205d81d3c9c525dfcd3ec93e.
The release archive contains an AAR variant whose Java and native payload
hashes differ from the Maven Android AAR. This upstream release notice is
therefore included as supplementary attribution, not a verified exact
third-party inventory for the Maven artifact. The Maven AAR and its classes
JAR do not contain a standalone native third-party notice; a complete
variant-specific notice could not be verified.
