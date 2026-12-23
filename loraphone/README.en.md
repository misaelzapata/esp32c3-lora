# LoRaPhone · Connect two C3 boards

[Español](README.md) · [Open LoRaPhone](https://misaelzapata.github.io/esp32c3-lora/) · [Prepare a C3](https://misaelzapata.github.io/esp32c3-lora/flash.html) · [Try a demo without radios](https://misaelzapata.github.io/esp32c3-lora/?demo=1)

**To control a light or read a sensor**, open [Devices](https://misaelzapata.github.io/esp32c3-lora/devices.html) and follow the [relay, sensor, permissions and repeater guide](../docs/devices.md). Chat requires both boards in **Mando y mensajes** mode, the default for new LoRaPhone installations.

You need **two ESP32-C3 boards**, one at each end. Pick a client for A and another for B. You can mix phones, browsers and terminals. Once the boards and clients are ready, the direct link works without Wi-Fi or mobile data. This guide quotes the Spanish labels you will see on screen.

```mermaid
flowchart LR
    A["Client A"] <-->|USB| RA["C3 A"]
    RA -->|Encrypted text over SF6 radio| RB["C3 B"]
    RB -.->|Echo of each fragment| RA
    RB <-->|USB| B["Client B"]
```

The diagram shows a message from A to B. The roles reverse when B replies. On iPhone, an S3 connects the phone's USB port to the C3's UART.

## 1. Prepare both C3 boards while online

Use dedicated boards with Espressif native USB `303a:1001` and 2, 4, 8 or 16 MB of flash. **Installing LoRaPhone replaces the application on the board.** The native apps require a separate firmware installation.

1. On a computer, open [LoRaPhone](https://misaelzapata.github.io/esp32c3-lora/) over HTTPS in a browser with Web Serial or WebUSB. Select **Preparar C3** and wait for **Firmware verificado**. Use the SF6 messaging firmware. SF5 is a separate test.
2. Close any serial monitors and other programs using the port. Connect one C3 with a data cable. Select **Elegir placa USB** and choose the Espressif port. The installer resets the board to inspect it.
3. Follow the option offered by the installer and check the confirmation box before writing.
   - For **Actualización de aplicación**, select **Preparar copia de la aplicación** → **Descargar respaldo · 1 MiB**. Keep the file and its SHA-256 digest private. This backs up only the application at `0x10000`. Select **Actualizar aplicación**.
   - For **Instalación inicial**, select **Instalar en placa vacía** if the target regions are empty. The installer writes the application, partition table and bootloader.
4. Keep the page open and the cable connected until you see **Instalación verificada**. Reconnect USB if prompted. Unplug the first board, select **Preparar otra placa** and repeat for the second board.

If the installer detects protections, an incompatible revision or a different partition table, use another compatible board. See the [installer and restore guide](../flash-src/README.md). Both the installer and firmware downloads require a connection.

## 2. Pick a client for each end

Run the commands from the repository root. The native app packages are built locally.

| Client | Prepare | Connect after joining the room |
| --- | --- | --- |
| [Web](https://misaelzapata.github.io/esp32c3-lora/?usb=1) | Use HTTPS with Web Serial or WebUSB. **Lista sin Wi-Fi** confirms that the interface and USB modules are available offline. | Select **Conectar C3 por USB**, choose your local C3 and grant access. |
| [Android 8 or later](../android/README.md) | Use a phone with USB Host and an up-to-date WebView. With JDK 17 and the SDK listed in the guide, run `android/build.sh debug` and install `build/LoRaPhone-debug.apk`. | Connect the C3's native USB port using a data cable and OTG adapter if needed. Tap **Conectar C3 por USB** and grant permission. |
| [iPhone with iOS 16 or later](../ios/README.md) | On a Mac with Xcode, XcodeGen and Node.js 22 or later, run `ios/build.sh prepare`. Open `ios/LoRaPhone.xcodeproj`, choose your signing team and use **Run** on your iPhone. | Prepare the S3 adapter below. Connect its native USB port to the iPhone and tap **Conectar por USB MIDI**. |
| [Terminal](../cli/README.md) | Use Node.js 22 or later and npm. Connect the local C3 and follow the commands in section 3. | The terminal opens the selected port after room code entry. Check `/estado` for status and use `/salir` to exit. |

**iPhone adapter.** This app requires an [ESP32-S3 with USB MIDI firmware](../adapter/README.md). The app does not support a direct USB-C cable from the iPhone to the C3. With both boards powered off, follow the [wiring diagram](../adapter/README.md#wiring). Connect S3 TX17 to C3 RX20, S3 RX18 to C3 TX21 and GND to GND. Use 3.3 V logic, keep the supply pins separate and power the C3 through its own USB input. If another client was using that port, close it and wait five seconds. Physical testing of the adapter and iPhone is still pending.

## 3. Create one room and compare fingerprints

In the app or browser, choose **A** at one end and **B** at the other. The client sets the side. Both C3 boards use the same firmware.

1. On A, select **Vincular sala** → **Crear código de sala** → **Copiar**. Save the complete code privately and share it with B over a private channel. Select **Ya lo guardé** to activate the room on A. If you closed the dialog early, select **Ya tengo un código** on A and use your saved copy. If you did not save one, start over.
2. On B, select **Ya tengo un código**, paste the same case-sensitive code and select **Usar código**.
3. Open **Sala** at both ends and compare **all 16 characters** of the fingerprint. The header shows only the first four. If the fingerprints differ, check the code before sending.

### Using a terminal at either end

Install dependencies once and list the local ports.

```sh
npm ci --prefix cli
node cli/chat.js --list
```

Replace `PORT` with the exact C3 path on each computer. Run only the line for that endpoint.

| Action | Command |
| --- | --- |
| Create the room once on A | `node cli/chat.js --port PORT --side A --new` |
| Join on A with an existing code | `node cli/chat.js --port PORT --side A` |
| Join on B with the same code | `node cli/chat.js --port PORT --side B` |

With `--new`, save the code and press Enter to hide it. To rejoin, omit `--new` and paste the code at the hidden prompt. Keep it out of command arguments and chat. Compare the fingerprint shown by `/estado` with the one at the other end.

## 4. Check both directions

Connect each board as listed in the table. In direct USB mode, the connection status describes only your local C3. Send “Hello B”, check that B displays the text and reply “Received” from B. Verify that A displays the reply. Once both clients are ready, repeat with Wi-Fi and mobile data off.

| Sender status | Meaning |
| --- | --- |
| **Enviando** | Fragment progress. The estimate uses about 0.45 s per part and can increase with retries. |
| **Enviado sin confirmar** on direct USB or **Enviado** in the terminal | The other C3 echoed every fragment. It can do this even when the receiving app is closed. |
| **Entregado** on the bridge | The bridge read the fragments received by the second C3 over USB and verified that they reconstruct the same encrypted message. |
| **Sin confirmar** | The transfer could not be verified. Check the chat before selecting **Volver a editar**. The transport tries each fragment up to three times. Resending a failed message requires manual action. |

No sender status proves that the receiving client decrypted the message or that a person read it. If you get echoes without text, check sides A and B, both full fingerprints and receiver power.

## 5. Receive with the screen locked and recover the connection

- The status **Escuchando con la C3 A** (or **Escuchando con la C3 B**) means the client enabled standalone reception. The terminal shows **buzón activo**. Keep the C3 powered. A phone that cuts USB power when locked can turn the board off.
- RAM holds the last **512 eight-byte frames**. That fits nine complete maximum-length messages before retries or other traffic. New frames overwrite the oldest ones. Resetting or powering off the C3 clears the inbox.
- If you only see **USB directo · C3 A conectada** or its B equivalent, keep the app open and the screen on. Update the firmware to enable the inbox.
- Wait for sends to finish before locking. Reopen the app to retrieve pending messages. The native app tries to reconnect if it retained the room and permission. If you selected **Desconectar**, lost permission or the browser asks for a board, select **Reconectar** or the connect button and grant access again. A new terminal session may display earlier messages still held by the board.
- To change sides, select **Desconectar**. To change rooms, finish pending sends and disconnect the direct C3 first. Select **Sala** → **Olvidar sala** → **Quitar clave del dispositivo**. This removes the local key and drafts. You need the original code to rejoin. If you lost it and need to pair another device, set up a new room on both ends.

## Privacy, format and other modes

The code contains the room key. Anyone with it can decrypt messages for that room. Keep it out of screenshots, logs and links. The app cannot display the code again after the dialog closes. When Web Crypto and IndexedDB are available, the app stores a [non-extractable key](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/importKey) and its fingerprint. If you see **Clave temporal**, enter the code again after reloading. Decrypted text stays in session memory without permanent local history or background notifications.

Each message holds **1 to 233 UTF-8 bytes**. Emoji and accented letters can use multiple bytes. Version 2 uses `meshtastic.Data` with `TEXT_MESSAGE_APP`. The client can also read older messages of up to 160 bytes. The point-to-point radio uses a custom protocol at 2.4 GHz. It does not join Meshtastic or LoRaWAN networks.

Each client uses the same random 32-byte room key and [AES-256-GCM](https://developer.mozilla.org/en-US/docs/Web/API/AesGcmParams) with a random 12-byte IV, a 16-byte tag and three authenticated bytes for version and direction. Clients discard messages that fail authentication.

- **Local bridge**. Connect both C3 boards to one computer. Install the [Python dependencies](../README.md#reproduce-the-two-board-test) and run `python -m tools.bridge`. Open the complete printed link in two tabs and select A and B. The default accepts local connections only. For another computer or phone, use `--bind PRIVATE_IP` with the host computer's LAN address and keep the network available. Use HTTP only on a trusted network. Keep the access link private.
- The bridge stores encrypted history in memory, separate from the local key. It can see direction, timing and message length. The `box` field contains the version, IV, ciphertext and tag in unpadded base64url. Anyone with bridge access can retrieve that encrypted history.
- **Demo**. [Try both sides without boards](https://misaelzapata.github.io/esp32c3-lora/?demo=1). Reloading clears the simulated conversation.

## Evidence and tests

In the [test with two physical C3 boards](../docs/loraphone-hardware.md), two JavaScript clients on one computer authenticated messages with 12/12 fragments in each direction in 6.09 and 6.27 s. A 233-byte text used 55/55 fragments in 24.90 s. With client B closed and its board still powered, the client recovered 13/13 fragments after reconnecting. B used the inbox firmware and A used a compatible development build.

These measurements cover that bench setup. Physical validation of phones, the S3 adapter, the CLI and the web installer is pending. The tests did not measure range or compliance with transmission limits.

From the repository root, `node --test loraphone/tests/*.test.js` runs the client tests with synthetic data and no USB access. With CLI dependencies installed, run `npm test --prefix cli` to test simulated terminals. When changing interface or transport files cached for offline use, increment the `CACHE` version in [sw.js](sw.js).
