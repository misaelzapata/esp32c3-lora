/* ESP32-C3, one peripheral per endpoint. Calls run in task context outside
 * radio capture/transmit windows. No remembered output state or remote pin IDs. */
#include "device_io.h"
#include "driver/gpio.h"
#include "driver/i2c_master.h"
#include "esp_adc/adc_oneshot.h"
#include "esp_rom_sys.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#define I2C_WAIT_MS 40

static device_io_config_t active;
static adc_oneshot_unit_handle_t adc;
static adc_channel_t channel;
static i2c_master_bus_handle_t bus;
static i2c_master_dev_handle_t sensor;

/* Exclude straps, flash, VDD_SPI, native USB and the UART to the S3. */
static bool allowed(uint8_t pin) {
    return pin <= 1 || (pin >= 3 && pin <= 7) || pin == 10;
}

bool device_io_valid(device_io_config_t cfg) {
    if (!allowed(cfg.pin)) return false;
    switch (cfg.kind) {
    case DEVICE_RELAY:
        /* GPIO6 (MTCK), GPIO7 (MTDO) and GPIO10 can pulse low at power-up. */
        return cfg.pin <= 5 && cfg.aux <= 1;
    case DEVICE_CONTACT:
        return cfg.aux <= 1;
    case DEVICE_ANALOG:
        return cfg.pin <= 4 && cfg.aux == 0;
    case DEVICE_SHT31:
    case DEVICE_AHT20:
    case DEVICE_BH1750:
        return allowed(cfg.aux) && cfg.pin != cfg.aux;
    default:
        return false;
    }
}

static bool digital_mode(device_io_config_t cfg, gpio_mode_t mode) {
    const gpio_config_t io = {
        .pin_bit_mask = UINT64_C(1) << cfg.pin,
        .mode = mode,
        .pull_up_en = cfg.aux ? GPIO_PULLUP_DISABLE : GPIO_PULLUP_ENABLE,
        .pull_down_en = cfg.aux ? GPIO_PULLDOWN_ENABLE : GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE
    };
    return gpio_config(&io) == ESP_OK;
}

void device_io_stop(void) {
    if (active.kind == DEVICE_RELAY) {
        /* gpio_reset_pin would force a pull-up, unsafe for active-high relays.
         * Keep a bias toward the inactive level after disconnecting the output. */
        gpio_set_level(active.pin, !active.aux);
        gpio_set_direction(active.pin, GPIO_MODE_INPUT);
    } else if (active.kind == DEVICE_CONTACT) {
        gpio_set_direction(active.pin, GPIO_MODE_DISABLE);
    }
    active = (device_io_config_t){0};
    if (adc && adc_oneshot_del_unit(adc) == ESP_OK) adc = NULL;
    if (sensor && i2c_master_bus_rm_device(sensor) == ESP_OK) sensor = NULL;
    if (bus && !sensor && i2c_del_master_bus(bus) == ESP_OK) bus = NULL;
}

bool device_io_set(bool on) {
    if (active.kind != DEVICE_RELAY) return false;
    const int level = on ? active.aux : !active.aux;
    if (gpio_set_level(active.pin, level) == ESP_OK) {
        esp_rom_delay_us(10);
        if (gpio_get_level(active.pin) == level) return true;
    }
    /* A failed drive or contradictory pin read cannot count as success. */
    device_io_stop();
    return false;
}

static bool start_adc(uint8_t pin) {
    adc_unit_t unit;
    if (adc_oneshot_io_to_channel(pin, &unit, &channel) != ESP_OK || unit != ADC_UNIT_1)
        return false;
    const adc_oneshot_unit_init_cfg_t init = {.unit_id = unit};
    const adc_oneshot_chan_cfg_t settings = {.atten = ADC_ATTEN_DB_12, .bitwidth = ADC_BITWIDTH_12};
    return adc_oneshot_new_unit(&init, &adc) == ESP_OK &&
           adc_oneshot_config_channel(adc, channel, &settings) == ESP_OK;
}

static bool start_i2c(device_io_config_t cfg) {
    const i2c_master_bus_config_t pins = {
        .i2c_port = -1,
        .sda_io_num = cfg.pin,
        .scl_io_num = cfg.aux,
        .clk_source = I2C_CLK_SRC_DEFAULT,
        .glitch_ignore_cnt = 7,
        .flags.enable_internal_pullup = true
    };
    const i2c_device_config_t settings = {
        .dev_addr_length = I2C_ADDR_BIT_LEN_7,
        .device_address = cfg.kind == DEVICE_SHT31 ? 0x44 : cfg.kind == DEVICE_AHT20 ? 0x38 : 0x23,
        .scl_speed_hz = 100000
    };
    return i2c_new_master_bus(&pins, &bus) == ESP_OK &&
           i2c_master_bus_add_device(bus, &settings, &sensor) == ESP_OK;
}

bool device_io_start(device_io_config_t cfg) {
    device_io_stop();
    if (adc || sensor || bus || !device_io_valid(cfg)) return false;
    bool ok;
    switch (cfg.kind) {
    case DEVICE_RELAY:
        /* First bias the pin as an input. Preload the inactive level before
         * enabling output, including when swapping active-high and active-low. */
        if (!digital_mode(cfg, GPIO_MODE_INPUT) ||
            gpio_set_level(cfg.pin, !cfg.aux) != ESP_OK ||
            !digital_mode(cfg, GPIO_MODE_INPUT_OUTPUT)) return false;
        active = cfg;
        return device_io_set(false);
    case DEVICE_CONTACT:
        ok = digital_mode(cfg, GPIO_MODE_INPUT);
        break;
    case DEVICE_ANALOG:
        ok = start_adc(cfg.pin);
        break;
    default:
        ok = start_i2c(cfg);
        break;
    }
    if (ok) active = cfg;
    else device_io_stop();
    return ok;
}

static void wait_ms(unsigned ms) {
    /* A task can call vTaskDelay just before the next tick. */
    vTaskDelay(pdMS_TO_TICKS(ms) + 1);
}

static uint8_t crc8(const uint8_t *p, unsigned n) {
    uint8_t crc = 0xff;
    while (n--) {
        crc ^= *p++;
        for (unsigned bit = 0; bit < 8; ++bit)
            crc = (uint8_t)((crc << 1) ^ (crc & 0x80 ? 0x31 : 0));
    }
    return crc;
}

static unsigned u16be(const uint8_t *p) {
    return ((unsigned)p[0] << 8) | p[1];
}

static bool measure(const uint8_t *cmd, size_t n, unsigned ms, uint8_t *response, size_t len) {
    if (i2c_master_transmit(sensor, cmd, n, I2C_WAIT_MS) != ESP_OK) return false;
    wait_ms(ms);
    return i2c_master_receive(sensor, response, len, I2C_WAIT_MS) == ESP_OK;
}

static bool sht31(int32_t *v) {
    const uint8_t cmd[] = {0x24, 0x00}; // one shot, high repeatability, no clock stretching
    uint8_t data[6];
    if (!measure(cmd, sizeof(cmd), 20, data, sizeof(data)) ||
        crc8(data, 2) != data[2] || crc8(data + 3, 2) != data[5]) return false;
    v[0] = (int32_t)((17500u * u16be(data) + 32767u) / 65535u) - 4500;
    v[1] = (int32_t)((10000u * u16be(data + 3) + 32767u) / 65535u);
    return true;
}

static bool aht20(int32_t *v) {
    uint8_t status;
    /* A one-byte read sends address byte 0x71 (0x38, read). */
    if (i2c_master_receive(sensor, &status, 1, I2C_WAIT_MS) != ESP_OK || (status & 0x80))
        return false;
    if (!(status & 0x08)) {
        const uint8_t init[] = {0xbe, 0x08, 0x00};
        if (!measure(init, sizeof(init), 12, &status, 1) || (status & 0x88) != 0x08)
            return false;
    }
    const uint8_t cmd[] = {0xac, 0x33, 0x00};
    uint8_t data[7];
    if (!measure(cmd, sizeof(cmd), 90, data, sizeof(data)) ||
        (data[0] & 0x88) != 0x08 || crc8(data, 6) != data[6]) return false;
    uint32_t rh = (u16be(data + 1) << 4) | (data[3] >> 4);
    uint32_t temp = ((data[3] & 15u) << 16) | u16be(data + 4);
    v[0] = (int32_t)((20000ULL * temp + 524288) >> 20) - 5000;
    v[1] = (int32_t)((10000ULL * rh + 524288) >> 20);
    return true;
}

static bool bh1750(int32_t *v) {
    const uint8_t cmd[] = {0x20}; // one-time high resolution, MTreg 69
    uint8_t data[2];
    if (!measure(cmd, sizeof(cmd), 185, data, sizeof(data))) return false;
    const unsigned raw = u16be(data);
    if (raw == 0xffff) return false; // saturated
    v[0] = (int32_t)((raw * 250u + 1u) / 3u);
    return true;
}

bool device_io_read(int32_t values[3]) {
    if (!values) return false;
    values[0] = values[1] = values[2] = 0;
    switch (active.kind) {
    case DEVICE_RELAY:
    case DEVICE_CONTACT:
        values[0] = gpio_get_level(active.pin) == active.aux;
        return true;
    case DEVICE_ANALOG: {
        int raw;
        if (adc_oneshot_read(adc, channel, &raw) != ESP_OK || raw < 0 || raw > 4095) return false;
        values[0] = raw;
        return true;
    }
    case DEVICE_SHT31: return sht31(values);
    case DEVICE_AHT20: return aht20(values);
    case DEVICE_BH1750: return bh1750(values);
    default: return false;
    }
}
