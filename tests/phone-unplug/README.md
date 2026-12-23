# Phone USB loss scenarios

Browser tests for what the phone does when the C3 link breaks. They load the real
protocol files in Chrome and replace only the Android `LoRaDroid` bridge and the
C3 firmware with a simulation (`c3.js`). No board, serial port, adb or network is used.

| File | Subject |
| --- | --- |
| `c3.js` | Simulated `LoRaDroid` bridge (failure codes from `RadioProtocol.Failure`) and firmware command loop with a 512-frame inbox |
| `harness.cjs` | Fake HTTPS origin, test room, process restart, case runner |
| `apk.cjs` | WebView chat: `loraphone/index.html` and `app.js` |
| `expo.cjs` | Expo protocol engine: `mobile/native/engine.js`, with a `LoRaUI` stub |

```sh
NODE_PATH=$(npm root -g) node tests/phone-unplug/apk.cjs
NODE_PATH=$(npm root -g) node tests/phone-unplug/expo.cjs --only=replug
```

Every case states the desired behaviour. `PASS` means the code meets it, `GAP`
means it does not, followed by the observed state. `--strict` exits non-zero on
any gap; `VERBOSE=1` prints the state of passing cases too.

Simulation controls, from a case: `c3.unplug()`, `c3.plug(keepGrant)`,
`c3.mute = n` (drop the next n firmware replies), `c3.say(line)` (unsolicited
line), `c3.writeTimeouts = n` (`usb_write_timeout` replies), `c3.deliver(text)`
(encrypt a message from B into the inbox).
