# Nodo de terminal LoRaPhone

Con una ESP32-C3 por USB, una computadora puede conversar con otro nodo de terminal o con la [app LoRaPhone](../loraphone/README.md). Ambos extremos usan el mismo [transporte directo](../loraphone/direct.js), [cifrado de sala](../loraphone/room.js) y [formato de tramas](../loraphone/wire.js). Es un enlace punto a punto entre A y B. El texto se serializa como `meshtastic.Data` y la radio usa el protocolo propio de las C3.

## Instalación

Usá Node.js 22 o posterior y npm. Ejecutá los comandos desde la raíz del repositorio. La instalación descarga [serialport](https://serialport.io/docs/api-serialport/) con las versiones fijadas en `cli/package-lock.json`. Después podés usar la terminal sin red.

```sh
npm ci --prefix cli
node cli/chat.js --list
```

Cada equipo necesita una C3 con el [firmware SF6](../README.md), un cable de datos y el puerto USB nativo de la placa. La lista filtra por el identificador USB `303a:1001` sin abrir puertos. El cliente abre exclusivamente la ruta indicada y verifica la respuesta de firmware `LORA 1 SF6 812500 2441400 8`. Cerrá el monitor serie, el navegador y cualquier otro cliente que esté usando esa placa.

## Unir dos nodos

Creá la sala una sola vez. Reemplazá la ruta del ejemplo por el nombre exacto que devolvió `--list`.

```sh
node cli/chat.js --port /dev/cu.usbmodem101 --side A --new
```

1. Compartí el código que aparece en la pantalla por un canal privado. Conservá una copia en tu gestor de contraseñas si querés volver a usar esa sala. Presioná Enter para ocultarlo.
2. En el otro equipo elegí el lado opuesto. Para Linux y Windows, los ejemplos de abajo representan el mismo nodo B. Usá solamente el que corresponda. En el teléfono elegí **B** y **Ya tengo un código**.
3. Pegá el código en el indicador de entrada oculta y presioná Enter. Compará la huella completa de 16 caracteres en ambas pantallas antes de chatear.

```sh
node cli/chat.js --port /dev/ttyACM0 --side B
node cli/chat.js --port COM7 --side B
```

Para volver a entrar a la misma sala, omití `--new` también en A. En una misma computadora podés abrir dos terminales y elegir una placa distinta en cada una. En Linux, la detección depende de `udevadm` y de los permisos de acceso al puerto.

## Chat

| Entrada | Acción |
| --- | --- |
| Texto y Enter | Envía de 1 a 233 bytes UTF-8. Los caracteres acentuados y los emojis pueden ocupar varios bytes. |
| `/estado` | Muestra el puerto USB, el lado, la huella, la disponibilidad y el estado del buzón. |
| `/ayuda` | Recuerda los comandos. Las líneas que empiezan por una barra se reservan para comandos locales. |
| `/salir` o Ctrl+C | Cancela la operación pendiente, cierra el puerto y sale de la sala. |

Agregá `--receipts` al comando de cada terminal para solicitar y devolver recibos autenticados. **Enviado** confirma los ecos de los fragmentos. **Entregado** indica una confirmación de la aplicación de destino, sin confirmar la lectura de una persona. El transporte intenta hasta tres veces la primera parte de texto y hasta cinco veces las siguientes. Una interrupción USB nunca reinicia el envío por su cuenta. Con la radio ocupada, esperá a que quede libre para enviar el siguiente texto.

Con **buzón activo**, una C3 que sigue alimentada puede recibir y hacer eco aun después de cerrar la terminal. Guarda las últimas 512 tramas de ocho bytes en RAM hasta reiniciarse. Una nueva sesión lee desde la más antigua disponible, por lo que pueden reaparecer mensajes anteriores. Una interrupción de alimentación elimina el buzón. Con firmware anterior, mantené la terminal abierta para recibir.

## Privacidad y pruebas

El código se ingresa sin eco en una terminal interactiva. El programa no acepta claves en argumentos ni lee mensajes de una tubería. No crea archivos de texto, claves ni transcripciones. Desactiva el historial de edición de líneas y usa la pantalla alternativa de la terminal. Los mensajes se muestran en texto claro durante la sesión. Una captura de pantalla, la grabación de la terminal o el portapapeles pueden conservarlos independientemente del cliente.

```sh
npm test --prefix cli
```

La suite usa SerialPortMock y terminales simuladas. Prueba la selección USB, el intercambio cifrado en ambas direcciones, el modo sin buzón, mensajes inválidos, desconexiones y cierre. Las pruebas de desarrollo se ejecutaron en macOS con Node.js 24. La compatibilidad física de este cliente con Linux y Windows queda pendiente de validación.
