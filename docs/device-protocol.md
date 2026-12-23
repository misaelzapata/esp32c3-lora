# LoRaPhone · LPD1

[Uso en español](dispositivos.md) · [English guide](devices.md) · [E/S · I/O](device-io.md) · [Cliente · Client](../loraphone/device-api.js) · [Firmware](../firmware/src/device_radio.h)

## Secuencia / Exchange

```mermaid
sequenceDiagram
    participant A as App
    participant G as C3 · Controller
    participant R as C3 · Repeater
    participant E as C3 · Endpoint
    A->>G: Read (sealed request)
    G->>E: Direct
    alt Direct reply
        E-->>G: Authenticated observation
    else Timeout
        G-->>A: NDTIMEOUT
        A->>G: Same request, allow up to two repeaters
        G->>R: Encrypted request
        R->>E: Same contents
        E-->>R: Encrypted reply
        R-->>G: Same contents
    end
    G-->>A: Sealed reply
    A->>A: Check reply and fresh challenge
    opt Explicit change
        A->>G: New command bound to challenge
        G->>E: Direct first, same fallback rules
        E->>E: Check permission, consume challenge, apply, read back
        E-->>G: Authenticated result
        G-->>A: Sealed reply
    end
```

**ES.** Una consulta informa el estado en ese momento. Cada cambio comienza con otra consulta. La C3 solo acepta un cambio con el permiso correspondiente y una confirmación reciente de la misma credencial. Las respuestas se autentican en el cliente. Un tiempo de espera vencido deja el resultado sin confirmar. El número de repetidores indica la ruta informada por el mando y no sirve como prueba de identidad. Si el equipo llega a recibir el pedido directo y se pierde su respuesta, el reintento puede recuperar esa misma lectura.

**EN.** A read reports the state at that moment. Each change starts with another read. The endpoint requires the matching permission and a recent challenge for that credential. The client authenticates the reply. A timeout leaves the result unconfirmed. The hop count is routing information from the controller and cannot establish identity. If the endpoint receives the direct request but the reply is lost, the fallback can recover the same observation.

## Contrato / Contract

| Parte / Part | Español | English |
| --- | --- | --- |
| USB | `ND?` consulta el rol. `NDSET` requiere USB nativo, BOOT y el instalador de roles. La app móvil admite consultas y órdenes cifradas. | `ND?` reads the role. `NDSET` requires native USB, BOOT and the commissioning client. The mobile bridge supports queries and encrypted operations. |
| NVS | Un perfil verificado por placa. Se escribe al cambiar de rol, configurar el equipo o modificar permisos. El relé se inicia apagado. | One verified profile per board. Writes occur on commissioning, role change or permission edits. Relay state starts off. |
| `LPD1` | El respaldo incluye nombre, tipo, GPIO, nivel o segundo pin, rol y clave. Una invitación tiene su propia clave y omite el cableado. La suma de control detecta errores de copia. | A backup contains name, kind, pins or active level, role and key. Each invitation has its own key and omits wiring. The checksum detects copying mistakes. |
| Acceso / Access | Un propietario y cuatro permisos independientes. Solo los relés admiten invitados con control. La autoridad sobre cada permiso reside en la C3 del equipo. | One owner and four independent guest permissions. Only relays support guest control. The endpoint C3 enforces each permission. |
| Cifrado / Encryption | AES-256-GCM. Claves distintas para cada sentido, derivadas mediante HMAC-SHA-256. IV aleatorio de 12 bytes, contenido de 14 bytes y etiqueta de 16 bytes. La respuesta autentica también el IV de la consulta. | AES-256-GCM. Distinct command and reply keys derived with HMAC-SHA-256. A 12-byte random IV, 14-byte payload and 16-byte tag. The reply also authenticates the request IV. |
| Tiempo / Timing | Confirmación de un solo uso durante 90 s. Se descarta al reiniciar o reemplazar el permiso. La última respuesta por credencial se conserva 45 s para reintentar el mismo intercambio. | Single-use challenge valid for 90 s. Reboot and permission replacement discard it. The last reply for each credential is cached for 45 s to retry the same exchange. |
| Radio | SF6 a 2441,4 MHz, ancho de banda de 812,5 kHz. Diez fragmentos de datos de cinco bytes y un fragmento de paridad XOR permiten recuperar una ausencia. La comprobación de integridad del paquete solo ayuda a reconstruirlo. | SF6 at 2441.4 MHz, 812.5 kHz bandwidth. Ten five-byte data fragments and one XOR parity fragment tolerate one missing fragment. The packet checksum is for reassembly only. |
| Repetidores / Repeaters | Los nodos recuerdan una ruta temporal, esperan antes de repetir y evitan enviar dos veces la misma respuesta. Hasta dos repetidores por consulta. Sin catálogo, claves del equipo ni almacenamiento de mensajes en ellos. | Nodes remember a temporary path, wait before relaying and suppress duplicate replies. Up to two repeaters per query. They store no directory, device credentials or chat messages. |

Las claves del equipo usan [Web Crypto](https://developer.mozilla.org/en-US/docs/Web/API/AesGcmParams) en el cliente y PSA Crypto en la C3. La copia del navegador usa una clave local no exportable de Web Crypto. Los permisos no aíslan a personas que usan el mismo perfil del navegador. Tratá el respaldo como una llave del equipo. El [almacenamiento de la C3](https://docs.espressif.com/projects/esp-idf/en/latest/esp32c3/api-reference/storage/nvs_flash.html) no incluye cifrado físico de la flash en esta compilación.

The client uses [Web Crypto](https://developer.mozilla.org/en-US/docs/Web/API/AesGcmParams) and the C3 uses PSA Crypto. Browser records use a non-extractable local Web Crypto key. Permissions cannot separate people using the same browser profile. Treat a backup as an owner key. This build does not enable flash encryption for [C3 storage](https://docs.espressif.com/projects/esp-idf/en/latest/esp32c3/api-reference/storage/nvs_flash.html).

[Formato y validación del cliente / Client encoding](../loraphone/device-crypto.js) · [Operaciones criptográficas / Crypto operations](../firmware/src/device_crypto.c) · [Permisos / Permissions](../firmware/src/device_endpoint.h) · [Ruta / Routing](../firmware/src/device_mesh.h)

## Verificación local / Local checks

Desde la raíz, con Node 22+, Python 3.10+, C11, headers OpenSSL y Playwright con Chrome. Los pasos del navegador suponen Playwright instalado globalmente.

Run at the repository root with Node 22+, Python 3.10+, C11, OpenSSL headers and Playwright with Chrome. The browser commands assume a global Playwright installation.

```sh
python3 -m unittest tests.test_device_host tests.test_device_io tests.test_modem
node --test loraphone/tests/devices.test.js
NODE_PATH="$(npm root -g)" node tests/device-integration/browser.cjs
NODE_PATH="$(npm root -g)" node tests/device-ui/browser.cjs
NODE_PATH="$(npm root -g)" node tests/device-ui/navigation.cjs
```

**ES.** El [ensayo de señal](../tests/test_modem.py) usa ondas sintéticas con ruido, desfase de frecuencia y hasta un fragmento perdido. El [host C](../tests/device-host/README.md) ejecuta el flujo de producción con reloj, radio, NVS y periféricos simulados. Verifica el formato con dos clientes, recuperación después de perder la confirmación, permisos, revocación, sensores y rutas de cero a dos repetidores. [Chrome](../tests/device-integration/README.md) conecta dos perfiles a ese host mediante Web Serial simulado. Las pruebas de pantalla y caché también se ejecutaron en WebKit. Son pruebas de software. La medición de [mensajes en placas físicas](loraphone-hardware.md) pertenece al chat.

**EN.** The [waveform test](../tests/test_modem.py) feeds the receiver synthetic signals with noise, carrier offsets and up to one missing fragment. The [C host](../tests/device-host/README.md) runs production logic using a virtual clock, radio, NVS and peripherals. It covers the format with two clients, lost acknowledgements, permissions, revocation, sensors and paths with zero to two repeaters. [Chrome](../tests/device-integration/README.md) connects two profiles to that host over emulated Web Serial. UI and cache checks also ran in WebKit. These are software tests. The [physical messaging measurements](loraphone-hardware.md) apply to chat.
