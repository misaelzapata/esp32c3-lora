/* Exercise the production device_io.c through a deterministic fake ESP-IDF.
 * A fake GPIO tracks the output latch separately from the actual pin. */
#include "device_io.h"
#include "driver/gpio.h"
#include "driver/i2c_master.h"
#include "esp_adc/adc_oneshot.h"
#include "esp_rom_sys.h"
#include "freertos/task.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

enum fault {
    NONE, GPIO_INPUT, GPIO_OUTPUT, GPIO_WRITE, ADC_MAP, ADC_OTHER, ADC_CREATE, ADC_CONFIG, ADC_READ, ADC_FREE,
    BUS_CREATE, SENSOR_ADD, SENSOR_REMOVE, BUS_FREE, TX_ERROR, RX_ERROR
};
static enum fault fail;
static bool inject(enum fault f) {
    if (fail != f) return false;
    fail = NONE;
    return true;
}

static struct {
    gpio_mode_t mode;
    int latch, pull, level;
    bool external;
} pins[11];
static unsigned writes, modes;
static const uint8_t valid_pins[] = {0, 1, 3, 4, 5, 6, 7, 10};
static bool digital(unsigned pin) {
    for (size_t i = 0; i < sizeof(valid_pins); ++i) if (valid_pins[i] == pin) return true;
    return false;
}

esp_err_t gpio_config(const gpio_config_t *cfg) {
    assert(cfg->intr_type == GPIO_INTR_DISABLE);
    assert(cfg->pull_up_en + cfg->pull_down_en == 1);
    unsigned pin = 0;
    while (pin < 11 && !(cfg->pin_bit_mask & (1ULL << pin))) ++pin;
    assert(digital(pin) && cfg->pin_bit_mask == (1ULL << pin));
    if (cfg->mode == GPIO_MODE_INPUT_OUTPUT) {
        /* Enabling output before loading the idle latch is a real glitch. */
        assert(pins[pin].mode == GPIO_MODE_INPUT);
        assert(pins[pin].latch == cfg->pull_up_en);
        if (inject(GPIO_OUTPUT)) return ESP_FAIL;
    } else {
        assert(cfg->mode == GPIO_MODE_INPUT);
        if (inject(GPIO_INPUT)) return ESP_FAIL;
    }
    ++modes;
    pins[pin].mode = cfg->mode;
    pins[pin].pull = cfg->pull_up_en;
    return ESP_OK;
}

esp_err_t gpio_set_direction(gpio_num_t pin, gpio_mode_t mode) {
    assert(digital(pin) && mode != GPIO_MODE_INPUT_OUTPUT);
    if (pins[pin].mode == GPIO_MODE_INPUT_OUTPUT) assert(pins[pin].latch == pins[pin].pull);
    pins[pin].mode = mode;
    ++modes;
    return ESP_OK;
}

esp_err_t gpio_set_level(gpio_num_t pin, uint32_t level) {
    assert(digital(pin) && level <= 1);
    if (inject(GPIO_WRITE)) return ESP_FAIL;
    pins[pin].latch = (int)level;
    ++writes;
    return ESP_OK;
}

int gpio_get_level(gpio_num_t pin) {
    assert(digital(pin) && pins[pin].mode != GPIO_MODE_DISABLE);
    if (pins[pin].external) return pins[pin].level;
    return pins[pin].mode == GPIO_MODE_INPUT_OUTPUT ? pins[pin].latch : pins[pin].pull;
}
void esp_rom_delay_us(uint32_t us) { assert(us && us <= 100); }

static struct fake_adc { bool claimed; int pin, raw; } converter;
esp_err_t adc_oneshot_io_to_channel(int pin, adc_unit_t *unit, adc_channel_t *channel) {
    assert(digital(pin) && pin <= 4);
    if (inject(ADC_MAP)) return ESP_FAIL;
    *unit = inject(ADC_OTHER) ? ADC_UNIT_2 : ADC_UNIT_1;
    converter.pin = *channel = pin;
    return ESP_OK;
}
esp_err_t adc_oneshot_new_unit(const adc_oneshot_unit_init_cfg_t *cfg, adc_oneshot_unit_handle_t *adc) {
    assert(!converter.claimed && cfg->unit_id == ADC_UNIT_1);
    if (inject(ADC_CREATE)) return ESP_FAIL;
    converter.claimed = true;
    *adc = &converter;
    return ESP_OK;
}
esp_err_t adc_oneshot_config_channel(adc_oneshot_unit_handle_t adc, adc_channel_t channel,
                                     const adc_oneshot_chan_cfg_t *cfg) {
    assert(adc == &converter && adc->claimed && channel == converter.pin);
    assert(cfg->atten == ADC_ATTEN_DB_12 && cfg->bitwidth == ADC_BITWIDTH_12);
    return inject(ADC_CONFIG) ? ESP_FAIL : ESP_OK;
}
esp_err_t adc_oneshot_read(adc_oneshot_unit_handle_t adc, adc_channel_t channel, int *raw) {
    assert(adc == &converter && adc->claimed && channel == converter.pin);
    *raw = adc->raw;
    return inject(ADC_READ) ? ESP_FAIL : ESP_OK;
}
esp_err_t adc_oneshot_del_unit(adc_oneshot_unit_handle_t adc) {
    assert(adc == &converter && adc->claimed);
    if (inject(ADC_FREE)) return ESP_FAIL;
    adc->claimed = false;
    return ESP_OK;
}

static struct fake_bus { bool active; int sda, scl; } pins_i2c;
static struct fake_sensor { bool active; int address; } peripheral;
static unsigned wait_ticks, writes_i2c, reads_i2c;
static uint8_t status = 0x08, calibrated = 0x08, response[7], reg;
static size_t response_len;

esp_err_t i2c_new_master_bus(const i2c_master_bus_config_t *cfg, i2c_master_bus_handle_t *bus) {
    assert(!pins_i2c.active && !peripheral.active && cfg->i2c_port == -1);
    assert(cfg->clk_source == I2C_CLK_SRC_DEFAULT && cfg->glitch_ignore_cnt == 7);
    assert(cfg->flags.enable_internal_pullup && cfg->sda_io_num != cfg->scl_io_num);
    assert(digital(cfg->sda_io_num) && digital(cfg->scl_io_num));
    if (inject(BUS_CREATE)) return ESP_FAIL;
    pins_i2c = (struct fake_bus){true, cfg->sda_io_num, cfg->scl_io_num};
    *bus = &pins_i2c;
    return ESP_OK;
}
esp_err_t i2c_master_bus_add_device(i2c_master_bus_handle_t bus, const i2c_device_config_t *cfg,
                                    i2c_master_dev_handle_t *sensor) {
    assert(bus == &pins_i2c && bus->active && !peripheral.active);
    assert(cfg->dev_addr_length == I2C_ADDR_BIT_LEN_7 && cfg->scl_speed_hz == 100000);
    if (inject(SENSOR_ADD)) return ESP_FAIL;
    peripheral = (struct fake_sensor){true, cfg->device_address};
    *sensor = &peripheral;
    return ESP_OK;
}
esp_err_t i2c_master_bus_rm_device(i2c_master_dev_handle_t sensor) {
    assert(sensor == &peripheral && sensor->active && pins_i2c.active);
    if (inject(SENSOR_REMOVE)) return ESP_FAIL;
    sensor->active = false;
    reg = 0;
    return ESP_OK;
}
esp_err_t i2c_del_master_bus(i2c_master_bus_handle_t bus) {
    assert(bus == &pins_i2c && bus->active && !peripheral.active);
    if (inject(BUS_FREE)) return ESP_FAIL;
    bus->active = false;
    return ESP_OK;
}
void vTaskDelay(TickType_t ticks) { wait_ticks += ticks; }
esp_err_t i2c_master_transmit(i2c_master_dev_handle_t sensor, const uint8_t *cmd, size_t n, int timeout) {
    assert(sensor == &peripheral && sensor->active && timeout > 0 && timeout <= 100);
    if (sensor->address == 0x44) assert(n == 2 && !memcmp(cmd, "\x24\x00", n));
    else if (sensor->address == 0x38)
        assert(n == 3 && (!memcmp(cmd, "\xbe\x08\x00", n) || !memcmp(cmd, "\xac\x33\x00", n)));
    else assert(sensor->address == 0x23 && n == 1 && cmd[0] == 0x20);
    ++writes_i2c;
    if (inject(TX_ERROR)) return ESP_FAIL;
    wait_ticks = 0;
    reg = cmd[0];
    return ESP_OK;
}
esp_err_t i2c_master_receive(i2c_master_dev_handle_t sensor, uint8_t *dst, size_t n, int timeout) {
    assert(sensor == &peripheral && sensor->active && timeout > 0 && timeout <= 100);
    ++reads_i2c;
    if (inject(RX_ERROR)) {
        reg = 0;
        return ESP_FAIL;
    }
    if (n == 1) {
        assert(sensor->address == 0x38);
        assert(!reg || (reg == 0xbe && wait_ticks > 10));
        dst[0] = reg ? calibrated : status;
    } else {
        assert(n == response_len && n <= sizeof(response));
        if (reg == 0x24) assert(wait_ticks > 15 && n == 6);
        else if (reg == 0xac) assert(wait_ticks > 80 && n == 7);
        else assert(reg == 0x20 && wait_ticks > 180 && n == 2);
        memcpy(dst, response, n);
    }
    reg = 0;
    return ESP_OK;
}

#define CFG(kind, pin, aux) ((device_io_config_t){kind, pin, aux})
static void expect(int32_t first, int32_t second) {
    int32_t values[3] = {11, 22, 33};
    assert(device_io_read(values));
    assert(values[0] == first && values[1] == second && values[2] == 0);
}
static void unavailable(void) {
    int32_t v[3] = {11, 22, 33};
    assert(!device_io_read(v));
    assert(!v[0] && !v[1] && !v[2]);
}
static void stopped(void) {
    unavailable();
    assert(!device_io_set(true) && !device_io_set(false));
    assert(!pins_i2c.active && !peripheral.active && !converter.claimed);
    for (unsigned pin = 0; pin < 11; ++pin) assert(pins[pin].mode != GPIO_MODE_INPUT_OUTPUT);
}
static void sample(const uint8_t *raw, size_t n) {
    assert(n <= sizeof(response));
    memcpy(response, raw, n);
    response_len = n;
}

static void configs(void) {
    unsigned count = 0;
    for (unsigned kind = 0; kind < 256; ++kind) {
        for (unsigned pin = 0; pin < 256; ++pin) {
            for (unsigned aux = 0; aux < 256; ++aux) {
                const bool expected = digital(pin) && (
                    (kind == 1 && pin <= 5 && aux < 2) ||
                    (kind == 2 && aux < 2) ||
                    (kind == 3 && pin < 5 && aux == 0) ||
                    (kind >= 4 && kind <= 6 && digital(aux) && aux != pin));
                const device_io_config_t c = CFG(kind,pin,aux);
                assert(device_io_valid(c) == expected);
                if (expected) ++count;
            }
        }
    }
    assert(count == 198);
    for (unsigned pin = 0; pin < 256; ++pin) {
        if (!digital(pin)) {
            assert(!device_io_start(CFG(DEVICE_RELAY,pin,1)));
            assert(!device_io_start(CFG(DEVICE_BH1750,1,pin)));
        }
        assert(!device_io_start(CFG(DEVICE_SHT31,pin,pin)));
        assert(!device_io_start(CFG(DEVICE_CONTACT,pin,2)));
    }
    assert(!modes && !writes && !writes_i2c);
    assert(!device_io_read(NULL));
    stopped();
}

static void digital_pins(void) {
    for (size_t i = 0; i < sizeof(valid_pins); ++i) {
        const unsigned pin = valid_pins[i];
        for (int on = 0; on <= 1; ++on) {
            pins[pin].latch = on;
            const device_io_config_t relay = CFG(DEVICE_RELAY,pin,on);
            if (pin <= 5) {
                assert(device_io_start(relay));
                expect(0,0);
                assert(device_io_set(true) && gpio_get_level(pin) == on);
                expect(1,0);
                assert(device_io_set(false) && gpio_get_level(pin) == !on);
                assert(device_io_set(true));
                /* A restart must not retain the previous ON state. */
                assert(device_io_start(relay));
                expect(0,0);
                assert(device_io_set(true));
                device_io_stop();
                assert(gpio_get_level(pin) == !on && pins[pin].mode == GPIO_MODE_INPUT);
                assert(device_io_start(relay));
                assert(device_io_set(true));
                assert(device_io_start(CFG(DEVICE_RELAY,pin,!on)));
                expect(0,0);
                assert(gpio_get_level(pin) == on);
                device_io_stop();
            } else {
                unsigned prior = writes;
                assert(!device_io_start(relay));
                assert(writes == prior);
            }
            unsigned before = writes;
            assert(device_io_start(CFG(DEVICE_CONTACT,pin,on)));
            expect(0,0);
            pins[pin].level = on;
            pins[pin].external = true;
            expect(1,0);
            assert(!device_io_set(false));
            pins[pin].external = false;
            expect(0,0);
            device_io_stop();
            assert(writes == before);
        }
    }
    stopped();
}

static void digital_failure(void) {
    const device_io_config_t relay = CFG(DEVICE_RELAY,4,0);
    for (int f = GPIO_INPUT; f <= GPIO_WRITE; ++f) {
        fail = f;
        assert(!device_io_start(relay));
        stopped();
    }
    assert(device_io_start(relay));
    fail = GPIO_WRITE;
    assert(!device_io_set(true));
    stopped();
    /* Read the actual pin and reject an output that did not change. */
    assert(device_io_start(relay));
    pins[4].external = true;
    pins[4].level = 1;
    assert(!device_io_set(true));
    stopped();
    pins[4].level = 0;
    assert(!device_io_start(relay));
    stopped();
    pins[4].external = false;
    assert(device_io_start(relay));
    assert(device_io_set(true));
    assert(!device_io_start(CFG(DEVICE_RELAY,9,1)));
    stopped();
}

static void analog(void) {
    for (int pin = 0; pin < 5; ++pin) {
        if (pin == 2) continue;
        assert(device_io_start(CFG(DEVICE_ANALOG,pin,0)));
        assert(converter.pin == pin && converter.claimed);
        assert(!device_io_set(true));
        converter.raw = 0; expect(0,0);
        converter.raw = 2310; expect(2310,0);
        converter.raw = 4095; expect(4095,0);
        fail = ADC_READ; unavailable();
        converter.raw = 4096; unavailable();
        converter.raw = -1; unavailable();
    }
    device_io_stop();
    for (int f = ADC_MAP; f <= ADC_CONFIG; ++f) {
        fail = f;
        assert(!device_io_start(CFG(DEVICE_ANALOG,1,0)));
        stopped();
    }
    assert(device_io_start(CFG(DEVICE_ANALOG,1,0)));
    fail = ADC_FREE;
    assert(!device_io_start(CFG(DEVICE_RELAY,1,1)));
    assert(converter.claimed && !writes);
    device_io_stop();
    stopped();
}

static void climate_sht(void) {
    assert(device_io_start(CFG(DEVICE_SHT31,0,1)));
    assert(peripheral.address == 0x44 && pins_i2c.sda == 0 && pins_i2c.scl == 1);
    sample((const uint8_t[]){0x66,0x66,0x93,0x80,0x00,0xa2},6);
    expect(2500,5000);
    for (unsigned bit = 0; bit < 48; ++bit) {
        response[bit/8] ^= 1u << (bit % 8);
        unavailable();
        response[bit/8] ^= 1u << (bit % 8);
    }
    sample((const uint8_t[]){0x12,0x34,0x37,0xbe,0xef,0x92},6);
    expect(-3256,7458);
    assert(!device_io_set(true));
    device_io_stop();
    stopped();
}

static void climate_aht(void) {
    assert(device_io_start(CFG(DEVICE_AHT20,10,6)));
    assert(peripheral.address == 0x38 && pins_i2c.sda == 10 && pins_i2c.scl == 6);
    sample((const uint8_t[]){0x08,0x80,0x00,0x06,0x00,0x00,0xa6},7);
    status = 0x80; unavailable();
    assert(!writes_i2c);
    status = calibrated = 0x00; unavailable();
    assert(writes_i2c == 1);
    calibrated = 0x08; expect(2500,5000);
    assert(writes_i2c == 3);
    status = 0x08;
    for (unsigned bit = 0; bit < 56; ++bit) {
        response[bit/8] ^= 1u << (bit % 8);
        unavailable();
        response[bit/8] ^= 1u << (bit % 8);
    }
    /* Correct checksum alone cannot rescue a busy or uncalibrated frame. */
    sample((const uint8_t[]){0x88,0xab,0xcd,0xe3,0x45,0x67,0xb3},7); unavailable();
    sample((const uint8_t[]){0x00,0xab,0xcd,0xe3,0x45,0x67,0x85},7); unavailable();
    sample((const uint8_t[]){0x18,0xab,0xcd,0xe3,0x45,0x67,0xda},7);
    expect(-911,6711);
    sample((const uint8_t[]){0x08,0xff,0xff,0xff,0xff,0xff,0x92},7);
    expect(15000,10000);
    assert(!device_io_set(true));
    device_io_stop();
    stopped();
}

static void light(void) {
    assert(device_io_start(CFG(DEVICE_BH1750,7,5)));
    assert(peripheral.address == 0x23 && pins_i2c.sda == 7 && pins_i2c.scl == 5);
    sample((const uint8_t[]){0x00,0x00},2); expect(0,0);
    sample((const uint8_t[]){0x00,0x01},2); expect(83,0);
    sample((const uint8_t[]){0x01,0x68},2); expect(30000,0);
    sample((const uint8_t[]){0xff,0xff},2); unavailable();
    assert(!device_io_set(true));
    device_io_stop();
    stopped();
}

static void i2c_faults(void) {
    const device_io_config_t cfg = CFG(DEVICE_BH1750,3,4);
    for (int f = BUS_CREATE; f <= SENSOR_ADD; ++f) {
        fail = f;
        assert(!device_io_start(cfg));
        stopped();
    }
    for (int f = SENSOR_REMOVE; f <= BUS_FREE; ++f) {
        assert(device_io_start(cfg));
        fail = f;
        assert(!device_io_start(CFG(DEVICE_RELAY,3,1)));
        assert(pins_i2c.active && !writes);
        device_io_stop();
        stopped();
    }
    assert(device_io_start(cfg));
    sample((const uint8_t[]){0x00,0x0c},2);
    fail = TX_ERROR; unavailable();
    assert(reads_i2c == 0);
    fail = RX_ERROR; unavailable();
    expect(1000,0);
    assert(device_io_start(CFG(DEVICE_RELAY,3,1)));
    assert(!pins_i2c.active && !peripheral.active);
    expect(0,0);
    device_io_stop();
    stopped();
}

int main(int argc, char **argv) {
    assert(argc == 2);
    if (!strcmp(argv[1], "configs")) configs();
    else if (!strcmp(argv[1], "digital")) digital_pins();
    else if (!strcmp(argv[1], "digital_failure")) digital_failure();
    else if (!strcmp(argv[1], "analog")) analog();
    else if (!strcmp(argv[1], "sht31")) climate_sht();
    else if (!strcmp(argv[1], "aht20")) climate_aht();
    else if (!strcmp(argv[1], "bh1750")) light();
    else if (!strcmp(argv[1], "i2c_faults")) i2c_faults();
    else return 2;
    assert(fail == NONE);
    puts("OK");
    return 0;
}
