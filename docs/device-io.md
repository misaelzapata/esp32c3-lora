# LoRaPhone · Relés y sensores / Relays and sensors

[Español](#español) · [English](#english) · [Web](../loraphone/devices.html) · [Firmware](../firmware/src/device_io.c)

| Equipo / Device | GPIO | Ajuste / Setting | Respuesta / Reading |
| --- | --- | --- | --- |
| Relé / Relay | 0, 1, 3, 4, 5 | Alto / High · Bajo / Low | GPIO activo / active GPIO (0, 1) |
| Contacto / Contact | 0, 1, 3, 4, 5, 6, 7, 10 | Alto / High · Bajo / Low | Contacto activo / active contact (0, 1) |
| [ADC1](https://docs.espressif.com/projects/esp-idf/en/v4.4.8/esp32c3/api-reference/peripherals/adc.html) | 0, 1, 3, 4 | 12 bits, 12 dB | 0–4095 |
| [SHT31](https://sensirion.com/media/documents/213E6A3B/6B29480F/Sensirion_Datasheet_SHT3x-DIS_EN.pdf) | SDA, SCL | `0x44` | °C, %RH |
| [AHT20](https://www.aosong.com/userfiles/files/media/Data%20Sheet%20AHT20.pdf) | SDA, SCL | `0x38` | °C, %RH |
| [BH1750](https://atta.szlcsc.com/upload/public/pdf/source/20160723/1469258984787.pdf) | SDA, SCL | `0x23` · ADDR → GND | lux |

```text
    Relé / Relay          Contacto / Contact        I²C 100 kHz
    Alto / High           Bajo / Low                SHT31, AHT20, BH1750

    GPIO3 ──┬── IN        GPIO3 ──o/ o── GND        GPIO3 ── SDA
            R                                       GPIO4 ── SCL
    GND ────┴── GND                                 3V3 ──── VCC
                                                    GND ──── GND
```

## Español

Usá una C3 como mando y otra para **una sola función**. Los dibujos son alternativas. Verificá el [pinout de la C3](https://docs.espressif.com/projects/esp-idf/en/latest/esp32c3/api-reference/peripherals/gpio.html) y las conexiones de tu placa. Trabajá sin tensión al cablear y usá sólo baja tensión en el banco. Desconectá la carga antes de instalar el firmware o cambiar la configuración.

1. En **Configurar por USB** elegí **Relé o sensor**, el equipo y sus GPIO. Para una luz con módulo activo en alto elegí GPIO3 y **Alto**. Con la placa encendida, mantené BOOT mientras pulsás **Guardar en la C3**.
2. **Relé**. Usá un módulo con entrada de 3,3 V y su alimentación indicada. Nunca conectes una bobina, una carga o la red eléctrica a un GPIO. La resistencia externa R mantiene la entrada apagada antes de que arranque el firmware. Conectala a GND para activo en alto o a 3V3 para activo en bajo. El firmware inicia y deja el relé apagado al cambiar la función. GPIO6, 7 y 10 quedan fuera por posibles [pulsos al encender](https://docs.espressif.com/projects/esp-hardware-design-guidelines/en/latest/esp32c3/schematic-checklist.html). Antes de conectar la carga, verificá con multímetro el encendido, apagado y reinicio. La respuesta confirma el nivel del GPIO. Para comprobar la carga se requiere realimentación independiente.
3. **Contacto y ADC**. Cerrá un contacto seco hacia GND para activo en bajo o hacia 3V3 para activo en alto. La entrada lleva una resistencia interna al nivel opuesto. ADC1 devuelve una lectura sin calibrar, con rango nominal de 0 a 2,5 V.
4. **Sensores**. Para [I²C](https://docs.espressif.com/projects/esp-idf/en/latest/esp32c3/api-reference/peripherals/i2c.html) elegí dos GPIO distintos de la fila Contacto y usá resistencias de subida a 3V3 si el módulo carece de ellas. Consultá el equipo desde el mando para verificar el cableado y la dirección. Si falla, revisá la alimentación, SDA, SCL y la dirección. Se descartan las muestras con CRC incorrecto en SHT31 y AHT20 y las lecturas saturadas en BH1750.

## English

Use one C3 as controller and a second C3 for **one function**. The diagrams show alternatives. Check the C3 pinout and your board's connections. Power down before wiring. Use low voltage only and disconnect the load before flashing or changing the configuration.

1. In **Configurar por USB**, select **Relé o sensor**, the device and its pins. For an active-high light module, choose GPIO3 and **Alto**. With the board running, hold BOOT and press **Guardar en la C3**.
2. **Relay**. Use a relay module with a 3.3 V logic input and its specified supply. Never drive a coil or load directly from a GPIO or connect mains. External resistor R holds the input off before firmware starts. Connect R to GND for active-high or 3V3 for active-low. Firmware starts with the relay off and switches it off before reconfiguration. GPIO6, 7 and 10 are excluded for possible power-up pulses. Test on, off and reset with a meter before attaching the load. The reply confirms the GPIO level. Verifying the load requires independent feedback.
3. **Contact and ADC**. Close a dry contact to GND for active-low or 3V3 for active-high. The internal resistor biases the input the other way. ADC1 returns a raw code over a nominal 0–2.5 V range.
4. **Sensors**. Choose two different pins from the Contact row for I²C. Add pull-ups to 3V3 if the module lacks them. Query the device from the controller to verify wiring and address. If a read fails, check power, SDA, SCL and the address. The driver rejects bad CRCs on SHT31 and AHT20 and saturated readings on BH1750.

### Pruebas / Tests

`python3 -m unittest tests.test_device_io -v`

Las pruebas simulan los periféricos. La temperatura, humedad y luz viajan en centésimas. Sólo se usan muestras válidas.

The tests simulate peripherals. Temperature, humidity and light use hundredths on the wire. Only successful reads carry valid data.
