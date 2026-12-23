/* Exercise the patched serial dispatcher with two in-memory byte queues.
 * The modem itself is tested separately by peer.c. */
#include <assert.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "burst_serial.h"

#define SOC_USB_SERIAL_JTAG_SUPPORTED 1
#define CONFIG_IDF_TARGET_ESP32C3 1
#define CONFIG_ESP_SDR_UART_ENABLED 1
#define ESP_OK 0
#define ESP_ERROR_CHECK(x) assert((x) == ESP_OK)
#define IRAM_ATTR
#define UART_DATA_8_BITS 8
#define UART_PARITY_DISABLE 0
#define UART_STOP_BITS_1 1
#define UART_HW_FLOWCTRL_DISABLE 0
#define UART_SCLK_DEFAULT 0
typedef struct { unsigned baud_rate, data_bits, parity, stop_bits, flow_ctrl, source_clk; } uart_config_t;
#define uart_param_config(port, config) ((config)->baud_rate == 2000000 ? 0 : -1)
#define uart_set_pin(...) 0
#define uart_driver_install(...) 0
#define uart_flush_input(...) ((void)0, 0)
#define uart_wait_tx_done(...) 0
#define uart_set_baudrate(...) 0
#define burst_gpio_init() ((void)0)

static const char *usb = "", *uart = "";
static char usb_output[128], uart_output[128];
static int64_t clock_us;
static int64_t esp_timer_get_time(void) { return clock_us; }
static void vTaskDelay(unsigned ticks) { clock_us += 1000 * ticks; }
static int read_one(const char **queue, void *out) {
    if (!**queue) return 0;
    *(char *)out = *(*queue)++;
    return 1;
}
static int write_data(char *out, const void *data, size_t length) {
    const size_t used = strlen(out);
    assert(used + length < 128);
    memcpy(out + used, data, length);
    return (int)length;
}
#define usb_serial_jtag_ll_read_rxfifo(data, n) read_one(&usb, data)
#define usb_serial_jtag_ll_write_txfifo(data, n) write_data(usb_output, data, n)
#define usb_serial_jtag_ll_rxfifo_data_available() (*usb != 0)
#define usb_serial_jtag_ll_txfifo_writable() 1
#define usb_serial_jtag_ll_txfifo_flush() ((void)0)
#define uart_get_buffered_data_len(port, count) (*(count) = strlen(uart), 0)
#define uart_read_bytes(port, out, n, wait) ((void)(n), read_one(&uart, out))
#define uart_tx_chars(port, data, n) write_data(uart_output, data, n)
#include "burst_serial.c"

static void handle(char *line) {
    if (!strcmp(line, "LORAINBOX?")) serve_reply("LORAINBOX 1\n");
    else if (!strcmp(line, "LORAPULL 00000000")) serve_reply("LORANONE\n");
    else if (!strcmp(line, "LORA?")) serve_reply("capability\n");
    else abort();
}

static void idle(void) {
    static unsigned turn;
    const burst_serial_port_t selected = burst_serial_port();
    assert(!burst_serial_pending());
    switch (turn++) {
        case 0: usb = "LORAIN"; break;
        case 1: usb = "BOX?\n"; break;
        case 2: uart = "LORA?\n"; break;                // USB still owns the lease.
        case 3: usb = "LORAPULL 00000000\n"; break;
        case 4: clock_us += 5000000; uart = "LORAPULL 00000000\n"; break;
        case 5: usb = "LORA?\n"; break;                 // UART now owns the lease.
        case 6: uart = "RELEASE\n"; break;
        case 7: usb = "LORA?\n"; break;
        default:
            assert(!strcmp(usb_output, "LORAINBOX 1\nLORANONE\nERR busy\ncapability\n"));
            assert(!strcmp(uart_output, "ERR busy\nLORANONE\nOK\n"));
            puts("OK USB UART");
            exit(0);
    }
    const char *before_usb = usb, *before_uart = uart;
    assert(burst_serial_pending() && burst_serial_pending());
    assert(burst_serial_port() == selected && usb == before_usb && uart == before_uart);
}

int main(void) {
    burst_serial_init();
    burst_serial_serve_idle(handle, idle);
    return 1;
}
