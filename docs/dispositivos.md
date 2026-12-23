# LoRaPhone · Una luz, un sensor o un repetidor

[English](devices.md) · [Instalar una C3](https://misaelzapata.github.io/esp32c3-lora/flash.html?next=devices) · [Abrir Dispositivos](https://misaelzapata.github.io/esp32c3-lora/devices.html) · [Cableado y pines](device-io.md)

**Para una luz necesitás dos C3.** Una hace de mando junto al teléfono o la computadora. La otra queda alimentada al lado del módulo de relé. El mando también sirve para el chat. La C3 del relé trabaja sola. Un tercer equipo puede repetir la señal.

```mermaid
flowchart LR
    Tel["Teléfono o navegador"] <-->|USB| M["C3 · Mando"]
    M <-->|Primer intento| C["C3 · Relé o sensor"]
    M <-.->|Si no hay respuesta| R["C3 · Repetidor"]
    R <-.->|Paquete cifrado| C
    C <-->|GPIO o I²C| P["Módulo de baja tensión"]
```

El teléfono puede tener el Wi-Fi apagado una vez cargada la app. Android usa USB OTG. Para iPhone hace falta la [app firmada](../ios/README.md), un [adaptador ESP32-S3 USB MIDI](../adapter/README.md) y la C3 de mando con alimentación. Prepará las placas previamente desde una computadora.

## Preparar las placas

1. Conectá por USB **una sola C3 dedicada**. Cerrá el monitor serie y el chat. En Chrome o Edge de escritorio abrí el [instalador](https://misaelzapata.github.io/esp32c3-lora/flash.html?next=devices) y elegí la placa. La placa necesita USB nativo de Espressif. **La instalación reemplaza la aplicación actual.**
2. Una placa en blanco recibe la aplicación, la tabla de particiones y el cargador de arranque. Si ya tiene la tabla compatible, descargá el respaldo de la aplicación antes de actualizar. El [instalador](../flash-src/README.md) protege el espacio de configuración NVS. Si la placa ya tenía un rol, comprobarlo evita cambiarlo por error.
3. Esperá **Instalación verificada**. Una C3 nueva inicia como **Mando y mensajes**. Apartá esta primera placa. Instalá el mismo firmware en la segunda.
4. Con la segunda placa conectada, abrí **Dispositivos → Configurar por USB → Conectar C3 por USB**. Usá una placa sin cargas conectadas. Elegí una sola función.

| Para qué | Función | Ejemplo |
| --- | --- | --- |
| Luz de prueba | Relé o sensor → Relé | Nombre «Patio», GPIO 3, nivel activo Alto |
| Puerta o pulsador | Relé o sensor → Contacto digital | GPIO 3, nivel Bajo, contacto seco a GND |
| Sensor analógico | Relé o sensor → Entrada analógica | GPIO 3, lectura cruda entre 0 y 4095 |
| Temperatura y humedad | Relé o sensor → SHT31 o AHT20 | SDA 3 y SCL 4 |
| Iluminación | Relé o sensor → BH1750 | SDA 3 y SCL 4 |
| Ampliar la ruta | Repetidor | Otra C3 encendida entre los extremos |
| Volver a usar una C3 en el teléfono | Mando y mensajes | Reemplaza el perfil del equipo |

5. Confirmá que desconectaste la carga. Con la placa encendida, mantené BOOT mientras tocás **Guardar en la C3** y soltalo al confirmar. Esto se usa solo al cambiar la función o los pines. El [botón BOOT durante el encendido](https://docs.espressif.com/projects/esptool/en/latest/esp32c3/advanced-topics/boot-mode-selection.html) tiene otra función. Si no se conecta, reconectá sin presionarlo.
6. Para un relé o sensor, elegí **Ver código de respaldo** y guardalo en privado. Ese código da permisos de propietario. Reconfigurar la C3 genera una clave nueva y deja sin efecto los permisos anteriores.
7. Con la alimentación desconectada, seguí el [esquema de conexiones](device-io.md). Usá módulos compatibles con lógica de 3,3 V, una resistencia externa para mantener el relé inactivo al arrancar y solo baja tensión. No conectes una carga directamente a un GPIO. Verificá el [comportamiento de los pines al encender](https://docs.espressif.com/projects/esp-hardware-design-guidelines/en/latest/esp32c3/schematic-checklist.html). El relé arranca apagado.
8. Dejá alimentado el equipo. Conectá la primera C3 al teléfono o la computadora y tocá **Conectar C3 por USB**. En otro navegador o en la app nativa, usá **Importar código → Agregar a mi lista**. Los códigos del chat y los del equipo son independientes.

## Usar y compartir

- **Consultar** muestra el valor recibido, la hora y la ruta. Cada acción pide una lectura nueva. No hay sondeo continuo. Con un relé también aparecen **Encender** y **Apagar** según el permiso. El resultado confirma el nivel del GPIO. Para comprobar la luz física hace falta un sensor independiente.
- El mando primero prueba el enlace directo. Si la C3 de mando informa que agotó la espera, hace un nuevo intento con hasta dos repetidores. El camino de vuelta usa la misma consulta. El repetidor no necesita los códigos. Este reenvío cubre las consultas y órdenes de equipos. Los mensajes del chat siguen siendo punto a punto.
- Un cambio incluye una consulta previa. Prevé hasta unos 30 s para leer y cerca de un minuto para cambiar un estado si hay que repetir ambos intercambios. Ante **Sin confirmar**, consultá antes de volver a enviar una orden. Una respuesta perdida puede dejar el relé en el estado solicitado.
- **Compartir**. Con el mando conectado, abrí el menú de tres puntos del equipo. Tocá **Actualizar → Crear invitación**, elegí **Solo lectura** o **Consultar y controlar** para un relé y luego **Autorizar y ver código**. Compartí el código en privado. Quien lo reciba usa **Importar código** en su propia app.
- **Revocar**. En el mismo menú, actualizá la lista y elegí **Revocar → Revocar por radio**. Esperá la confirmación. Se revocan todas las copias de esa invitación. **Quitar de mi lista** solo borra la copia local. Cada equipo admite cuatro permisos de invitado además del propietario.
- Restaurar el respaldo permite recuperar el equipo y consultar los permisos por radio. Los nombres y códigos de invitados solo están en el navegador que los creó. Si perdiste uno, revocalo y creá otro. Si perdiste el respaldo y el acceso de propietario, volvé a preparar el equipo por USB.

## Qué queda privado

La lista local muestra los equipos preparados o importados en ese navegador. Los equipos no anuncian su nombre ni una lista pública. Un código importado se valida en el equipo al consultar. Las invitaciones funcionan para cualquiera que tenga una copia. Las credenciales quedan en el navegador o en la app. En un teléfono compartido, cualquiera con acceso al mismo perfil puede usarlas.

Los comandos y respuestas usan AES-256-GCM con claves separadas. Los repetidores ven actividad, tiempos y datos de ruta temporales. El tráfico de radio es observable. La app guarda los registros cifrados en IndexedDB si está disponible. El [origen de la web](https://developer.mozilla.org/en-US/docs/Web/Security/Same-origin_policy) y sus scripts deben ser de confianza. Si la app indica almacenamiento temporal, guardá el respaldo antes de salir. La [NVS de esta compilación](https://docs.espressif.com/projects/esp-idf/en/latest/esp32c3/api-reference/storage/nvs_flash.html) no cifra la memoria frente a acceso físico. Conservá las placas y los códigos bajo tu control.

LoRaPhone usa su propio enlace SF6 a 2,4 GHz. El chat adopta el formato de texto y el límite de 233 bytes de Meshtastic. Estos nodos no se incorporan a una red Meshtastic ni a LoRaWAN.

[Protocolo y pruebas](device-protocol.md) · [Mensajería](../loraphone/README.md)
