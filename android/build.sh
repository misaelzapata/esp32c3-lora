#!/usr/bin/env bash
# Rebuild from the adjacent LoRaPhone client. Never install on a device or use a release key.
set -euo pipefail
cd "$(dirname "$0")"
mode=${1:-debug}
case "$mode" in
  debug) variants=(:app:assembleDebug) ;;
  release) variants=(:app:assembleRelease :app:bundleRelease) ;;
  all) variants=(:app:assembleDebug :app:assembleRelease :app:bundleRelease) ;;
  *) printf 'Usage: ./build.sh [debug|release|all]\n' >&2; exit 2 ;;
esac
if [[ -z "${JAVA_HOME:-}" && -x /usr/libexec/java_home ]]; then
  JAVA_HOME=$(/usr/libexec/java_home -v 17)
  export JAVA_HOME
fi
ANDROID_HOME=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-"$HOME/Library/Android/sdk"}}
if [[ ! -d "$ANDROID_HOME" && -d "$HOME/Android/Sdk" ]]; then ANDROID_HOME="$HOME/Android/Sdk"; fi
export ANDROID_HOME ANDROID_USER_HOME="$PWD/.android-cache"
mkdir -p "$ANDROID_USER_HOME" build/verification ../build
chmod 700 "$ANDROID_USER_HOME"
tools="$ANDROID_HOME/build-tools/37.0.0"
if [[ ! -x "$tools/aapt" || ! -x "$tools/apksigner" ]]; then
  printf 'Set ANDROID_HOME to a local SDK with Build Tools 37.0.0.\n' >&2
  exit 1
fi
flags=(--no-daemon --no-build-cache --console=plain)
if [[ "${GRADLE_OFFLINE:-0}" == 1 ]]; then flags+=(--offline); fi
./gradlew "${flags[@]}" :app:testDebugUnitTest :app:lintDebug "${variants[@]}"

check_phone_assets() {
  local archive=$1 prefix=$2 name
  local files=(index.html style.css app.js link.js room.js setup.js history.js qr.js portable.js direct.js serial.js wire.js
               mark.svg icon-192.png icon-512.png devices.html devices.css devices.js device-api.js device-crypto.js)
  unzip -Z1 "$archive" | grep "^${prefix}assets/" | LC_ALL=C sort >build/verification/assets.txt
  printf "${prefix}assets/%s\n" "${files[@]}" | LC_ALL=C sort | diff -u - build/verification/assets.txt
  for name in "${files[@]}"; do
    cmp "app/build/generated/phone/$name" <(unzip -p "$archive" "${prefix}assets/$name")
    if [[ "$name" != *.html ]]; then cmp "../loraphone/$name" "app/build/generated/phone/$name"; fi
  done
  if grep -Eq 'flash\.html|manifest\.webmanifest' app/build/generated/phone/{index,devices}.html; then
    printf 'Unexpected web-only entry in the native shell.\n' >&2
    exit 1
  fi
  grep -Fq 'href="./devices.html"' app/build/generated/phone/index.html
  grep -Fq 'href="./index.html"' app/build/generated/phone/devices.html
}

publish_local_apk() {
  local apk=$1 target=$2
  check_phone_assets "$apk" ""
  "$tools/aapt" dump permissions "$apk" >build/verification/permissions.txt
  if [[ "$(grep 'uses-permission' build/verification/permissions.txt)" != "uses-permission: name='android.permission.CAMERA'" ]]; then
    printf 'Unexpected Android permission in %s\n' "$apk" >&2
    exit 1
  fi
  "$tools/zipalign" -c 4 "$apk"
  cp "$apk" "../build/$target"
  printf 'Verified ../build/%s\n' "$target"
}

if [[ "$mode" != release ]]; then
  if [[ -f "$ANDROID_USER_HOME/debug.keystore" ]]; then chmod 600 "$ANDROID_USER_HOME/debug.keystore"; fi
  debug=app/build/outputs/apk/debug/app-debug.apk
  "$tools/apksigner" verify --verbose "$debug"
  publish_local_apk "$debug" LoRaPhone-debug.apk
fi
if [[ "$mode" != debug ]]; then
  publish_local_apk app/build/outputs/apk/release/app-release-unsigned.apk LoRaPhone-release-unsigned.apk
  bundle=app/build/outputs/bundle/release/app-release.aab
  check_phone_assets "$bundle" "base/"
  cp "$bundle" ../build/LoRaPhone-release-unsigned.aab
  printf 'Verified ../build/LoRaPhone-release-unsigned.aab\n'
fi
