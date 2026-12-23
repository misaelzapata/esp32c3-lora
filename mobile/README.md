# LoRaPhone · Expo para Android

[English](#english) · [Instalar en la C3](../loraphone/README.md) · [Adaptador para iPhone](../ios/README.md) · [Pruebas de radio](../docs/loraphone-hardware.md)

La aplicación usa Expo y React Native. El módulo de Android se ocupa del USB de la C3. La APK incluye el chat, el escáner y el protocolo. Después de instalarla, podés apagar el Wi-Fi y los datos móviles. [Expo Go](https://docs.expo.dev/develop/development-builds/introduction/) solo incluye su propio conjunto de módulos nativos. Para esta prueba instalá la APK completa.

## Probar dos equipos

```mermaid
flowchart LR
    A["Android A · Expo"] <-->|USB| CA["C3 A"]
    CA <-->|"Radio · SF6"| CB["C3 B"]
    CB <-->|USB| B["Android B o terminal"]
    A -. "Una vez · QR privado de sala" .-> B
```

1. Prepará las dos C3 en **Mando y mensajes** con el [instalador](https://misaelzapata.github.io/esp32c3-lora/flash.html). Si las dos ya funcionan con LoRaPhone SF6, conservá su firmware.
2. Instalá la APK en un Android 8 o posterior con USB Host y WebView actualizado. Para conservar una sala anterior, usá **Actualizar** con la misma firma. Conservá el código original en privado. Al desinstalar, Android borra los datos de la app.
3. Elegí **A** en un extremo y **B** en el otro. Si ya están vinculados, compará los 16 caracteres de **Sala**. Para crear una sala, tocá **Crear código de sala**, guardá el código y mostrá el QR privado al otro teléfono. El otro teléfono usa **Escanear QR** dentro de LoRaPhone. Confirmá **Ya lo guardé** en el primero. También podés pegar el código en el segundo o ingresarlo por la [terminal](../cli/README.md) con `--receipts`.
4. Conectá una C3 por equipo y aceptá el [acceso USB en Android](https://developer.android.com/develop/connectivity/usb/host). Si Android ofrece abrir LoRaPhone, aceptalo para esta conexión. Si hace falta, tocá **Conectar**. La aplicación filtra el puerto nativo de Espressif `303a:1001`.
5. Para probar solo, activá **Eco de prueba** en el teléfono B y mantené ambas apps abiertas. Escribí un saludo desde A. B responde con un extracto del texto. Desactivá el eco cuando termines. También se puede conversar manualmente en ambos sentidos.
6. Dejá un borrador, retirale el USB al teléfono y reabrí la app. Verificá la sala, el chat y ese borrador. Conectá de nuevo la C3. Si se perdió el permiso, tocá **Reconectar** y aceptalo. Un envío interrumpido requiere que elijas **Volver a editar** y lo envíes de nuevo.

| Estado | Qué confirma |
| --- | --- |
| Leyendo buzón | La app recupera las tramas pendientes en la C3. |
| Recibiendo | El contador indica cuántos fragmentos llegaron. El texto se muestra al completar la autenticación. |
| Confirmando | El teléfono está devolviendo un recibo al emisor. |
| Enviando | El contador avanza con los fragmentos de texto que tuvieron eco. |
| Enviado por radio | Una placa devolvió los ecos. Todavía falta la confirmación del chat de destino. |
| Recibido por la app | El cliente del otro extremo devolvió un recibo autenticado. La lectura de la persona sigue sin confirmar. |
| Sin confirmar | Revisá la conversación antes de enviarlo otra vez. Es posible perder la respuesta de la otra placa. |

**Almacenamiento.** Se guardan cifrados hasta 200 mensajes y el borrador de cada lado de la sala en este teléfono. La clave se conserva en el mismo origen privado de WebView que en las versiones Android anteriores. La interfaz de chat usa componentes nativos de React Native. El motor local mantiene la clave no extraíble y procesa el USB. Si aparece un aviso de almacenamiento temporal, lo nuevo puede perderse al cerrar. Los mensajes que otra versión tenía solo en RAM no se pueden recuperar del teléfono.

**Buzón de radio.** La C3 compatible conserva hasta 512 tramas de ocho bytes en RAM mientras siga alimentada. Las tramas de confirmación y los reintentos también ocupan espacio. Una C3 que se apaga pierde ese buzón. Los mensajes ya guardados por el teléfono se conservan. En firmware sin buzón, mantené la app en primer plano. El chat admite hasta 233 bytes UTF-8 por mensaje.

**Borrar.** El menú **Borrar chat** afecta al lado seleccionado. **Olvidar sala** elimina la clave, el historial y los borradores de ambos lados del teléfono. La memoria de una C3 que sigue alimentada es independiente. Tras volver a vincular la misma sala, puede entregar tramas retenidas.

## Compilar y verificar en macOS o Linux

Usá Node.js 22 o posterior, npm, JDK 17, Android SDK 36 con Build Tools 36 o 37, y el NDK de la plantilla de Expo SDK 54. El primer armado necesita red para descargar dependencias. Ejecutá desde la raíz del repositorio.

```sh
mobile/build.sh
```

El script instala dependencias si faltan, genera el proyecto Android de Expo, incorpora los archivos compartidos y ejecuta las pruebas de interfaz. Verifica la firma, los permisos, la alineación y los recursos de la APK. Genera `build/LoRaPhone-Expo.apk` para ARM64 y ARM de 32 bits. El programa incluye el JavaScript de producción y se firma con una **clave local de prueba**. Usá una firma de distribución propia para una publicación. Para comprobar que una actualización conserva la firma, ejecutá `UPGRADE_FROM=/ruta/absoluta/anterior.apk mobile/build.sh`. No compartas el almacén de claves.

```sh
npm test --prefix mobile
node --test loraphone/tests/*.test.js tests/phone-radio/*.test.mjs
# Con Google Chrome y Playwright disponibles para Node
node mobile/tests/engine.cjs
node tests/phone-unplug/expo.cjs --strict
```

## English

Use the standalone Expo APK on an Android 8+ phone with USB Host, a current WebView and a native C3 USB data port. The custom USB module requires a native build. Run `mobile/build.sh` from the repository root with Node 22+, JDK 17, Android SDK 36 and Build Tools 36 or 37. The resulting `build/LoRaPhone-Expo.apk` uses a local test signature. An update keeps the existing key only when the package name and signing certificate match. Save the original room code privately before making changes.

Follow the [English setup guide](../loraphone/README.en.md) to prepare both boards. Choose opposite sides, create a room once and scan its private QR in LoRaPhone. Compare all 16 fingerprint characters. Plug in one C3 per endpoint and accept the Android USB grant. The app can operate with Wi-Fi and mobile data off. On B, **Eco de prueba** returns a short excerpt of each new message while the app is open. Switch it off after testing.

**Enviado por radio** means the board echoed the message fragments. **Recibido por la app** requires an authenticated receipt from the other client. Neither implies that a person read the text. A failed transfer stays available under **Volver a editar**. Review the chat before resending.

With persistent storage available, each side retains an encrypted draft and the latest 200 messages. A powered C3 with an inbox can hold 512 frames until the phone reconnects. A USB power loss clears that volatile buffer. Removing the room erases both local histories and the local key. A separately powered board may still retain previous frames. See the [iPhone guide](../ios/README.md) for the separate Swift client and S3 adapter.
