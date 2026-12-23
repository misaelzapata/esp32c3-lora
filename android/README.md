# LoRaPhone para Android · versión WebView

Para el chat en React Native, seguí la [guía de Expo](../mobile/README.md). Ambos proyectos usan el mismo identificador. La versión Expo incluye el controlador USB y se puede instalar sobre la anterior con la misma firma.

Aplicación local para Android 8 o posterior con USB Host, un WebView actualizado y una ESP32-C3 con el firmware de LoRaPhone. El paquete es `org.loraphone.app`. El APK incorpora la interfaz de [LoRaPhone](../loraphone/README.md) y funciona sin Internet ni Wi-Fi.

## Probar con un cable

1. Prepará cada placa una vez con el firmware de este proyecto desde la computadora. La app no incluye el instalador de firmware.
2. Instalá el APK de prueba en cada teléfono. Elegí A en uno y B en el otro.
3. En el primer teléfono, tocá **Vincular sala** y **Crear código de sala**. Guardá el código en privado. En el segundo, elegí **Escanear QR** y apuntá al QR del primer teléfono o pegá el código. Compará los 16 caracteres de **Sala** en ambos teléfonos.
4. Conectá una C3 por teléfono. Usá su puerto USB nativo con un cable de datos y, si hace falta, un adaptador OTG. Sólo se acepta el dispositivo USB Serial/JTAG de Espressif, VID `303a` y PID `1001`, con la interfaz CDC ACM. Desconectá otras placas de ese tipo.
5. Tocá **Conectar C3 por USB** y autorizá la placa. **Enviado sin confirmar** registra los ecos de radio. **Entregado** indica que el cliente del otro extremo devolvió la confirmación autenticada.

Si aparece **Escuchando con la C3**, la placa puede guardar temporalmente mensajes en RAM mientras el teléfono la siga alimentando. Al volver a la app, se recuperan los que sigan en la placa. La memoria es limitada y se borra si la placa pierde alimentación. Con firmware anterior mantené la app abierta y la pantalla encendida.

La app recuerda el lado y, cuando el dispositivo lo permite, la clave de la sala. Al volver sólo intenta reabrir el USB si ya está concedido el permiso. Si Android quitó el permiso o se desconectó el cable, tocá **Reconectar** o **Conectar C3 por USB**. Para cambiar de placa o de sala tocá **Desconectar**. Esperá a que termine cada envío antes de bloquear el teléfono. El chat USB guarda hasta 200 mensajes y un borrador por lado en el historial cifrado local. Un mensaje interrumpido se recupera con **Volver a editar**. Si no hay almacenamiento persistente, la pantalla lo indica.

## Dispositivos privados

1. Prepará las C3 desde el instalador web de una computadora. Elegí **Mando y mensajes** para la placa del teléfono y **Relé o sensor** para la otra placa. Si hace falta, prepará una o dos C3 adicionales como **Repetidor**.
2. Abrí **Dispositivos** en la app y tocá **Importar código**. Pegá el respaldo del equipo o una invitación que te haya dado su dueño. Conservá el código en privado para recuperarlo después de desinstalar la app o borrar sus datos.
3. Conectá la C3 de mando al teléfono. Tocá **Conectar C3 por USB** y autorizá la conexión. Cuando veas **Mando conectado**, tocá **Consultar**. Los controles de salida aparecen si tu permiso lo permite. Si aparece **Sin confirmar**, consultá el estado antes de repetir una orden.
4. Tocá **Mensajes** para volver al chat. La app libera el USB al cambiar de pantalla. Si el chat no se reconecta, usá **Reconectar**.

**English.** Prepare each C3 in the desktop browser. Use a gateway for the phone, an output or sensor board for the remote device and up to two optional forwarders. Open **Dispositivos**, import the owner's invitation or your backup, connect the gateway over USB and tap **Consultar**. If a command has no confirmed reply, check the device state before sending another.

## Compilar y verificar

Desde esta carpeta, usá JDK 17 y un Android SDK local con plataforma 37 y Build Tools 37.0.0. El proyecto incluye el wrapper de Gradle 9.6.0 y usa Android Gradle Plugin 9.5.3. Si el SDK está en otra ubicación, definí `ANDROID_HOME`. La primera compilación puede descargar Gradle y sus dependencias.

```sh
./build.sh debug
./build.sh all
```

El script ejecuta las pruebas JVM y Lint. Comprueba los archivos incluidos, la alineación y los permisos de los APK, y verifica la firma del APK de prueba. Después de cambiar el JavaScript de `../loraphone/`, repetí `./build.sh all`. Si las dependencias ya están en la caché, podés usar `GRADLE_OFFLINE=1 ./build.sh all`.

| Opción | Archivos en `../build/` |
| --- | --- |
| `debug` | `LoRaPhone-debug.apk` firmado con la clave local de desarrollo |
| `release` | `LoRaPhone-release-unsigned.apk` y `LoRaPhone-release-unsigned.aab` para firmar |
| `all` | Los tres anteriores |

Para publicar o instalar una versión de distribución, firmala con tu propia clave. En Android Studio, abrí la carpeta `android` y elegí **Build → Generate Signed Bundle / APK**. Consultá la [guía de firma de Android](https://developer.android.com/studio/publish/app-signing). Conservá la clave y sus contraseñas fuera del repositorio. El APK de desarrollo y el de distribución suelen tener firmas distintas. Antes de desinstalar, guardá el código original de tu sala para volver a entrar.

## Pruebas sin hardware

Con Node.js 22 o posterior podés ejecutar el cliente compartido contra una simulación del USB nativo.

```sh
node --test ../loraphone/tests/*.test.js tests/native-client.test.mjs
```

Las pruebas verifican el formato de los comandos, consultas directas y por repetidor, respuestas de 90 caracteres, una apertura con permiso previo, recepción con firmware anterior, cifrado, transmisión, desconexión y relectura de la memoria sin duplicados. Para comprobar la alimentación al bloquear y la negociación USB necesitás hacer la prueba con el teléfono y la placa reales.

## Implementación

La interfaz se carga desde los archivos del APK en un [origen local de WebView](https://developer.android.com/develop/ui/views/layout/webapps/load-local-content). La app no solicita permisos de red. El puente nativo controla una sola C3 y usa el [permiso USB por dispositivo](https://developer.android.com/develop/connectivity/usb/host). Sólo la operación manual `open` puede mostrar el diálogo de Android. `resume` verifica el permiso sin pedirlo. Además de los comandos de chat y cierre, el puente admite la consulta de función `ND?` y las tramas cifradas `NDQ` con destino directo o hasta dos repetidores. La configuración de placas se hace en el navegador.

## Prueba opcional de la interfaz incluida en el APK

Después de compilar `debug`, ejecutá `node tests/apk-ui.cjs` si disponés de Playwright y su navegador Chromium. El script usa `unzip` para cargar los archivos del APK en sesiones aisladas de Chromium. Se simulan la API de Android y las respuestas USB. La prueba cubre la vinculación, el límite UTF-8, los mensajes cifrados en ambos sentidos, la recuperación al volver, la supresión de duplicados, la navegación local y la conexión al mando. Para usar otro ejecutable de Chromium definí `CHROMIUM_EXECUTABLE`.
