#!/usr/bin/env bash
# Produce a standalone Android APK with the local test signature. It contains
# the JS bundle and USB host module, so the phone never needs a Metro server.
set -euo pipefail
cd "$(dirname "$0")"
export CI=1 EXPO_NO_TELEMETRY=1
if [[ -z "${JAVA_HOME:-}" && -x /usr/libexec/java_home ]]; then
  JAVA_HOME=$(/usr/libexec/java_home -v 17)
  export JAVA_HOME
fi
ANDROID_HOME=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-"$HOME/Library/Android/sdk"}}
if [[ ! -d "$ANDROID_HOME" && -d "$HOME/Android/Sdk" ]]; then ANDROID_HOME="$HOME/Android/Sdk"; fi
export ANDROID_HOME ANDROID_SDK_ROOT="$ANDROID_HOME"
tools=
for version in 37.0.0 36.0.0; do
  if [[ -x "$ANDROID_HOME/build-tools/$version/apksigner" ]]; then
    tools="$ANDROID_HOME/build-tools/$version"
    break
  fi
done
if [[ -z "$tools" ]]; then
  printf 'Set ANDROID_HOME to the Android SDK with Build Tools 36 or 37.\n' >&2
  exit 1
fi
mkdir -p ../android/.android-cache ../build/mobile
export ANDROID_USER_HOME="$(cd ../android/.android-cache && pwd)"
chmod 700 "$ANDROID_USER_HOME"
# Use the same per-checkout key as android/build.sh. Never sign a distributed
# APK with the example keystore copied by the React Native template.
if [[ -z "${LORAPHONE_DEBUG_KEY:-}" ]]; then
  export LORAPHONE_DEBUG_KEY="$ANDROID_USER_HOME/debug.keystore"
  if [[ ! -f "$LORAPHONE_DEBUG_KEY" ]]; then
    (umask 077
     keytool -genkeypair -keystore "$LORAPHONE_DEBUG_KEY" -alias androiddebugkey \
       -storepass android -keypass android -dname "CN=Android Debug,O=Android,C=US" \
       -keyalg RSA -keysize 2048 -validity 10000)
  fi
fi
if [[ ! -f "$LORAPHONE_DEBUG_KEY" || "$LORAPHONE_DEBUG_KEY" != /* ]]; then
  printf 'LORAPHONE_DEBUG_KEY must point to an existing local Android debug keystore by absolute path.\n' >&2
  exit 1
fi
if [[ ! -x node_modules/.bin/expo || "${INSTALL_DEPS:-0}" == 1 ]]; then
  npm ci --include=dev --no-fund --no-audit
fi
export NODE_ENV=production
if [[ ! -f android/app/src/main/java/org/loraphone/app/MainApplication.kt ]]; then
  ./node_modules/.bin/expo prebuild --platform android --no-install
fi
node scripts/stage.mjs
NODE_ENV=test npm test
flags=(--no-daemon --console=plain "--max-workers=${GRADLE_WORKERS:-3}")
if [[ "${GRADLE_OFFLINE:-0}" == 1 ]]; then flags+=(--offline); fi
(cd android && ./gradlew "${flags[@]}" :app:assembleRelease)
apk=android/app/build/outputs/apk/release/app-release.apk
"$tools/apksigner" verify "$apk"
"$tools/zipalign" -c 4 "$apk"
"$tools/aapt" dump badging "$apk" > ../build/mobile/badging.txt
"$tools/aapt" dump permissions "$apk" > ../build/mobile/permissions.txt
grep -q "^package: name='org.loraphone.app'" ../build/mobile/badging.txt
grep -q "^sdkVersion:'26'" ../build/mobile/badging.txt
grep -q "name='android.permission.CAMERA'" ../build/mobile/permissions.txt
if grep 'uses-permission' ../build/mobile/permissions.txt | grep -Ev "name='(android.permission.(CAMERA|VIBRATE)|org.loraphone.app.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION)'$"; then
  printf 'Unexpected runtime permission in APK.\n' >&2
  exit 1
fi
if [[ -n "${UPGRADE_FROM:-}" ]]; then
  test -f "$UPGRADE_FROM"
  "$tools/apksigner" verify --print-certs "$UPGRADE_FROM" > ../build/mobile/previous-cert.txt
  "$tools/apksigner" verify --print-certs "$apk" > ../build/mobile/current-cert.txt
  cmp ../build/mobile/previous-cert.txt ../build/mobile/current-cert.txt
fi
unzip -Z1 "$apk" > ../build/mobile/entries.txt
grep -qx 'assets/index.android.bundle' ../build/mobile/entries.txt
for name in engine.html engine.js; do
  cmp "native/$name" <(unzip -p "$apk" "assets/$name")
done
for name in room.js history.js serial.js wire.js direct.js portable.js devices.js device-api.js device-crypto.js; do
  cmp "../loraphone/$name" <(unzip -p "$apk" "assets/$name")
done
dest=${LORAPHONE_OUTPUT:-../build/LoRaPhone-Expo.apk}
cp "$apk" "$dest.tmp"
mv "$dest.tmp" "$dest"
head -1 ../build/mobile/badging.txt
printf 'Verified standalone APK with local test signature at %s\n' "$dest"
