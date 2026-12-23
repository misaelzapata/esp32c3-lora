# Instalador USB de LoRaPhone

[Instalar y configurar una C3 nueva](https://misaelzapata.github.io/esp32c3-lora/flash.html?next=devices) · [Configurar roles y permisos](../docs/dispositivos.md) · [Board roles and permissions in English](../docs/devices.md)

Una C3 nueva inicia como **Mando y mensajes**. Para conectarle un relé o sensor, o dejarla como repetidor, abrí **Configurar por USB** después de la verificación. La configuración de la placa usa BOOT solo al guardar y reemplaza la función y los permisos anteriores. Actualizar la aplicación conserva el perfil guardado en NVS.

La página estática [flash.html](../loraphone/flash.html) funciona desde el mismo directorio que [LoRaPhone](../loraphone/index.html). No utiliza un CDN ni envía copias de la placa a un servidor. El navegador carga el paquete y los tres binarios locales antes de pedir el puerto.

## Uso

Abrí `/esp32c3-lora/flash.html` por HTTPS o usá localhost durante el desarrollo. Elegí una sola ESP32-C3 con USB nativo. La selección abre y reinicia la placa para detectar la ROM y el tipo de memoria. La escritura solo se habilita tras revisar el resultado y marcar la confirmación.

En escritorio se usa [Web Serial](https://developer.chrome.com/docs/capabilities/serial). En Android, **WebUSB** usa el [adaptador CDC de Google](https://github.com/google/web-serial-polyfill) con cable de datos OTG. Funciona únicamente si el navegador y el sistema dejan reclamar la interfaz. En equipos sin ambas API, el instalador indica que USB no está disponible.

## Límites y comprobaciones

- El filtro USB exige el dispositivo nativo de Espressif `303a:1001`. La [biblioteca oficial de Espressif](https://github.com/espressif/esptool-js) debe identificar también el ESP32-C3 y su revisión mediante la ROM. La memoria debe ser de 2, 4, 8 o 16 MB.
- La sesión se detiene antes de subir el asistente a RAM si encuentra [Secure Boot](https://docs.espressif.com/projects/esp-idf/en/stable/esp32c3/security/secure-boot-v2.html), descarga segura o información incompleta. Se rechaza cualquier contador de [cifrado de flash](https://docs.espressif.com/projects/esp-idf/en/stable/esp32c3/security/flash-encryption.html) distinto de cero, incluso en placas que lo hayan utilizado anteriormente.
- Los binarios se comparan con los SHA-256 incorporados al paquete y se comprueba el [formato de imagen de ESP32-C3](https://docs.espressif.com/projects/esptool/en/latest/esp32c3/advanced-topics/firmware-image-format.html). Estas verificaciones detectan descargas corruptas y mezclas de versiones. La confianza en el contenido depende del sitio que entrega el instalador.
- La actualización exige el cargador C3 válido y la [tabla de fábrica de ESP-IDF](https://docs.espressif.com/projects/esp-idf/en/stable/esp32c3/api-guides/partition-tables.html) exacta de esta versión. En ese caso, solo se escribe `esp_sdr.bin` en `0x10000`.
- La instalación inicial solo se ofrece si las zonas de arranque, tabla y aplicación están vacías. Escribe primero la aplicación, después `partition-table.bin` en `0x8000` y finalmente `bootloader.bin` en `0x0`. Se conserva el intervalo `0x9000…0xffff` de NVS y PHY en ambos modos.
- La escritura por sectores se realiza con `eraseAll: false`. Al terminar se vuelve a leer cada archivo desde la flash y se compara su SHA-256 con el valor de la compilación. No desconectes la placa mientras se escribe. Una interrupción en una instalación inicial puede requerir recuperación manual.

## Respaldo de aplicación

En una placa con la tabla compatible, elegí **Preparar copia de la aplicación** y luego **Descargar respaldo**. Se leen dos veces los mismos 1.048.576 bytes en `0x10000` y se comprueba que ambas lecturas coincidan. Guardá en privado el archivo y su SHA-256. El respaldo solo contiene la aplicación, sin el cargador, la tabla, NVS ni PHY.

Para recuperar la versión anterior en la **misma placa** con la misma tabla de fábrica, verificá antes el SHA-256 de la copia y usá [esptool de Espressif](https://docs.espressif.com/projects/esptool/en/latest/esp32c3/esptool/basic-commands.html) con el puerto y archivo correspondientes.

```sh
python3 -m esptool --chip esp32c3 --port PUERTO write-flash 0x10000 respaldo.bin
```

## Reconstrucción

El código fuente vive en esta carpeta. La distribución usa `../loraphone/flash.html`, `../loraphone/flash.css` y el archivo generado `../loraphone/flash-bundle.js`. El paquete conserva los avisos y licencias de las dependencias. El instalador solo incluye el asistente de RAM para el modelo C3.

Desde esta carpeta, con Node 22 o posterior y la compilación ESP-IDF de mensajería en `../build/esp-sdr/build/`, ejecutá lo siguiente.

```sh
npm ci
npm run build
npm test
```

La compilación comprueba la distribución de `flasher_args.json` y que los archivos de `../loraphone/firmware/` coincidan con `bootloader/bootloader.bin`, `partition_table/partition-table.bin` y `esp_sdr.bin` de ESP-IDF. Copiá únicamente los binarios de una compilación verificada de mensajería. Cada actualización requiere reconstruir y distribuir los tres archivos junto con el paquete actualizado.

## Pruebas sin equipo conectado

`npm test` usa los binarios distribuidos y un doble de ESPLoader en memoria. Prueba los modos de actualización e instalación inicial, la lectura final, la exclusión de NVS y PHY, las protecciones de la ROM y errores de integridad. No requiere la compilación de ESP-IDF.

Con Chrome y Playwright instalados, `npm run test:browser` verifica la página real y sus dos selectores USB con permisos simulados. Luego usa un doble de la placa para probar respaldo, actualización, instalación inicial y rechazo de dispositivos protegidos. Con Playwright global en macOS podés usar `NODE_PATH="$(npm root -g)" npm run test:browser`. Las capturas quedan en `build/`. La suite no abre puertos reales.
