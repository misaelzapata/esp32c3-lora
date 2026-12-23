# LoRaPhone · Host de prueba / Firmware host

```sh
tests/device-host/build.sh build/devices/host
printf 'LORA?\nND?\nTEST HOPS 2\n' | build/devices/host
python3 -m unittest tests.test_device_host -v
```

**ES**. Requiere un compilador C11 y OpenSSL con headers de `libcrypto`. Las pruebas usan Python 3 y Node.js. Se activan ASan y UBSan cuando el compilador los admite. `SANITIZE=1` exige ambos y `SANITIZE=0` los deshabilita. Usá sólo claves de prueba. El proceso ejecuta el firmware de dispositivos, con OpenSSL en lugar de PSA, registros de sensores simulados, almacenamiento en memoria y tiempo virtual. No abre el USB ni mide radiofrecuencia, alcance o tiempos reales.

**EN**. Build with a C11 compiler and OpenSSL `libcrypto` development headers. The tests use Python 3 and Node.js. The build detects ASan and UBSan support. Set `SANITIZE=1` to require both or `SANITIZE=0` to disable them. Use disposable test keys only. The process runs device firmware with OpenSSL in place of PSA, simulated sensor registers, in-memory storage and virtual time. It never opens USB or measures RF, range or real timing.

## Protocolo / Protocol

Una petición por línea de stdin y una respuesta por línea de stdout. One request per stdin line and one response per stdout line.

| Comando / Command | Comportamiento / Behavior |
| --- | --- |
| `LORA?`, `ND?` | Identidad y función seleccionada / identity and selected role |
| `NDSET G`, `NDSET F`, `NDSET O kkppaa <64 hex>` | Reemplaza la única placa guardada / replaces the sole saved target |
| `NDQ 0 <84 hex>`, `NDQ 2 <84 hex>` | Mando independiente / independent gateway → `NDR <hops> <84 hex>`, `NDTIMEOUT` |
| `TEST BOARD gateway`, `TEST BOARD device` | Cambia sólo la vista de `ND?` hasta `NDSET` / switches only the `ND?` view until `NDSET` |
| `TEST HOPS 0`, `1`, `2`, `3` | Directo, uno o dos repetidores, sin ruta / direct, one or two repeaters, unreachable |
| `TEST BOOT 0`, `1` | Simula soltar o pulsar BOOT para cada `NDSET` / release or hold BOOT for each `NDSET` |
| `TEST SAVE 0`, `1` | Falla o permite guardar / fail or allow NVS commits |
| `TEST IO 0`, `1` | Deshabilita o habilita las operaciones de E/S / disable or enable hardware operations |
| `TEST TIME <ms>` | Suma milisegundos al reloj virtual / adds milliseconds to the virtual clock |
| `TEST REBOOT` | Conserva perfil y permisos, borra sesiones y apaga el relé / retain profile and grants, clear sessions and turn relay off |

`TEST` → `OK` / `ERR test`. Valores iniciales / defaults · `HOPS 0`, `BOOT 1`, `SAVE 1`, `IO 1`, `ND 1 gateway`.

| Equipo / Device | Enteros / Wire integers | Lectura / Reading |
| --- | --- | --- |
| Relé / Relay | 0, 1 | OFF, ON |
| Contacto / Contact | 1 | Cerrado / Closed |
| ADC1 | 2345 | 2345 |
| SHT31 | 2356, 5725 | 23.56 °C, 57.25 %RH |
| AHT20 | −625, 8025 | −6.25 °C, 80.25 %RH |
| BH1750 | 123417 | 1234.17 lx |
