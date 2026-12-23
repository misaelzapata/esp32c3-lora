/* One synthetic USB link with a local commissioning target, an independent
 * gateway, and up to two radio repeaters. No system serial devices are opened. */
#include <assert.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "freertos/task.h"
#include "device_mesh.h"
#include "device_serial.h"

enum { PEER_CHANNEL = 0, BURST_SERIAL_USB = 1, GPIO_NUM_9 = 9 };
#define ESP_ERROR_CHECK(expr) assert((expr) == ESP_OK)
static uint8_t peer_inbox;
static int64_t now_ms;
static int64_t esp_timer_get_time(void) { return now_ms * 1000; }
void vTaskDelay(TickType_t ticks) { now_ms += ticks; }
static bool burst_serial_pending(void) { return false; }
static int burst_serial_port(void) { return BURST_SERIAL_USB; }
static void lora_peer_idle(void) {}
static void reply(const char *s) { fputs(s, stdout); }

typedef struct {
    uint8_t frame[ND_SYMBOLS][8];
    unsigned pos, count;
} stream_t;
static stream_t sent, incoming;
static bool tx_repeat(const uint8_t *frame, unsigned copies, int channel, bool invert, uint8_t sync, bool crc);
static bool peer_listen(unsigned ms, bool invert, uint8_t sync, uint8_t *frame, bool crc);

#include "device_radio.h"

static bool tx_repeat(const uint8_t *frame, unsigned copies, int channel, bool invert, uint8_t sync, bool crc) {
    assert(copies == ND_COPIES && channel == PEER_CHANNEL && !invert && sync == ND_SYNC && crc);
    assert(sent.count < ND_SYMBOLS);
    memcpy(sent.frame[sent.count++], frame, 8);
    return true;
}

/* Switch the firmware's static radio state between the virtual boards. Only
 * the output uses the sensor drivers or writes to the emulated NVS store. */
typedef struct {
    nd_endpoint_t board;
    nd_forwarder_t forward;
    nd_rx_t receiver;
    int64_t last_rx, last_answer;
} radio_t;

static radio_t target, relay[ND_MAX_HOPS];
static bool remote, gateway_view, press = true, io_ok = true;
static unsigned hops;
extern bool boot_pressed;

static void save_radio(radio_t *r) {
    *r = (radio_t){nd_board, nd_forward, nd_receiver, nd_last_rx, nd_last_answer};
}

static void load_radio(const radio_t *r) {
    nd_board = r->board;
    nd_forward = r->forward;
    nd_receiver = r->receiver;
    nd_last_rx = r->last_rx;
    nd_last_answer = r->last_answer;
}

static void receive_sent(void) {
    incoming = sent;
    sent = (stream_t){0};
}

static void deliver(radio_t *r) {
    if (!sent.count) return;
    receive_sent();
    load_radio(r);
    const bool ready = nd_board.ready;
    if (!io_ok) nd_board.ready = false;
    while (incoming.pos < incoming.count || nd_forward.waiting) nd_idle();
    nd_board.ready = ready;
    save_radio(r);
}

/* Run nd_idle() on each next receiver, letting its real forwarder decide if,
 * when and in which direction to retransmit. No out-of-band delivery of data. */
static void route(void) {
    radio_t controller;
    save_radio(&controller);
    remote = true;
    if (hops > ND_MAX_HOPS || target.board.cfg.board != ND_OUTPUT) {
        sent.count = 0;
    } else {
        for (unsigned i = 0; i < hops; ++i) deliver(&relay[i]);
        deliver(&target);
        for (unsigned i = hops; i > 0; --i) deliver(&relay[i - 1]);
    }
    remote = false;
    load_radio(&controller);
    receive_sent();
}

static bool peer_listen(unsigned ms, bool invert, uint8_t sync, uint8_t *frame, bool crc) {
    assert(!invert && sync == ND_SYNC && crc);
    if (!remote && sent.count) route();
    /* One simulated receive window per symbol. Time is virtual, never wall time. */
    now_ms += ms;
    if (incoming.pos >= incoming.count) return false;
    memcpy(frame, incoming.frame[incoming.pos++], 8);
    return true;
}

static void reboot(void) {
    boot_pressed = false;
    device_io_stop();
    nd_zero(&target, sizeof(target));
    nd_zero(relay, sizeof(relay));
    for (unsigned i = 0; i < ND_MAX_HOPS; ++i) relay[i].board.cfg.board = ND_FORWARDER;
    nd_init();
    assert(nd_crypto_ready);
}

static bool flag(const char *s, bool *value) {
    if ((s[0] != '0' && s[0] != '1') || s[1]) return false;
    *value = s[0] == '1';
    return true;
}

static bool test_command(const char *cmd) {
    if (!strcmp(cmd, "BOARD gateway")) gateway_view = true;
    else if (!strcmp(cmd, "BOARD device")) gateway_view = false;
    else if (!strcmp(cmd, "REBOOT")) reboot();
    else if (!strncmp(cmd, "BOOT ", 5)) return flag(cmd + 5, &press);
    else if (!strncmp(cmd, "SAVE ", 5)) return flag(cmd + 5, &save_ok);
    else if (!strncmp(cmd, "IO ", 3)) return flag(cmd + 3, &io_ok);
    else if (!strncmp(cmd, "HOPS ", 5) && cmd[5] >= '0' && cmd[5] <= '3' && !cmd[6])
        hops = (unsigned)(cmd[5] - '0');
    else if (!strncmp(cmd, "TIME ", 5) && cmd[5] && strspn(cmd + 5, "0123456789") == strlen(cmd + 5)) {
        const unsigned long long delta = strtoull(cmd + 5, NULL, 10);
        if (delta > UINT32_MAX || now_ms > INT64_MAX / 1000 - UINT32_MAX - 1000000) return false;
        now_ms += (int64_t)delta;
    } else return false;
    return true;
}

static void command(char *line) {
    if (!strncmp(line, "TEST ", 5)) {
        puts(test_command(line + 5) ? "OK" : "ERR test");
        return;
    }
    if (!strncmp(line, "NDQ", 3) || (gateway_view && !strcmp(line, "ND?"))) {
        save_radio(&target);
        load_radio(&(radio_t){.board.cfg.board = ND_GATEWAY});
        sent = incoming = (stream_t){0};
        nd_command(line);
        load_radio(&target);
        nd_zero(&target, sizeof(target));
        return;
    }
    if (!strncmp(line, "NDSET", 5)) {
        gateway_view = false;
        /* Simulate releasing and holding BOOT for each physical setup. */
        nd_boot_released = true;
        boot_pressed = press;
    }
    if (!nd_command(line))
        puts(!strcmp(line, "LORA?") ? "LORA 1 SF6 812500 2441400 8" : "ERR node");
    boot_pressed = false;
}

int main(void) {
    setvbuf(stdout, NULL, _IOLBF, 0);
    reboot();
    char line[128];
    for (;;) {
        size_t n = 0;
        bool bad = false;
        int c;
        while ((c = getchar()) != EOF && c != '\n') {
            if (n >= sizeof(line) - 1 || c == 0) bad = true;
            else line[n++] = (char)c;
        }
        if (c == EOF && !n && !bad) break;
        if (n && line[n - 1] == '\r') --n;
        line[n] = 0;
        if (bad) puts("ERR node");
        else command(line);
        nd_zero(line, sizeof(line));
        if (c == EOF) break;
    }
    device_io_stop();
    return ferror(stdin) ? 1 : 0;
}
