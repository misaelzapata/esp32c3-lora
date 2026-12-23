# LoRaPhone USB MIDI adapter for ESP32-S3

An optional ESP32-S3 presents one USB MIDI 1.0 input and one output named **LoRaPhone**. An iPhone application using Core MIDI can send framed text commands to the S3. The S3 filters them and drives a separate ESP32-C3 running this repository's [peer modem](../firmware/src/lora_peer.h). The C3 does the radio work. A second C3 is needed at the far end.

**Verification so far** covers the host protocol tests, a successful ESP32-S3 build and inspection of the descriptors linked into the ELF. No S3 board, iPhone USB enumeration, power budget, physical UART or end-to-end radio exchange through this adapter has been tested. The development USB IDs are the Espressif example pair 303A:4008. A shipping product needs appropriate IDs and hardware validation.

## Wiring

Use a board with native USB and both UART pins free, such as the [ESP32-S3-DevKitC-1 v1.0](https://docs.espressif.com/projects/esp-dev-kits/en/latest/esp32s3/esp32-s3-devkitc-1/user_guide_v1.0.html). The separate [ESP32-S3-USB-OTG evaluation board](https://docs.espressif.com/projects/esp-dev-kits/en/latest/esp32s3/esp32-s3-usb-otg/user_guide.html) already uses pins 17 and 18 for USB switching and power control, so this pin assignment is unsuitable for it.

With power removed, connect three short wires. The UART uses 2,000,000 baud, 8 data bits, no parity, one stop bit and no flow control.

| ESP32-S3 | ESP32-C3 |
| --- | --- |
| GPIO17 TX, UART1 | GPIO20 RX, UART0 |
| GPIO18 RX, UART1 | GPIO21 TX, UART0 |
| GND | GND |

Use [3.3 V logic](https://docs.espressif.com/projects/esp-faq/en/latest/hardware-related/hardware-design.html). Leave both boards' supply pins separate and keep 5 V off the GPIOs. Check that no other USB-to-UART bridge drives either RX pin. Power the C3 separately through its normal USB input. Connect the phone in USB host mode to the S3's **native USB** port with a data cable or compatible host adapter. The native S3 USB port uses GPIO19 and GPIO20. A powered USB hub may be necessary.

Close other C3 clients. Its firmware can return `ERR busy` for five seconds after a USB operation. Wait for the lease to expire before querying the adapter.

## Private devices / Dispositivos privados

For the iPhone devices screen in LoRaPhone 0.2.0, update the S3 adapter as well as both C3s. An earlier adapter can pass chat traffic while dropping device queries. Set up each C3 in the browser over its own USB port. Select **Mando y mensajes** for the C3 wired to the S3. Choose **Relé o sensor** for the remote board and **Repetidor** for any optional forwarding board. In the app, import the private device code and connect via USB MIDI.

Para usar **Dispositivos** en el iPhone, actualizá la S3 y las dos C3. Un adaptador anterior puede seguir pasando mensajes sin reconocer las consultas de dispositivos. Configurá cada C3 desde el navegador por su propio USB. En la C3 conectada a la S3 elegí **Mando y mensajes**. En la remota elegí **Relé o sensor**. Si necesitás extender el alcance, configurá otra C3 como **Repetidor**. Importá el código privado del equipo en la app y conectá por USB MIDI.

## Build and test

Run these commands at the repository root. The parser tests need only a C11 compiler.

```sh
mkdir -p build/adapter
cc -std=c11 -Wall -Wextra -Werror -pedantic -Iadapter/main \
    adapter/main/protocol.c adapter/tests/protocol_test.c -o build/adapter/protocol-test
build/adapter/protocol-test
```

The firmware build uses ESP-IDF 6.2 with the Xtensa toolchain and Component Manager. The lockfile selects esp_tinyusb 2.4.0 and TinyUSB 0.21.0~6. A first build downloads those dependencies. The descriptor test uses pyelftools in the IDF Python environment.

```sh
. "$HOME/esp/esp-idf/export.sh"
idf.py -C adapter -B "$PWD/build/adapter/idf" \
    -D SDKCONFIG="$PWD/build/adapter/sdkconfig" -D IDF_TARGET=esp32s3 build
python adapter/tests/descriptors.py
```

The output is in `build/adapter/idf/`. Building and checking the ELF never opens a device. To install on a dedicated S3, first verify the board, back up its firmware and set `S3_PORT` to its programming port.

```sh
idf.py -C adapter -B "$PWD/build/adapter/idf" -p "${S3_PORT:?select the S3 programming port}" flash
```

The S3 firmware replaces the USB device interface with MIDI. The board's boot mode may be needed for later programming. Keep the separate C3 on the [C3 firmware](../README.md).

## Protocol

Use cable 0. At the Core MIDI boundary send one SysEx message, `F0 7D 4C 50` followed by 0 to 96 printable ASCII bytes and `F7`. Omit line endings. The bridge accepts only these commands and appends one LF on the UART.

| Payload | Behavior |
| --- | --- |
| empty | Send one LF to cancel the C3's current command |
| `LORA?` | Request the peer capability line |
| `LORAINBOX?` | Enable the C3 RAM inbox and automatic ping echo until reboot |
| `LORAPULL 00000000` | Read the oldest retained frame. Use the returned eight lowercase hex digits as the next cursor |
| `LORAECHO 1000 0` | Listen for a ping and echo it. Duration is a decimal integer from 1 to 1200 ms without leading zeros |
| `LORAPING 0123456789abcdef 0` | Ping with exactly 16 hex digits and listen for the reply |
| `ND?` | Ask the attached C3 which role it has |
| `NDQ 0 <frame>` | Request a direct exchange with a private device |
| `NDQ 2 <frame>` | Allow a retry via up to two forwarders |

The device frame is exactly 84 lowercase hex digits encoding 42 bytes. Use single spaces. A query or reply has 90 ASCII characters and occupies 32 four-byte USB MIDI events. The adapter accepts no board configuration or secret import commands.

`ND?` returns `ND 1 gateway`, `ND 1 output`, `ND 1 forwarder` or `ND 1 unconfigured`. Only a gateway can perform an exchange. A device reply is `NDR <hops> <frame>` with a single hop digit from 0 through 2. The host must validate the encrypted reply before showing a value. Allow up to 25 seconds per query. `NDTIMEOUT` or `ERR node` gives no confirmation of the device state. Read the state before repeating a control action.

The handshake bytes for `LORA?` are `F0 7D 4C 50 4C 4F 52 41 3F F7`. Cancellation is `F0 7D 4C 50 F7`. Wait for one operation to finish before starting another. A new command can interrupt an active C3 operation. A USB disconnect drops pending adapter data. An already started C3 operation can run to its own deadline.

Inbox-capable firmware answers `LORAINBOX 1`. Each pull returns `LORABUF <8 lowercase hex sequence> <16 lowercase hex frame>` or `LORANONE` after an empty listen window of about 400 ms. These reads preserve the 512-frame volatile log. A sequence gap means frames have been overwritten. Power loss or reset empties the log. A phone that cuts power to its USB accessory cannot keep that accessory running. The C3 needs a continuing power source to retain its inbox.

Each permitted C3 response becomes a separate SysEx message with the same envelope. The parser checks the exact capability `LORA 1 SF6 812500 2441400 8`, `LORAREADY`, `LORADATA` plus 16 hex digits, `LORAEND` plus four counters, `TXFIXEND` with up to 32 copies and 13312 samples, and specific modem errors. The host must check the full reply sequence as in [tools/peer.py](../tools/peer.py). It must handle timeouts because malformed frames, unrelated lines and MIDI fragments separated by 250 ms or more are dropped. A blocked USB reply is abandoned after 50 ms.

The [ESP USB device stack](https://docs.espressif.com/projects/esp-usb/en/latest/esp32s3/usb_device.html) handles enumeration. The [USB MIDI 1.0 specification](https://www.usb.org/sites/default/files/midi10.pdf) defines the four-byte USB events used inside the bridge. Those event headers are omitted from the Core MIDI SysEx data.
