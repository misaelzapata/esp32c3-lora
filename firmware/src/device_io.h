/* Single endpoint managed by the LoRaPhone serial/radio task. */
#pragma once
#include <stdbool.h>
#include <stdint.h>

enum {
    DEVICE_RELAY = 1, DEVICE_CONTACT, DEVICE_ANALOG, DEVICE_SHT31, DEVICE_AHT20, DEVICE_BH1750
};

/* pin/aux = GPIO and active level, ADC1 GPIO and zero, or I2C SDA and SCL. */
typedef struct { uint8_t kind, pin, aux; } device_io_config_t;

bool device_io_valid(device_io_config_t cfg);
/* Starting or replacing a function first releases the previous one, relay off.
 * A true result configures the peripheral. Actual sensor presence requires a read. */
bool device_io_start(device_io_config_t cfg);
void device_io_stop(void);
/* All values are zeroed on failure. Callers must check the return value.
 * [0] = logical input/output, raw ADC, hundredths of °C or hundredths of lux.
 * [1] = hundredths of %RH for climate sensors. Unused fields are zero. */
bool device_io_read(int32_t values[3]);
/* Only for a configured relay. Checks the GPIO level, not the load. */
bool device_io_set(bool on);
