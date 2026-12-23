// SPDX-License-Identifier: GPL-3.0-or-later
// Native ESP32-S3 USB MIDI 1.0 to the C3 peer modem on a dedicated UART.
#include "driver/uart.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"
#include "protocol.h"
#include "tinyusb.h"
#include "tinyusb_default_config.h"
#include <stdatomic.h>

#if !CONFIG_IDF_TARGET_ESP32S3 || CFG_TUD_MIDI != 1
#error "LoRaPhone requires the ESP32-S3 with one USB-MIDI interface"
#endif

#define MODEM UART_NUM_1
#define TX_PIN 17
#define RX_PIN 18

// The ESP-IDF example VID and single-MIDI PID are for development only.
static const tusb_desc_device_t usb_device = {
    .bLength = sizeof(tusb_desc_device_t), .bDescriptorType = TUSB_DESC_DEVICE,
    .bcdUSB = 0x0200, .bMaxPacketSize0 = CFG_TUD_ENDPOINT0_SIZE,
    .idVendor = TINYUSB_ESPRESSIF_VID, .idProduct = 0x4008, .bcdDevice = 0x0100,
    .iManufacturer = 1, .iProduct = 2, .bNumConfigurations = 1,
};
static const char *strings[] = {"\x09\x04", "LoRaPhone", "LoRaPhone"};
static const uint8_t configuration[] = {
    TUD_CONFIG_DESCRIPTOR(1, 2, 0, TUD_CONFIG_DESC_LEN + TUD_MIDI_DESC_LEN, 0, 100),
    TUD_MIDI_DESC_HEAD(0, 2, 1),
    TUD_MIDI_DESC_JACK_DESC(1, 2),
    TUD_MIDI_DESC_EP(0x01, 64, 1), TUD_MIDI_JACKID_IN_EMB(1),
    TUD_MIDI_DESC_EP(0x81, 64, 1), TUD_MIDI_JACKID_OUT_EMB(1),
};
_Static_assert(sizeof(configuration) == TUD_CONFIG_DESC_LEN + TUD_MIDI_DESC_LEN,
               "incorrect USB descriptor length");

static atomic_bool reset_stream;

static void usb_event(tinyusb_event_t *event, void *arg) {
    (void)event;
    (void)arg;
    atomic_store(&reset_stream, true);
}

static bool ready(void) {
    return tud_ready() && tud_midi_mounted() && !atomic_load(&reset_stream);
}

static uint32_t now_ms(void) {
    return (uint32_t)(esp_timer_get_time() / 1000);
}

// TinyUSB can queue only part of a long frame. Never replay packets already queued.
static void send_reply(const uint8_t *events, size_t packets) {
    uint32_t started = now_ms();
    while (packets && ready() && now_ms() - started < 50) {
        size_t sent = tud_midi_packet_write_n(events, (uint32_t)packets);
        events += 4 * sent;
        packets -= sent;
        if (packets) vTaskDelay(1);
    }
}

void app_main(void) {
    QueueHandle_t errors;
    const uart_config_t uart = {
        .baud_rate = 2000000, .data_bits = UART_DATA_8_BITS, .parity = UART_PARITY_DISABLE,
        .stop_bits = UART_STOP_BITS_1, .flow_ctrl = UART_HW_FLOWCTRL_DISABLE,
        .source_clk = UART_SCLK_DEFAULT,
    };
    ESP_ERROR_CHECK(uart_param_config(MODEM, &uart));
    ESP_ERROR_CHECK(uart_set_pin(MODEM, TX_PIN, RX_PIN, UART_PIN_NO_CHANGE, UART_PIN_NO_CHANGE));
    ESP_ERROR_CHECK(uart_driver_install(MODEM, 4096, 0, 32, &errors, 0));

    tinyusb_config_t usb = TINYUSB_DEFAULT_CONFIG();
    usb.descriptor.device = &usb_device;
    usb.descriptor.full_speed_config = configuration;
    usb.descriptor.string = strings;
    usb.descriptor.string_count = sizeof(strings) / sizeof(strings[0]);
    usb.event_cb = usb_event;
    ESP_ERROR_CHECK(tinyusb_driver_install(&usb));

    lp_midi_t midi = {0};
    lp_uart_t modem = {0};
    bool online = false;
    for (;;) {
        vTaskDelay(1);
        if (atomic_exchange(&reset_stream, false) || !ready()) online = false;
        if (!ready()) continue;
        if (!online) {
            midi = (lp_midi_t){0};
            modem = (lp_uart_t){0};
            ESP_ERROR_CHECK(uart_flush_input(MODEM));
            xQueueReset(errors);
            online = true;
        }

        uint8_t packet[4];
        for (int i = 0; i < 32 && ready() && tud_midi_packet_read(packet); ++i) {
            char line[LP_MAX + 1];
            size_t bytes = lp_midi_packet(&midi, packet, now_ms(), line);
            if (bytes && ready() && uart_write_bytes(MODEM, line, bytes) != (int)bytes)
                ESP_ERROR_CHECK(ESP_FAIL);
        }
        uart_event_t event;
        while (xQueueReceive(errors, &event, 0)) {
            if (event.type == UART_DATA) continue;
            modem = (lp_uart_t){.discard = true};
            ESP_ERROR_CHECK(uart_flush_input(MODEM));
            xQueueReset(errors);
            break;
        }
        uint8_t chunk[256], events[LP_PACKET_BYTES];
        int count = uart_read_bytes(MODEM, chunk, sizeof(chunk), 0);
        for (int i = 0; i < count && ready(); ++i) {
            size_t packets = lp_uart_byte(&modem, chunk[i], events);
            if (packets) send_reply(events, packets);
        }
    }
}
