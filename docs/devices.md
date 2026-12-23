# LoRaPhone · Connect a light, a sensor or a repeater

[Español](dispositivos.md) · [Install a C3](https://misaelzapata.github.io/esp32c3-lora/flash.html?next=devices) · [Open Devices](https://misaelzapata.github.io/esp32c3-lora/devices.html) · [Wiring and pins](device-io.md)

**A light needs two C3s.** One connects to your computer or phone as a controller. The other stays powered beside the relay module. The controller also supports chat. The relay board runs independently. A third C3 can extend the link.

```mermaid
flowchart LR
    P["Phone or browser"] <-->|USB| G["C3 controller"]
    G <-->|First attempt| D["C3 relay or sensor"]
    G <-.->|If there is no reply| R["C3 repeater"]
    R <-.->|Encrypted packet| D
    D <-->|GPIO or I²C| M["Low-voltage module"]
```

Once the app has loaded, Wi-Fi can stay off. Android uses USB OTG. An iPhone needs the [signed app](../ios/README.md), an [ESP32-S3 USB MIDI adapter](../adapter/README.md) and a powered controller C3. Set up each board on a computer first. The steps use the Spanish labels in the app.

## Set up the boards

1. Connect **one dedicated C3** by USB. Close the serial monitor and chat. Open the [installer](https://misaelzapata.github.io/esp32c3-lora/flash.html?next=devices) in Chrome or Edge on a computer and select its Espressif native USB port. **Installation replaces the current application.**
2. A blank board gets the application, partition table and bootloader. On an existing compatible board, download the app backup before updating. The [installer](../flash-src/README.md) leaves NVS settings in place. Check which role an existing board has before making changes.
3. Wait for **Instalación verificada**. A new C3 starts as **Mando y mensajes**. Set this first board aside and install the same firmware on the second.
4. With the second board connected, open **Dispositivos → Configurar por USB → Conectar C3 por USB**. Disconnect any loads. Choose one role.

| Use | Role | Example |
| --- | --- | --- |
| Test light | Relé o sensor → Relé | Name “Patio”, GPIO 3, active level Alto |
| Door or button | Relé o sensor → Contacto digital | GPIO 3, Bajo, dry contact to GND |
| Analog sensor | Relé o sensor → Entrada analógica | GPIO 3, raw 0 to 4095 |
| Temperature and humidity | Relé o sensor → SHT31 or AHT20 | SDA 3 and SCL 4 |
| Light level | Relé o sensor → BH1750 | SDA 3 and SCL 4 |
| Extend the path | Repetidor | Another powered C3 between the two ends |
| Use a board with a phone again | Mando y mensajes | Replaces its device profile |

5. Confirm that loads are disconnected. With the C3 running, hold BOOT while selecting **Guardar en la C3**. Release it once confirmed. This step applies only to commissioning and changing the role or pins. [Holding BOOT at power-up](https://docs.espressif.com/projects/esptool/en/latest/esp32c3/advanced-topics/boot-mode-selection.html) has a different effect. If the board fails to connect, reconnect with BOOT released.
6. For a relay or sensor, select **Ver código de respaldo** and keep the backup private. It carries owner permissions. Reconfiguring the board creates a new key and invalidates all previous permissions.
7. Disconnect power before following the [wiring diagram](device-io.md). Use 3.3 V logic-compatible modules and an external resistor that holds a relay inactive at startup. Work with low voltage only. Never connect a load directly to a GPIO. Check the [power-up behavior of the pins](https://docs.espressif.com/projects/esp-hardware-design-guidelines/en/latest/esp32c3/schematic-checklist.html). The relay initializes off.
8. Power the device, connect the first C3 to your phone or computer and choose **Conectar C3 por USB**. To use another browser or a native app, choose **Importar código → Agregar a mi lista**. Chat codes and device codes are independent.

## Operate and share

- **Consultar** shows the reading, time and route. Each action requests fresh data. There is no continuous polling. If you have control rights over a relay, select **Encender** or **Apagar**. The result confirms the GPIO level. Verifying that a physical light turned on requires separate feedback.
- The controller tries a direct link first. If it reports a radio timeout, the app retries the same exchange with up to two repeaters. The return path follows the request. Repeaters need no access code. This route carries device operations. Chat is still point to point.
- Every change includes a preliminary read. Allow about 30 s for a read and about a minute for a change if both exchanges need the second route. After **Sin confirmar**, query the device before sending another command. A relay may have changed even if its reply was lost.
- **Invite someone**. With the controller connected, open the device's three-dot menu. Choose **Actualizar → Crear invitación**. Select **Solo lectura** for read access or **Consultar y controlar** for relay control. Choose **Autorizar y ver código**. Send the code through a private channel. The recipient chooses **Importar código** in their app.
- **Revoke access**. In the same menu, refresh the list and choose **Revocar → Revocar por radio**. Wait for confirmation. This invalidates every copy of that invitation. **Quitar de mi lista** removes the local record only. Each device supports one owner and four guest permissions.
- Restoring the owner backup lets you recover the device and query current permissions. Guest names and codes stay on the client that created them. If one goes missing, revoke it and create a new one. If you lose both owner access and the backup, recommission the device over USB.

## Privacy boundaries

Each browser profile lists devices set up or imported there. Devices do not broadcast names or a public directory. The device checks an imported credential when a query arrives. Anyone with a copy of an invitation can use it until it is revoked. Anyone sharing an unlocked profile can operate its saved devices.

Commands and replies use AES-256-GCM with separate keys. Repeaters see traffic, timing and temporary routing data. Radio activity remains observable. The app stores encrypted records in IndexedDB where supported. Trust the [web origin](https://developer.mozilla.org/en-US/docs/Web/Security/Same-origin_policy) and its scripts. If the app indicates temporary storage, save your backup before closing it. This build uses [NVS](https://docs.espressif.com/projects/esp-idf/en/latest/esp32c3/api-reference/storage/nvs_flash.html) without encryption at rest on the board. Protect physical access and backups.

LoRaPhone uses a custom 2.4 GHz SF6 link. Chat uses Meshtastic's text payload format and 233-byte limit. These nodes cannot join Meshtastic or LoRaWAN networks.

[Protocol and tests](device-protocol.md) · [Messaging](../loraphone/README.en.md)
