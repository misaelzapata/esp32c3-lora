#!/usr/bin/env bash
# Regenerate the Xcode project and both offline documents. No Apple team or personal device.
set -euo pipefail
cd "$(dirname "$0")"
mode=${1:-device}
case "$mode" in
  prepare|device|test|all) ;;
  *) echo 'Usage: ./build.sh [prepare|device|test|all]' >&2; exit 2 ;;
esac
out="$(cd .. && pwd)/build/ios"
mkdir -p "$out"
if [[ ! -f node_modules/esbuild/package.json ]]; then
  npm ci --ignore-scripts --no-audit --no-fund
fi
node Scripts/bundle.mjs
xcodegen generate
if [[ "$mode" != test ]]; then Scripts/project.sh; fi
if [[ "$mode" == prepare ]]; then exit 0; fi

project=(-project LoRaPhone.xcodeproj -scheme LoRaPhone -derivedDataPath "$out/DerivedData")
if [[ "$mode" == device || "$mode" == all ]]; then
  xcodebuild "${project[@]}" -configuration Release -destination 'generic/platform=iOS' \
    CONFIGURATION_BUILD_DIR="$out/iphoneos" CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO \
    CODE_SIGN_IDENTITY= DEVELOPMENT_TEAM= build
  product="$out/iphoneos/LoRaPhone.app"
  cmp Generated/LoRaPhone.html "$product/LoRaPhone.html"
  cmp Generated/Devices.html "$product/Devices.html"
  [[ -f "$product/LoRaPhone" && ! -e "$product/_CodeSignature" && ! -e "$product/embedded.mobileprovision" ]]
  [[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$product/Info.plist")" == org.loraphone.app ]]
  [[ "$(/usr/libexec/PlistBuddy -c 'Print :DTPlatformName' "$product/Info.plist")" == iphoneos ]]
  archive="$out/LoRaPhone-iOS-unsigned.app.zip"
  ditto -c -k --norsrc --keepParent "$product" "$archive"
  unzip -tq "$archive"
  shasum -a 256 "$archive"
fi

if [[ "$mode" == test || "$mode" == all ]]; then
  # Only this run's newly created, disposable simulator may be booted, shut down and removed.
  runtime=${LORAPHONE_SIM_RUNTIME:-com.apple.CoreSimulator.SimRuntime.iOS-26-5}
  device=${LORAPHONE_SIM_DEVICE:-com.apple.CoreSimulator.SimDeviceType.iPhone-16-Pro}
  test_id="$(xcrun simctl create "LoRaPhone Test $$" "$device" "$runtime")"
  [[ "$test_id" =~ ^[0-9a-fA-F-]{36}$ ]]
  drop_test_simulator() {
    xcrun simctl shutdown "$test_id" || true
    xcrun simctl delete "$test_id"
  }
  trap drop_test_simulator EXIT
  xcrun simctl boot "$test_id"
  xcrun simctl bootstatus "$test_id" -b
  # Xcode's Sign to Run Locally enables WebCrypto's simulator Keychain without a certificate.
  xcodebuild test "${project[@]}" -destination "platform=iOS Simulator,id=$test_id" \
    -parallel-testing-enabled NO CODE_SIGN_IDENTITY=- DEVELOPMENT_TEAM=
fi
