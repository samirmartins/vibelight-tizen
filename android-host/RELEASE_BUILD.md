# Android host APK signing

The standard build command now produces a release APK, not a debug APK.
Development builds remain available with the explicit `--debug` option, and
use a separate filename ending in `-debug.apk`. Neither mode overwrites an
existing installer.

## Release identity

Keep an encrypted PKCS#12 signing key (`release.p12`, alias
`vibelight-android`) and its password file (`storepass`) in a private,
owner-only directory outside the repository. The directory must have mode
0700 and both files mode 0600. Do not put these files or their contents in Git,
build logs, command-line passwords, CI secrets, or a synced source directory.
Keep a verified, independently protected backup of both files before relying
on the key. Preserve the same identity for future releases.

The previously distributed debug APK has a different signing identity. Android
will not update it in place with a release-signed APK under the same package
name. Removing the debug installation erases its local app data, including
pairing information; do this only after deciding to migrate. Future
release-signed updates can use the same package and key.

## Build and verify

The pinned local SDK recipe uses JDK 17, Gradle 8.9, Android SDK 34 and build
tools 34.0.0. For a native local installation of those tools:

```sh
export ANDROID_SDK_ROOT=/path/to/android-sdk
export VIBELIGHT_ANDROID_KEY_DIR=/path/to/private-keys
android-host/build-apk.sh /path/to/output 5.0.2
# Development only:
android-host/build-apk.sh /path/to/output 5.0.2 --debug
```

For the release build, prefer isolating Gradle from the signing identity. Build
the unsigned APK with the existing Android SDK container and Gradle dependency
cache; mount no signing assets. Run the core tests with the separate
`android-host/core/test.sh` tool and its Node-enabled test image.

```sh
cd android-host
gradle assembleRelease --no-daemon --offline
cd ..
```

The Gradle command above runs inside the build environment. Then run the
packaging script in a dedicated environment with network disabled, with the
repository mounted read-only, the private signing directory mounted read-only,
and the output directory writable. Set `VIBELIGHT_ANDROID_KEY_DIR` to the
mounted signing directory:

```sh
android-host/build-apk.sh /path/to/output 5.0.2 --sign-only
```

The signing step signs the unsigned release artifact using Android SDK
`apksigner`, checks the resulting APK against the intended public signing
certificate, verifies ZIP alignment, and checks the package name and version
before atomically publishing. It never uses the developer debug credential as
a fallback. Use the same key for future releases; signing identity is not the
same as byte-for-byte reproducibility.

The hermetic `android-host/release-build-test.sh` packaging contract covers
missing/insecure signing material, failed verification, version mismatch,
release/debug separation, signing-only isolation, and existing-file protection.
It does not replace a real SDK build and signature verification or physical
Android device validation.
