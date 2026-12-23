#pragma once
#include "esp_err.h"
enum { I2C_CLK_SRC_DEFAULT = 1, I2C_ADDR_BIT_LEN_7 = 7 };
typedef struct {
    int i2c_port, sda_io_num, scl_io_num, clk_source, glitch_ignore_cnt;
    struct { bool enable_internal_pullup; } flags;
} i2c_master_bus_config_t;
typedef struct {
    int dev_addr_length, device_address, scl_speed_hz;
} i2c_device_config_t;
typedef struct fake_bus *i2c_master_bus_handle_t;
typedef struct fake_sensor *i2c_master_dev_handle_t;
esp_err_t i2c_new_master_bus(const i2c_master_bus_config_t *cfg, i2c_master_bus_handle_t *bus);
esp_err_t i2c_master_bus_add_device(i2c_master_bus_handle_t bus, const i2c_device_config_t *cfg,
                                    i2c_master_dev_handle_t *sensor);
esp_err_t i2c_del_master_bus(i2c_master_bus_handle_t bus);
esp_err_t i2c_master_bus_rm_device(i2c_master_dev_handle_t sensor);
esp_err_t i2c_master_transmit(i2c_master_dev_handle_t sensor, const uint8_t *command, size_t n, int timeout);
esp_err_t i2c_master_receive(i2c_master_dev_handle_t sensor, uint8_t *response, size_t n, int timeout);
