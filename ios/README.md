# LoRaPhone para iPhone

Aplicación iOS 16 o posterior con Swift, UIKit, WKWebView y Core MIDI. El iPhone se conecta por cable al [adaptador USB MIDI LoRaPhone basado en ESP32-S3](../adapter/README.md). Una ESP32-C3 conectada al adaptador por UART hace el trabajo de radio y necesita alimentación propia. Hace falta otra C3 en el otro extremo.

## Probar con el iPhone

1. Prepará la S3 y la C3 desde la computadora. Seguí el [esquema de conexión del adaptador](../adapter/README.md#wiring) con ambas placas apagadas.
2. Alimentá la C3 por separado. Enchufá el puerto USB nativo de la S3 al iPhone con un cable de datos o un adaptador USB host compatible.
3. Abrí la app en los dos extremos. Elegí **A** en uno y **B** en el otro. Tocá **Vincular sala** en el primero, generá un código y guardalo en privado. En el segundo elegí **Escanear QR** o pegá la copia en **Ya tengo un código**. Compará las huellas completas desde **Sala**.
4. Tocá **Conectar por USB MIDI** en el iPhone. Mantené conectado un solo adaptador LoRaPhone y cerrá otros clientes de la C3. Probá un mensaje corto y comprobá que aparezca en el otro dispositivo. **Enviado sin confirmar** indica que la radio recibió los ecos. **Entregado** requiere que el otro cliente devuelva el recibo autenticado.
5. Con la app instalada podés usarla sin Wi-Fi ni datos móviles. Si aparece **Escuchando con la C3**, la placa puede conservar temporalmente mensajes en RAM mientras siga alimentada. Al volver a la app se intenta recuperar la conexión. Si apagás la C3, perdés lo pendiente. El firmware anterior requiere mantener la app abierta y la pantalla encendida.

Antes de bloquear el teléfono, esperá a que terminen los envíos. LoRaPhone no necesita un servicio de iOS en segundo plano. La recepción durante el bloqueo depende de la placa. Ver también la [guía de la sala y sus estados](../loraphone/README.md).

## Dispositivos privados

1. Actualizá el [adaptador S3](../adapter/README.md#protocol) junto con las C3. La versión anterior del adaptador puede seguir pasando mensajes y descartar las consultas de dispositivos.
2. Prepará cada C3 por su propio USB desde el navegador de una computadora. Elegí **Mando y mensajes** para la C3 conectada a la S3 y **Relé o sensor** para la remota. Se pueden agregar hasta dos **Repetidores** en el recorrido.
3. Abrí **Dispositivos** en el iPhone y tocá **Importar código**. Ingresá el respaldo del equipo o una invitación. Guardá una copia privada antes de reinstalar o cambiar el identificador de la app.
4. Tocá **Conectar por USB MIDI** y esperá **Mando conectado**. Usá **Consultar** para ver el estado de un equipo. Si una orden queda **Sin confirmar**, consultá su estado antes de repetirla. Al tocar **Mensajes**, la app libera el puerto y vuelve al chat.

**English.** Update the S3 adapter and both C3s. In the desktop browser, set up the C3 connected to the S3 as a gateway and the remote C3 as an output or sensor. Add up to two optional forwarding boards. Open **Dispositivos**, import the owner's invitation or your backup, connect via USB MIDI and tap **Consultar**. If a command has no confirmed reply, check the device state before sending another.

## Compilar

Usá una Mac con Xcode, XcodeGen, Node.js 22 o posterior y npm. Desde la raíz del repositorio ejecutá una de estas opciones.

| Comando | Resultado |
| --- | --- |
| `ios/build.sh prepare` | Genera `LoRaPhone.html` y `Devices.html` en `ios/Generated/` y el proyecto `ios/LoRaPhone.xcodeproj` |
| `ios/build.sh device` | Genera lo anterior y compila para un iPhone genérico arm64, sin firma |
| `ios/build.sh test` | Crea un simulador de prueba nuevo, ejecuta XCTest y al terminar apaga y elimina sólo ese simulador |
| `ios/build.sh all` | Compila sin firma para dispositivo y ejecuta las pruebas de simulador |

El script instala esbuild desde el archivo de bloqueo de npm si hace falta. La primera preparación puede requerir Internet. Volvé a generar el proyecto cuando cambien los archivos compartidos en `loraphone/`. XcodeGen toma `ios/project.yml` como fuente y reemplaza los cambios manuales en el proyecto generado.

El archivo `build/ios/LoRaPhone-Xcode.zip` incluye el proyecto generado y la interfaz preparada para abrirlos en Xcode sin instalar Node.js ni XcodeGen.

Los productos para dispositivo se escriben en `build/ios/iphoneos/LoRaPhone.app` y `build/ios/LoRaPhone-iOS-unsigned.app.zip`. **El ZIP sin firmar no se instala directamente en un iPhone.**

## Firmar con tu cuenta

1. Ejecutá `ios/build.sh prepare` y abrí `ios/LoRaPhone.xcodeproj` en Xcode.
2. En el destino **LoRaPhone**, abrí **Signing & Capabilities**. Elegí tu equipo personal y activá la firma automática. Si el identificador `org.loraphone.app` está ocupado, elegí uno propio. Conservá el código de la sala antes de cambiar de identificador o reinstalar.
3. Seleccioná tu iPhone como destino y usá **Run**. Seguí la [guía de Apple para ejecutar en un dispositivo físico](https://developer.apple.com/documentation/xcode/running-your-app-on-simulated-or-physical-devices).

No guardes perfiles, certificados ni contraseñas en el repositorio.

## Qué se verifica

Con `ios/test-adapter.sh` podés comprobar en una Mac la compatibilidad del código Swift con el analizador C que usa el firmware de la S3. La prueba recorre 1.209 comandos, incluidos los 1.200 tiempos válidos de escucha, y 23 respuestas. Comprueba en memoria que Core MIDI conserva las 32 palabras de cada consulta cifrada. No abre puertos físicos.

Las pruebas de simulador usan firma local ad hoc de Xcode sin certificados de equipo. Esto permite que WebKit acceda a su clave de Web Crypto en el llavero del simulador. El script usa un iPhone 16 Pro con iOS 26.5 y admite `LORAPHONE_SIM_DEVICE` y `LORAPHONE_SIM_RUNTIME` con otros identificadores instalados de iOS 17 o posterior.

XCTest comprueba los comandos USB MIDI, el límite de 96 bytes de respuesta, el armado de mensajes SysEx7 fragmentados, la recuperación tras errores, las restricciones del origen y la interacción entre Swift y el JavaScript incluido. Usa un puerto simulado para crear una sala, transmitir, suspender, recuperar la conexión, leer el texto cifrado desde el otro extremo, abrir Dispositivos y consultar el mando. **Queda probar físicamente** la detección de la S3, el cableado UART, la energía durante el bloqueo y el recorrido completo entre dos radios.

## Implementación local

- El empaquetador genera dos documentos HTML independientes, uno para el chat y otro para Dispositivos. WKWebView abre cada uno desde el paquete con [loadHTMLString](https://developer.apple.com/documentation/webkit/wkwebview/loadhtmlstring%28_%3Abaseurl%3A%29). El origen estable `https://loraphone.invalid` permite usar Web Crypto e IndexedDB. No se hace una solicitud a ese dominio.
- El [almacenamiento persistente de WebKit](https://developer.apple.com/documentation/webkit/wkwebsitedatastore) contiene la clave no extraíble y su huella. El chat USB guarda cifrados hasta 200 mensajes y un borrador por lado cuando el almacenamiento está disponible. Para vincular otra pantalla, elegí **Escanear QR** y permití el acceso a la cámara o pegá el código privado. Una cubierta oculta la conversación en el selector de apps.
- La política de contenido admite el hash exacto del script de cada página y bloquea las conexiones de red. La navegación y el puente `LoRaNative` aceptan únicamente las dos páginas locales en el marco principal. Un comando tiene un identificador y una operación entre `open`, `resume`, `write` y `close`.
- El [puerto de Core MIDI](https://developer.apple.com/documentation/coremidi/midiinputportcreatewithprotocol%28_%3A_%3A_%3A_%3A_%3A%29) usa MIDI 1.0, grupo 0 y SysEx7. La trama comienza en `F0 7D 4C 50` y termina en `F7`. El adaptador añade el salto de línea al enviarla a la C3. Sólo se aceptan los [comandos de mensajería y consultas de dispositivos](../adapter/README.md#protocol). La configuración de placas se hace en el navegador.
