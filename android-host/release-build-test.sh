#!/usr/bin/env bash
# Hermetic packaging contract: simulate Gradle and SDK tools without handling a real signing key.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/repo/android-host/core" "$tmp/repo/android-host/app/build/outputs/apk/"{release,debug} "$tmp/bin" "$tmp/sdk/build-tools/34.0.0" "$tmp/out"
cp "$ROOT/build-apk.sh" "$tmp/repo/android-host/"
export PATH="$tmp/bin:$PATH" ANDROID_SDK_ROOT="$tmp/sdk" CALLS="$tmp/calls"
export VIBELIGHT_ANDROID_KEY_DIR="$tmp/private"
export EXPECTED_VERSION=5.0.2
cat >"$tmp/bin/gradle" <<'MOCK'
#!/usr/bin/env bash
set -eu
echo "$*" >> "$CALLS"
case "$1" in
  assembleRelease) printf 'unsigned' > app/build/outputs/apk/release/app-release-unsigned.apk ;;
  assembleDebug) printf 'debug' > app/build/outputs/apk/debug/app-debug.apk ;;
  test) ;;
  *) exit 1 ;;
esac
MOCK
cat >"$tmp/sdk/build-tools/34.0.0/apksigner" <<'MOCK'
#!/usr/bin/env bash
set -eu
echo "$1" >> "$CALLS"
if [[ "$1" == sign ]]; then
  [[ "$*" == *"--ks-pass file:"* && "$*" == *"--key-pass file:"* ]]
  while [[ "$1" != --out ]]; do shift; done
  printf 'signed' > "$2"
elif [[ "$1" == verify ]]; then
  [[ "${FAIL_VERIFY:-0}" == 0 ]] || exit 1
  echo "Signer #1 certificate SHA-256 digest: $(printf 'certificate' | sha256sum | cut -d' ' -f1)"
else
  exit 1
fi
MOCK
cat >"$tmp/sdk/build-tools/34.0.0/zipalign" <<'MOCK'
#!/usr/bin/env bash
echo zipalign >> "$CALLS"
MOCK
cat >"$tmp/sdk/build-tools/34.0.0/aapt" <<'MOCK'
#!/usr/bin/env bash
echo "package: name='com.vibelight.host' versionCode='50002' versionName='$EXPECTED_VERSION'"
MOCK
cat >"$tmp/bin/keytool" <<'MOCK'
#!/usr/bin/env bash
printf 'certificate'
MOCK
chmod +x "$tmp/bin/"* "$tmp/sdk/build-tools/34.0.0/"*
build() { "$tmp/repo/android-host/build-apk.sh" "$tmp/out" 5.0.2 "$@"; }
expect_failure() { if "$@" >/dev/null 2>&1; then echo "Expected failure: $*" >&2; exit 1; fi; }

# A release must not build with no or insecure signing material.
expect_failure build
[[ ! -e "$CALLS" ]]
mkdir -m 700 "$VIBELIGHT_ANDROID_KEY_DIR"
printf 'synthetic' > "$VIBELIGHT_ANDROID_KEY_DIR/release.p12"
printf 'synthetic' > "$VIBELIGHT_ANDROID_KEY_DIR/storepass"
chmod 644 "$VIBELIGHT_ANDROID_KEY_DIR/"*
expect_failure build
[[ ! -e "$CALLS" ]]
chmod 600 "$VIBELIGHT_ANDROID_KEY_DIR/"*

# Fail closed on an invalid signature or mismatched package version, leaving no release artifact.
FAIL_VERIFY=1 expect_failure build
[[ -z "$(ls -A "$tmp/out")" ]]
EXPECTED_VERSION=0.0.0 expect_failure build
[[ -z "$(ls -A "$tmp/out")" ]]
build
artifact="$tmp/out/VibeLight-Android-Host-v5.0.2.apk"
[[ "$(cat "$artifact")" == signed ]]
grep -q '^assembleRelease ' "$CALLS"
grep -q '^sign$' "$CALLS"
grep -q '^verify$' "$CALLS"
grep -q '^zipalign$' "$CALLS"
expect_failure build
[[ "$(cat "$artifact")" == signed ]]

# Debug remains available, but can never replace the release APK.
# A previously built unsigned APK can be signed in a network-isolated container
# without mounting the private key into the Gradle build environment.
rm "$artifact"
: > "$CALLS"
build --sign-only
[[ "$(cat "$artifact")" == signed ]]
! grep -Eq 'assembleRelease|^test ' "$CALLS"
build --debug
[[ "$(cat "$tmp/out/VibeLight-Android-Host-v5.0.2-debug.apk")" == debug ]]
[[ "$(cat "$artifact")" == signed ]]
echo 'release-build-test: PASS'
