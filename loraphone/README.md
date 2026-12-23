# LoRaPhone · Cómo vincular dos C3

[English](README.en.md) · [Abrir LoRaPhone](https://misaelzapata.github.io/esp32c3-lora/) · [Preparar C3](https://misaelzapata.github.io/esp32c3-lora/flash.html) · [Demo sin radio](https://misaelzapata.github.io/esp32c3-lora/?demo=1)

**¿Querés controlar una luz o leer un sensor?** Abrí [Dispositivos](https://misaelzapata.github.io/esp32c3-lora/devices.html) y seguí la [guía de relés, sensores, permisos y repetidores](../docs/dispositivos.md). Para el chat, ambas placas deben estar en **Mando y mensajes**. Las placas nuevas usan ese modo de fábrica tras instalar LoRaPhone.

Necesitás **dos ESP32-C3**, una por extremo. Elegí un cliente para A y otro para B. Podés combinar teléfono, navegador y terminal. Con las placas preparadas y los clientes instalados, el enlace directo funciona sin Wi-Fi ni datos móviles.

```mermaid
flowchart LR
    A["Cliente A"] <-->|USB| RA["C3 A"]
    RA -->|Texto cifrado por radio SF6| RB["C3 B"]
    RB -.->|Eco de cada fragmento| RA
    RB <-->|USB| B["Cliente B"]
    B -.->|Recibo autenticado del chat| A
```

El dibujo muestra un envío de A a B. Al responder se invierten los roles. En iPhone, el tramo local pasa por una S3 entre el USB del teléfono y la UART de la C3.

## 1. Prepará ambas C3 con conexión a Internet

Usá placas dedicadas con USB nativo de Espressif `303a:1001` y 2, 4, 8 o 16 MB de flash. **Instalar LoRaPhone reemplaza la aplicación actual de la placa.** Las apps nativas requieren preparar el firmware por separado.

1. En una computadora, abrí [LoRaPhone](https://misaelzapata.github.io/esp32c3-lora/) por HTTPS en un navegador con Web Serial o WebUSB. Tocá **Preparar C3** y esperá **Firmware verificado**. Usá el firmware SF6 de mensajería. SF5 es una prueba aparte.
2. Cerrá el monitor serie y cualquier otro programa que use el puerto. Conectá una sola C3 con un cable de datos. Tocá **Elegir placa USB** y seleccioná el puerto de Espressif. La placa se reinicia para la inspección.
3. Seguí la opción que ofrece el instalador y marcá la casilla de confirmación antes de escribir.
   - **Actualización de aplicación**. Elegí **Preparar copia de la aplicación** → **Descargar respaldo · 1 MiB**. Guardá el archivo y su SHA-256 en privado. La copia cubre solo la aplicación en `0x10000`. Tocá **Actualizar aplicación**.
   - **Instalación inicial**. Si las zonas de destino están vacías, elegí **Instalar en placa vacía**. Se escriben la aplicación, la tabla de particiones y el cargador.
4. Mantené la página abierta y el cable conectado hasta **Instalación verificada**. Si se pide, reconectá el USB. Retirá esa placa, elegí **Preparar otra placa** y repetí con la segunda.

Si el instalador detecta protecciones, una revisión incompatible o una tabla distinta, usá otra placa compatible. Consultá la [guía del instalador y de restauración](../flash-src/README.md). El instalador y los binarios requieren conexión.

## 2. Elegí un cliente por extremo

Los comandos se ejecutan desde la raíz del repositorio. Los paquetes nativos se generan localmente.

| Cliente | Preparación | Conexión después de vincular la sala |
| --- | --- | --- |
| [Web](https://misaelzapata.github.io/esp32c3-lora/?usb=1) | Usá HTTPS con Web Serial o WebUSB. **Lista sin Wi-Fi** confirma que la interfaz y los módulos USB quedaron disponibles sin red. | Tocá **Conectar C3 por USB**, elegí la C3 local y autorizá el acceso. |
| [Android 8 o posterior con Expo](../mobile/README.md) | Necesitás USB Host y WebView actualizado. Ejecutá `mobile/build.sh` e instalá `build/LoRaPhone-Expo.apk`. Si ya usás la [app anterior](../android/README.md), actualizala con la misma firma para conservar la sala. | Conectá el USB nativo de la C3 con un cable de datos y OTG si hace falta. Aceptá la apertura en LoRaPhone o tocá **Conectar** y autorizá el acceso. |
| [iPhone con iOS 16 o posterior](../ios/README.md) | En Mac con Xcode, XcodeGen y Node.js 22 o posterior, ejecutá `ios/build.sh prepare`. Abrí `ios/LoRaPhone.xcodeproj`, elegí tu equipo de firma y ejecutá **Run** en tu iPhone. | Prepará el adaptador S3 descrito abajo. Conectá su USB nativo al iPhone y tocá **Conectar por USB MIDI**. |
| [Terminal](../cli/README.md) | Usá Node.js 22 o posterior y npm. Conectá la C3 local y seguí los comandos de la sección 3. | La terminal abre el puerto elegido después de ingresar el código. Consultá `/estado` y salí con `/salir`. |

**Adaptador de iPhone.** Esta app necesita una [ESP32-S3 con el firmware USB MIDI](../adapter/README.md). El cable USB-C directo del iPhone a la C3 queda fuera de esta ruta. Con ambas placas apagadas, seguí el [esquema de cableado](../adapter/README.md#wiring). Conectá TX17 de la S3 a RX20 de la C3, RX18 de la S3 a TX21 de la C3 y GND a GND. Usá lógica de 3,3 V, dejá separados los pines de alimentación y alimentá la C3 por su propio USB. Si otro cliente usaba ese puerto, cerralo y esperá cinco segundos. El adaptador y el iPhone todavía requieren prueba física.

## 3. Creá una única sala y compará las huellas

En la app o la web, elegí **A** en un extremo y **B** en el otro. Las letras se eligen en el cliente. Ambas C3 usan el mismo firmware.

1. En A, tocá **Vincular sala** → **Crear código de sala**. Guardá una copia privada del código. Mantené abierto el QR hasta que B lo escanee. El QR contiene la clave de la sala.
2. En B, elegí **Escanear QR** dentro de LoRaPhone y apuntá al QR de A. También podés pegar el código completo en **Ya tengo un código** y tocar **Usar código**. En A, confirmá **Ya lo guardé**. El QR de instalación de la app solo sirve para descargarla.
3. Abrí **Sala** en ambos extremos y compará los **16 caracteres** de la huella. Si no coinciden, revisá el código antes de enviar.

### Si usás la terminal en uno o ambos extremos

Instalá las dependencias una vez y consultá los puertos locales.

```sh
npm ci --prefix cli
node cli/chat.js --list
```

Reemplazá `PUERTO` por la ruta exacta de la C3 en cada equipo. Ejecutá solo la línea que corresponda a ese extremo.

| Acción | Comando |
| --- | --- |
| Crear la sala en A por única vez | `node cli/chat.js --port PUERTO --side A --new` |
| Entrar en A con un código existente | `node cli/chat.js --port PUERTO --side A` |
| Entrar en B con el mismo código | `node cli/chat.js --port PUERTO --side B` |

Con `--new`, guardá el código y presioná Enter para ocultarlo. Para volver a entrar, omití `--new` y pegá el código en la entrada oculta. Mantenelo fuera de los argumentos y del chat. Compará la huella que muestra `/estado` con la del otro extremo. Agregá `--receipts` al comando de cada terminal para que pueda pedir y devolver confirmaciones de entrega.

## 4. Comprobá ida y vuelta

Conectá cada placa siguiendo la tabla. En USB directo, el estado describe únicamente tu C3. Enviá «Hola B», comprobá que B muestre el texto y respondé «Recibido» desde B. Verificá que A lo muestre. Repetí con el Wi-Fi y los datos móviles apagados una vez que ambos clientes estén preparados. Si usás Expo en B, podés activar **Eco de prueba** para que conteste con un extracto del mensaje. Desactivalo al terminar.

| Estado en el emisor | Qué confirma |
| --- | --- |
| **Enviando** | Progreso por fragmentos. La estimación usa unos 0,45 s por parte y puede aumentar con los reintentos. |
| **Enviado por radio** en Expo, **Enviado sin confirmar** en USB directo o **Enviado** en terminal | La radio obtuvo el eco de los fragmentos. Una C3 con buzón puede devolverlos aunque el otro chat esté cerrado. |
| **Recibido por la app** en Expo o **Entregado** en USB directo y terminal | El otro cliente devolvió un recibo autenticado para ese mensaje. Requiere soporte de confirmaciones en ambos extremos. |
| **Entregado** en el puente | El puente leyó por USB los fragmentos recibidos por la segunda C3 y comprobó que reconstruyen el mismo mensaje cifrado. |
| **Sin confirmar** | Revisá el chat antes de tocar **Volver a editar**. En USB directo se hacen hasta tres intentos para la primera parte de texto y hasta cinco en las siguientes. Un corte de USB deja el reenvío a tu criterio. |

La confirmación del chat no indica que una persona leyó el texto. Si faltan mensajes, revisá los lados A y B, las huellas completas, la alimentación del receptor y los avisos del buzón. Cuando dos placas responden al mismo tiempo al emisor, sus ecos pueden interferirse. Para la primera prueba, usá solo un emisor y un receptor.

## 5. Recibí con la pantalla bloqueada y recuperá la conexión

- El estado **Escuchando con la C3 A** (o **Escuchando con la C3 B**) indica que el cliente habilitó la recepción autónoma. En la terminal aparece **buzón activo**. Mantené alimentada la C3. Si el teléfono corta el USB al bloquearse, la placa puede apagarse.
- La RAM conserva las últimas **512 tramas de ocho bytes**. Alcanzan para nueve mensajes completos de tamaño máximo sin reintentos ni tráfico adicional. Las tramas nuevas sobrescriben las antiguas. Reiniciar o apagar la C3 vacía el buzón.
- Si ves únicamente **USB directo · C3 A conectada** o su equivalente en B, dejá la app abierta y la pantalla encendida. Actualizá el firmware para disponer del buzón.
- Esperá a que termine cada envío antes de bloquear. Al volver, abrí la app para recuperar lo pendiente. La app nativa intenta reconectar si conservó la sala y el permiso. Si tocaste **Desconectar**, se perdió el permiso o el navegador pide la placa, tocá **Reconectar** o el botón de conexión y volvé a autorizarla. La terminal puede volver a mostrar mensajes retenidos al iniciar otra sesión.
- Desconectá antes de cambiar de lado o de sala. En Expo, **Borrar chat** elimina el historial y el borrador del lado elegido. **Sala** → **Olvidar sala** elimina del teléfono la clave, ambos historiales y ambos borradores. Conservá el código original para volver a entrar. Una C3 que sigue alimentada puede volver a entregar tramas retenidas al vincular la misma sala.

## Privacidad, formato y otros modos

El código contiene la clave de la sala. Quien lo tenga podrá descifrar mensajes de esa sala. Guardalo fuera de capturas, registros y enlaces. La app ya no puede mostrarlo después de cerrar el diálogo. Con Web Crypto e IndexedDB disponibles, guarda una [clave no extraíble](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/importKey) y su huella. Con **Clave temporal**, ingresá el código otra vez al recargar. En USB directo el historial cifrado guarda los últimos 200 mensajes y el borrador de cada lado. Si el almacenamiento es temporal o falla, lo nuevo puede perderse al cerrar. La entrega en segundo plano depende del buzón de la placa. No hay notificaciones en segundo plano.

Cada mensaje admite **1 a 233 bytes UTF-8**. Un emoji o una letra acentuada pueden ocupar varios bytes. La versión 2 usa `meshtastic.Data` con `TEXT_MESSAGE_APP`. También se pueden leer mensajes anteriores de hasta 160 bytes. El enlace punto a punto usa un protocolo propio a 2,4 GHz. No se integra en redes Meshtastic ni LoRaWAN.

Ambos clientes usan la misma clave de sala aleatoria de 32 bytes y [AES-256-GCM](https://developer.mozilla.org/en-US/docs/Web/API/AesGcmParams) con IV aleatorio de 12 bytes, etiqueta de 16 bytes y tres bytes autenticados de versión y dirección. Descartan los mensajes que no se autentican.

- **Puente local**. Conectá las dos C3 a una computadora. Instalá las [dependencias de Python](../README.md#reproduce-the-two-board-test) y ejecutá `python -m tools.bridge`. Abrí el enlace completo que imprime en dos pestañas y elegí A y B. De forma predeterminada solo acepta conexiones locales. Para otra computadora o teléfono, usá `--bind IP_PRIVADA` con la dirección local de la computadora y mantené la red activa. Usá HTTP solo en una red de confianza. Guardá el enlace de acceso en privado.
- El puente guarda en memoria el historial cifrado, separado de la clave local. Ve el sentido, momento y tamaño de los envíos. El campo `box` contiene versión, IV, texto cifrado y etiqueta en base64url sin relleno. Quienes tengan acceso al puente pueden obtener ese historial cifrado.
- **Demo**. [Probá ambos lados sin placas](https://misaelzapata.github.io/esp32c3-lora/?demo=1). Al recargar se borra la conversación simulada.

## Evidencia y pruebas

En el [ensayo con dos C3 físicas](../docs/loraphone-hardware.md), dos clientes JavaScript en una computadora autenticaron mensajes de 12/12 fragmentos por sentido en 6,09 y 6,27 s. Un texto de 233 bytes usó 55/55 fragmentos en 24,90 s. Con el cliente B cerrado y su placa alimentada, se recuperaron 13/13 fragmentos al reconectar. B usaba el firmware con buzón y A una compilación de desarrollo compatible.

También se comprobó en un Android físico con la app 0.3.0 el escaneo de QR y un intercambio con una Mac. La nueva interfaz Expo se probó con USB simulado. Quedan pendientes la aceptación de Expo en un teléfono, el adaptador S3 y el instalador web con placas físicas. El ensayo no mide alcance ni cumplimiento de los límites de transmisión.

Desde la raíz, `node --test loraphone/tests/*.test.js` ejecuta las pruebas del cliente con datos sintéticos y sin USB. Con las dependencias de la CLI instaladas, usá `npm test --prefix cli` para probar terminales simuladas. Si modificás los archivos de interfaz o transporte guardados para uso sin red, incrementá la versión de `CACHE` en [sw.js](sw.js).
