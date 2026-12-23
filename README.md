# ESP32-C3 LoRa

Two ordinary ESP32-C3 boards exchange short packets at 2.4 GHz using their built-in Wi-Fi radio.
The boards synthesize the chirps, receive raw I/Q samples and decode messages themselves.
There is no external LoRa transceiver. Use the terminal for raw frames or LoRaPhone for encrypted conversations.

The experimental modem uses eight-byte SF6 frames. Chat runs point to point. Private device
queries and control commands can use up to two C3 repeaters. This link uses its own radio protocol.
It cannot join Meshtastic or LoRaWAN networks.

## LoRaPhone

[Open the app](https://misaelzapata.github.io/esp32c3-lora/) · [Install C3 firmware](https://misaelzapata.github.io/esp32c3-lora/flash.html) · [Try a simulated conversation](https://misaelzapata.github.io/esp32c3-lora/?demo=1)

Prepare two C3 boards, give one to each endpoint, choose opposite sides A and B, and share a new room code privately. Messages use AES-256-GCM in the client. Each text is a [Meshtastic Data](https://github.com/meshtastic/protobufs/blob/master/meshtastic/mesh.proto) payload with [TEXT_MESSAGE_APP](https://github.com/meshtastic/protobufs/blob/master/meshtastic/portnums.proto) and up to 233 bytes of UTF-8. The C3 firmware stores the last 512 opaque frames in RAM after the client enables reception. The board must remain powered. No Wi-Fi connection is needed between the two radios.

- [Setup guide in English](loraphone/README.en.md) · [Guía de vinculación en español](loraphone/README.md) · [Physical radio test results](docs/loraphone-hardware.md)
- [Expo and React Native for Android](mobile/README.md#english) with USB host, private QR pairing and encrypted local history. The [WebView version](android/README.md) shares the same application ID. The [iPhone client](ios/README.md) uses an [ESP32-S3 USB MIDI adapter](adapter/README.md).
- [Node.js terminal client](cli/README.md) for an encrypted conversation with one C3 on a computer and another at the far end.
- [Web flasher](flash-src/README.md) with a backup and checks before writing. Flashing a board replaces the existing application. Use dedicated boards.
- On a computer with two C3s, install the Python dependencies below and run `python -m tools.bridge`. Open the printed URL in two tabs and choose a different endpoint in each. The bridge handles encrypted envelopes in memory. Use only a trusted network for an explicitly bound LAN address.

The web, Android, iPhone and terminal clients share the same text format. A bridge cannot join a Meshtastic network using this modem.

## Private devices

[Open Devices](https://misaelzapata.github.io/esp32c3-lora/devices.html) · [Install and configure a new C3](https://misaelzapata.github.io/esp32c3-lora/flash.html?next=devices) · [English guide](docs/devices.md) · [Guía en español](docs/dispositivos.md)

Use a C3 as a USB controller and a second powered C3 beside a relay, dry contact, ADC input,
SHT31, AHT20 or BH1750. One endpoint handles one function. Set its pins and polarity in the
browser, save your private owner backup and use **Consultar** to verify the result.
For an active-high light module, choose **Relé o sensor → Relé → GPIO 3 → Alto**.
Check the [low-voltage wiring guide](docs/device-io.md) first.

- A local list contains only devices set up or imported in that client. The owner can grant
  four independent read or relay-control permissions and revoke them over radio.
- The controller tries direct communication first. On a radio timeout it retries the same
  encrypted request through up to two repeaters. Routing metadata and radio activity are visible.
- [Protocol and test coverage](docs/device-protocol.md) explain the limits of privacy, retries,
  local key storage, the C host and the simulated sensors and repeaters.

## Reproduce the two-board test

Use two ESP32-C3 boards with native USB Serial/JTAG, a data cable for each and Python 3.10 or newer.
The bench used revision 0.4 with 4 MB flash. The supplied images require a C3 revision supported by
ESP-IDF 6.2 and at least 2 MB flash. Check local radio rules and keep the tests short. RF output,
spectral compliance and range have not been characterized.

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements.txt esptool
```

[Ready-to-flash images](loraphone/firmware/) · [SHA-256 sums](firmware/SHA256SUMS)

For a board already using the ESP-IDF single factory app partition at 0x10000,
back up the original firmware and write only the application. Set PORT for each device.

```sh
PORT=/dev/ttyACM0
python -m esptool --chip esp32c3 --port "$PORT" write-flash 0x10000 loraphone/firmware/esp_sdr.bin
```

For a **blank board**, install the bootloader, partition table and application together.
Do not use this layout on a device using secure boot, encrypted flash or an existing custom layout.

```sh
python -m esptool --chip esp32c3 --port "$PORT" write-flash --flash-mode dio --flash-freq 80m --flash-size 2MB \
  0x0 loraphone/firmware/bootloader.bin 0x8000 loraphone/firmware/partition-table.bin \
  0x10000 loraphone/firmware/esp_sdr.bin
```

Close other serial programs and run the following from the project root.

```sh
python -m tools.peer ping --text 'Hola C3!'
python -m tools.peer check --rounds 10
python -m tools.bench
```

The CLI selects exactly two native USB devices and checks their firmware. If necessary, append
`--port /dev/ttyACM0 --port /dev/ttyACM1`. The random challenge goes to the sender alone.
The receiver must decode two complete matching copies before reporting a message.
For a ping it changes roles and generates the echo itself.

## Measured on two C3 boards

| Test | Result | What the figure measures |
| --- | ---: | --- |
| SF6 at 2441.4 MHz | 40/40 | Random eight-byte messages, both directions and both chirp polarities |
| SF6 edge cases | 8/8 | Zeros, all ones, alternating bits and binary control bytes |
| SF6 echo | 12/12 | Both directions, 407–428 ms for a round trip including USB |
| Optional SF5 at 2472 and 2479 MHz | 80/80 | 20 receive snapshots per frequency and direction, nine matching bytes each |

[SF6 log](docs/sf6-bench.txt) · [SF5 log](docs/sf5-bench.txt) · [Optional SF5 tests](tests/sf5/)

Each SF6 message used 32 repeated frames per leg. SF5 used short bursts of 2,600 scheduled frames,
with one missed transmit slot across four bursts. These totals describe repeated messages and
receive windows. They cannot estimate single-packet reliability. Silence, mismatched polarity,
cancellation and malformed input were checked separately. The SF5 format follows the ESP32-S3
test from [esp32-bare-lora](https://github.com/offcats/esp32-bare-lora). The physical endpoints
here were both C3 boards.

## Inside the modem

- The transmit path generates SF6 at 812.5 kHz. Each 42.25-symbol frame uses 13,312 I/Q samples
  at 4 MS/s and takes 3,328 µs of a 4,000 µs slot. A phase table in internal RAM and linear frequency
  ramps keep the synthesizer out of the memory banks owned by the DAC.
- A receiver uses a preamble to schedule a later 2 ms capture. It downconverts a 16 MS/s recording
  to 2 MS/s, aligns on two reference chirps and decodes 22 interleaved, error-corrected symbols.
- The fixed channel uses sync words 0x34 for raw frames, 0x45 for a ping, 0x56 for its echo
  and 0x67 for device traffic. An enabled chat inbox echoes pings. A configured endpoint
  replies to authenticated requests. A repeater forwards device packets within the hop limit.
- The raw terminal commands carry **unencrypted bytes**. Use non-sensitive test data.

## Build and test

Python integration tests need a C11 compiler, OpenSSL development headers and Node.js 22+.
See the [firmware host](tests/device-host/README.md) and [browser integration](tests/device-integration/README.md) for dependencies and test boundaries.

```sh
python -m unittest -v
node --test loraphone/tests/*.test.js tests/phone-radio/*.test.mjs
npm ci --prefix qr-src
npm --prefix qr-src run check
npm test --prefix qr-src
npm ci --prefix mobile
npm test --prefix mobile
npm ci --prefix cli
npm test --prefix cli
npm ci --prefix flash-src
npm test --prefix flash-src
# With global Playwright and Chrome
NODE_PATH="$(npm root -g)" npm --prefix flash-src run test:browser
NODE_PATH="$(npm root -g)" node tests/device-integration/browser.cjs
NODE_PATH="$(npm root -g)" node mobile/tests/engine.cjs
NODE_PATH="$(npm root -g)" node tests/phone-unplug/expo.cjs --strict
# Enter an ESP-IDF 6.2 shell with the esp32c3 tools installed, then run
tools/build.sh
tools/build.sh --sf5
```

The build uses a pinned [ESP-SDR](https://github.com/ESPARGOS/esp-sdr) snapshot and its ESP-DSP
submodule inside `build/`. Set `ESP_SDR` to an existing checkout with both revisions if desired.
The source checkout stays untouched. The two application images appear in
`build/esp-sdr/build/` and `build/esp-sdr-sf5/build/` respectively. A fresh build embeds its own
revision and time. The [SF5 test guide](tests/sf5/README.md) includes the portable waveform tests.

See the [radio simulation](tests/phone-radio/README.md) for the limits of the loss model and the [USB interruption tests](tests/phone-unplug/README.md) for the simulated Android cases. The [Expo build instructions](mobile/README.md#english) cover the standalone Android APK.

## Credits and license

GPL-3.0, see [LICENSE](LICENSE). Derived from the C3 port in
[ChiplessLRS](https://github.com/misaelzapata/ChiplessLRS) and the original
[XIAO ESP32-S3 project](https://github.com/HoarderSam/ChiplessLRS). The playback sequence
was informed by [ESP32-DATV](https://github.com/SP8ESA/ESP32-DATV).
The board-to-board modem and tests were adapted for the ESP32-C3 in December 2026.
