/* Fixed input fixtures below the production GPIO, ADC1 and I2C driver logic. */
#include "driver/gpio.h"
#include "driver/i2c_master.h"
#include "esp_adc/adc_oneshot.h"
#include "esp_rom_sys.h"
#include <assert.h>
#include <string.h>

bool boot_pressed;
static struct { int level, contact; gpio_mode_t mode; } pins[11];

esp_err_t gpio_config(const gpio_config_t *cfg) {
    for (unsigned i = 0; i < 11; ++i) if (cfg->pin_bit_mask == (1u << i)) {
        pins[i].mode = cfg->mode;
        pins[i].contact = cfg->pull_down_en; /* closed dry contact */
        return ESP_OK;
    }
    return ESP_FAIL;
}

esp_err_t gpio_set_direction(gpio_num_t pin, gpio_mode_t mode) {
    assert(pin >= 0 && pin <= 10);
    pins[pin].mode = mode;
    return ESP_OK;
}

esp_err_t gpio_set_level(gpio_num_t pin, uint32_t level) {
    assert(pin >= 0 && pin <= 10 && level <= 1);
    pins[pin].level = (int)level;
    return ESP_OK;
}

int gpio_get_level(gpio_num_t pin) {
    assert(pin >= 0 && pin <= 10);
    if (pin == 9) return !boot_pressed;
    return pins[pin].mode == GPIO_MODE_INPUT ? pins[pin].contact : pins[pin].level;
}

void esp_rom_delay_us(uint32_t us) { (void)us; }

static struct fake_adc { int channel; } adc1;
esp_err_t adc_oneshot_io_to_channel(int pin, adc_unit_t *unit, adc_channel_t *channel) {
    assert(pin >= 0 && pin < 5);
    *unit = ADC_UNIT_1;
    *channel = pin;
    return ESP_OK;
}

esp_err_t adc_oneshot_new_unit(const adc_oneshot_unit_init_cfg_t *cfg, adc_oneshot_unit_handle_t *adc) {
    assert(cfg->unit_id == ADC_UNIT_1);
    *adc = &adc1;
    return ESP_OK;
}

esp_err_t adc_oneshot_config_channel(adc_oneshot_unit_handle_t adc, adc_channel_t channel,
                                     const adc_oneshot_chan_cfg_t *cfg) {
    assert(adc == &adc1 && cfg->bitwidth == ADC_BITWIDTH_12);
    adc->channel = channel;
    return ESP_OK;
}

esp_err_t adc_oneshot_read(adc_oneshot_unit_handle_t adc, adc_channel_t channel, int *raw) {
    assert(adc == &adc1 && adc->channel == channel);
    *raw = 2345;
    return ESP_OK;
}

esp_err_t adc_oneshot_del_unit(adc_oneshot_unit_handle_t adc) {
    assert(adc == &adc1);
    return ESP_OK;
}

static struct fake_bus { bool active; } i2c;
static struct fake_sensor { int address; } module;
esp_err_t i2c_new_master_bus(const i2c_master_bus_config_t *cfg, i2c_master_bus_handle_t *bus) {
    assert(!i2c.active && cfg->sda_io_num != cfg->scl_io_num);
    i2c.active = true;
    *bus = &i2c;
    return ESP_OK;
}

esp_err_t i2c_master_bus_add_device(i2c_master_bus_handle_t bus, const i2c_device_config_t *cfg,
                                    i2c_master_dev_handle_t *sensor) {
    assert(bus == &i2c && bus->active && cfg->scl_speed_hz == 100000);
    module.address = cfg->device_address;
    *sensor = &module;
    return ESP_OK;
}

esp_err_t i2c_del_master_bus(i2c_master_bus_handle_t bus) {
    assert(bus == &i2c && !module.address);
    bus->active = false;
    return ESP_OK;
}

esp_err_t i2c_master_bus_rm_device(i2c_master_dev_handle_t sensor) {
    assert(sensor == &module);
    sensor->address = 0;
    return ESP_OK;
}

esp_err_t i2c_master_transmit(i2c_master_dev_handle_t sensor, const uint8_t *command, size_t n, int timeout) {
    assert(sensor == &module && i2c.active && timeout > 0 && n > 0);
    if ((sensor->address == 0x44 && n == 2 && command[0] == 0x24) ||
        (sensor->address == 0x38 && n == 3 && command[0] == 0xac) ||
        (sensor->address == 0x23 && n == 1 && command[0] == 0x20)) return ESP_OK;
    return ESP_FAIL;
}

esp_err_t i2c_master_receive(i2c_master_dev_handle_t sensor, uint8_t *response, size_t n, int timeout) {
    static const uint8_t sht31[] = {0x64,0x4b,0x80,0x92,0x8f,0x41};
    static const uint8_t aht20[] = {0x18,0xcd,0x70,0xa3,0x80,0x00,0x58};
    static const uint8_t bh1750[] = {0x05,0xc9};
    assert(sensor == &module && i2c.active && timeout > 0);
    if (sensor->address == 0x44 && n == sizeof(sht31)) memcpy(response, sht31, n);
    else if (sensor->address == 0x38 && (n == 1 || n == sizeof(aht20))) memcpy(response, aht20, n);
    else if (sensor->address == 0x23 && n == sizeof(bh1750)) memcpy(response, bh1750, n);
    else return ESP_FAIL;
    return ESP_OK;
}
