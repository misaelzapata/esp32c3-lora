// Apply the USB and offline protocol integration to Expo's generated Android app.
// No private keys, rooms, endpoint identifiers or recordings are bundled.
import { readFileSync, writeFileSync, copyFileSync, mkdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import assert from 'node:assert/strict';
process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const app = 'android/app/src/main';
const pkg = app+'/java/org/loraphone/app/';
const shared = '../'+pkg;
const web = '../loraphone/';
const read = p => readFileSync(p,'utf8');
const config = JSON.parse(read('app.json')).expo;
assert.equal(config.android.package,'org.loraphone.app');
assert.equal(config.version,JSON.parse(read('package.json')).version);
assert.match(config.version,/^\d+\.\d+\.\d+$/);
assert(Number.isSafeInteger(config.android.versionCode) && config.android.versionCode>0);
const write = (p,s) => { mkdirSync(dirname(p),{recursive:true}); if (!existsSync(p) || read(p) !== s) writeFileSync(p,s); };
function insert(p,marker,match,replacement) {
  const data = read(p);
  if (data.includes(marker)) return;
  const next = data.replace(match,replacement);
  assert(next.includes(marker),'Missing insertion point for '+marker);
  write(p,next);
}
assert(existsSync(pkg+'MainApplication.kt'),'Run npx expo prebuild --platform android --no-install first.');
for (const name of ['RadioProtocol.java','UsbBridge.java','CdcPort.java','UsbGrantReceiver.java']) {
  write(pkg+name,read(shared+name));
}
for (const name of ['LoRaEngine.java','LoRaPackage.java']) write(pkg+name,read('native/'+name));
const original = read(shared+'LocalSite.java');
const allow = original.replace('case "app.js",','case "engine.js", "app.js",');
assert(allow.includes('"engine.js"') && allow.includes('"history.js"'));
write(pkg+'LocalSite.java',allow);
// Keep the same origin as 0.3 for IndexedDB. Devices remains a separate offline
// activity and releases USB before returning to the native conversation.
const activity = read(shared+'MainActivity.java').replaceAll('MainActivity','DevicesActivity')
  .replace('web.loadUrl(LocalSite.HOME);','web.loadUrl("https://appassets.androidplatform.net/devices.html");')
  .replace('return !request.isForMainFrame()', 'if (request.isForMainFrame() && "index.html".equals(LocalSite.asset(request.getUrl().toString()))) { finish(); return true; }\n            return !request.isForMainFrame()');
assert(activity.includes('finish(); return true;'));
write(pkg+'DevicesActivity.java',activity);
const assets = app+'/assets/';
for (const name of ['engine.html','engine.js']) write(assets+name,read('native/'+name));
for (const name of ['room.js','history.js','direct.js','serial.js','wire.js','portable.js',
  'devices.css','devices.js','device-crypto.js','device-api.js','mark.svg']) write(assets+name,read(web+name));
for (const name of ['icon-192.png','icon-512.png']) copyFileSync(web+name,assets+name);
write(assets+'devices.html',read(web+'devices.html').replace(/<link rel="manifest"[^>]*>/g,'')
  .replace(' href="./flash.html?next=devices"',''));
write(assets+'qr-license.txt',read('../qr-src/LICENSE-qrcode-generator'));
write(app+'/res/xml/data_extraction_rules.xml',read('../android/app/src/main/res/xml/data_extraction_rules.xml'));
insert(pkg+'MainApplication.kt','add(LoRaPackage())','PackageList(this).packages.apply {',
  'PackageList(this).packages.apply {\n              add(LoRaPackage())');
const manifest = app+'/AndroidManifest.xml';
// Android offers this app only for the native Espressif USB serial/JTAG
// interface. A permission grant is still verified on every connection.
const attach = 'android.hardware.usb.action.USB_DEVICE_ATTACHED';
write(app+'/res/xml/device_filter.xml',
  '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <usb-device vendor-id="12346" product-id="4097" />\n</resources>\n');
insert(manifest,attach, /(<activity android:name="\.MainActivity"[^>]*>)/,
  '$1\n      <intent-filter><action android:name="'+attach+'"/></intent-filter>\n      <meta-data android:name="'+attach+'" android:resource="@xml/device_filter"/>');
insert(manifest,'android.hardware.usb.host','  <application ', '  <uses-feature android:name="android.hardware.usb.host" android:required="true"/>\n  <uses-feature android:name="android.hardware.camera" android:required="false"/>\n  <uses-feature android:name="android.hardware.camera.autofocus" android:required="false"/>\n  <application android:dataExtractionRules="@xml/data_extraction_rules" android:fullBackupContent="false" ');
insert(manifest,'android:name=".UsbGrantReceiver"', '  </application>', '    <receiver android:name=".UsbGrantReceiver" android:exported="false"/>\n    <activity android:name=".DevicesActivity" android:exported="false" android:configChanges="keyboard|keyboardHidden|orientation|screenSize|screenLayout|uiMode" android:windowSoftInputMode="adjustResize"/>\n  </application>');
const gradle = 'android/app/build.gradle';
const nextGradle = read(gradle)
  .replace(/storeFile file\((?:'debug.keystore'|System.getenv\("LORAPHONE_DEBUG_KEY"\) \?: "debug.keystore")\)/,
    'storeFile file(System.getenv("LORAPHONE_DEBUG_KEY") ?: new File(System.getenv("ANDROID_USER_HOME") ?: System.getProperty("user.home") + "/.android", "debug.keystore"))')
  .replace(/versionCode \d+/,'versionCode '+config.android.versionCode)
  .replace(/versionName "[^"]+"/,'versionName "'+config.version+'"');
assert(nextGradle.includes('storeFile file(System.getenv("LORAPHONE_DEBUG_KEY")'));
assert(nextGradle.includes('versionCode '+config.android.versionCode));
assert(nextGradle.includes('versionName "'+config.version+'"'));
write(gradle,nextGradle);
insert('android/app/build.gradle','sourceCompatibility JavaVersion.VERSION_17','    namespace ', '    compileOptions {\n        sourceCompatibility JavaVersion.VERSION_17\n        targetCompatibility JavaVersion.VERSION_17\n    }\n    namespace ');
insert('android/app/build.gradle',"abiFilters 'arm64-v8a'",'    defaultConfig {',"    defaultConfig {\n        ndk { abiFilters 'arm64-v8a', 'armeabi-v7a' }");
write('android/gradle.properties',read('android/gradle.properties').replace('org.gradle.parallel=true','org.gradle.parallel=false'));
console.log('Expo Android staged. Preserved applicationId and Web Crypto origin.');
