/* One eight-byte message between C3s. Included after peer_rx.h and lora_playback.h.
 * No binding, servo output or NVS access. The host never tells the listening board the payload.
 * LORATX <copies> <16 hex digits> [invert]   LORARX <timeout ms> [invert]
 * LORAPING <16 hex digits> [invert]         LORAECHO <timeout ms> [invert]
 * LORAINBOX? opts in to silent ping reception and echo until reboot.
 * LORAPULL <8 lowercase hex cursor> reads the next buffered frame. */
#pragma once
#include "peer_inbox.h"

#define PEER_CHANNEL 41u
#define PEER_MAX_MISSES 3u
#define PEER_PING_SYNC 0x45
#define PEER_ECHO_SYNC 0x56
#define PEER_PING_COPIES 32u

static bool peer_listen(unsigned timeout_ms, bool inverted, uint8_t sync, uint8_t data[LORA_BYTES], bool silent) {
    peer_rx_t *rx = &peer_rx;
    memset(rx, 0, sizeof(*rx));
    rx->tuned = -1;
    rx->mirror = inverted;
    const unsigned old_mhz = frequency_mhz;
    lora_track_init();
    rx_watchdog(rx, true);
    rx_tune(rx, PEER_CHANNEL);
    if (!silent) reply("LORAREADY\n");
    const int64_t end = esp_timer_get_time() + (int64_t)timeout_ms * 1000;
    unsigned searched = 0, tried = 0, good = 0, missed = 0;
    bool tracking = false, candidate = false, matched = false;
    int64_t when = 0;
    while (esp_timer_get_time() < end) {
        // A host command may arrive on either port. Only foreground operations
        // use the destructive cancel reader on their owning port.
        if (silent ? burst_serial_pending() : burst_serial_stop_requested()) break;
        wdt_hal_write_protect_disable(&rx->watchdog);
        wdt_hal_feed(&rx->watchdog);
        wdt_hal_write_protect_enable(&rx->watchdog);
        if (tracking) {
            const int64_t ready = esp_timer_get_time() + RX_PREPARE_US;
            do rx->packet += RX_PACKET_TIME;
            while (rx->packet / RX_TIME_ONE + RX_LISTEN_US < ready);
            when = rx->packet / RX_TIME_ONE + RX_LISTEN_US;
        }
        if (when >= end) break;
        rx_record_t record;
        if (!rx_record(rx, PEER_CHANNEL, when, &record)) continue;
        if (!tracking) {
            searched++;
            when = record.start_us + RX_SEARCH_STEP_US;
            int32_t start;
            if (!lora_find_sync(record.samples, record.count, record.peak, &start, sync)) continue;
            rx->packet = record.start_us * RX_TIME_ONE + start;
            tracking = true;
            missed = 0;
            candidate = false;
            continue;
        }

        /* The preamble and payload do not fit in the same capture. Only use the following
         * copies, with all 22 coded symbols present, and require two matching decodes. */
        tried++;
        int32_t start = (int32_t)(rx->packet - record.start_us * RX_TIME_ONE);
        lora_frame_t frame;
        if (!lora_receive(record.samples, record.count, record.peak, &start, &frame) ||
            start + LORA_TX_US * RX_TIME_ONE > (int32_t)record.count * LORA_TIME_ONE ||
            frame.failed || frame.fixed > 4) {
            if (++missed >= PEER_MAX_MISSES) tracking = false;
            continue;
        }
        good++;
        missed = 0;
        rx->packet = record.start_us * RX_TIME_ONE + start;
        if (candidate && !memcmp(data, frame.data, LORA_BYTES)) {
            matched = true;
            break;
        }
        memcpy(data, frame.data, LORA_BYTES);
        candidate = true;
    }
    rx_watchdog(rx, false);
    frequency_mhz = old_mhz;
    rx_ready = false;
    prepare_rx();
    if (silent) return matched;
    char line[80];
    if (matched) {
        unsigned off = snprintf(line, sizeof(line), "LORADATA ");
        for (unsigned i = 0; i < LORA_BYTES; i++)
            off += snprintf(line + off, sizeof(line) - off, "%02x", data[i]);
        strcpy(line + off, "\n");
        reply(line);
    }
    snprintf(line, sizeof(line), "LORAEND %u %u %u %u\n", searched, tried, good, rx->failed);
    reply(line);
    return matched;
}

static void peer_echo(const uint8_t data[LORA_BYTES], bool inverted, bool silent) {
    /* The other C3 may still be sending copies. Leave it time to switch to receive. */
    const int64_t until = esp_timer_get_time() + PEER_PING_COPIES * TX_PACKET_US + 30000;
    while (esp_timer_get_time() < until) {
        if (!silent && burst_serial_stop_requested()) {
            reply("ERR stopped\n");
            return;
        }
        vTaskDelay(1);
    }
    tx_repeat(data, PEER_PING_COPIES, PEER_CHANNEL, inverted, PEER_ECHO_SYNC, silent);
}

/* Run on the serial task. No concurrent radio access, unsolicited output,
 * active-port changes or consumed command bytes during background capture. */
static void lora_peer_idle(void) {
    if (!peer_inbox.enabled || burst_serial_pending()) return;
    uint8_t data[LORA_BYTES];
    if (peer_listen(INBOX_WAIT_MS, false, PEER_PING_SYNC, data, true)) {
        inbox_append(&peer_inbox, data);
        peer_echo(data, false, true);
    }
}

static void peer_pull(uint32_t cursor) {
    uint8_t data[LORA_BYTES];
    uint32_t sequence;
    if (!inbox_after(&peer_inbox, cursor, &sequence, data)) {
        lora_peer_idle();
        if (!inbox_after(&peer_inbox, cursor, &sequence, data)) {
            reply("LORANONE\n");
            return;
        }
    }
    char line[48];
    unsigned off = snprintf(line, sizeof(line), "LORABUF %08x ", (unsigned)sequence);
    for (unsigned i = 0; i < LORA_BYTES; ++i)
        off += snprintf(line + off, sizeof(line) - off, "%02x", data[i]);
    strcpy(line + off, "\n");
    reply(line);
}

/* Parse the whole token. A single hex digit followed by garbage must never turn on the PA. */
static bool peer_payload(const char *s, uint8_t data[LORA_BYTES]) {
    if (strcspn(s, " ") != 2 * LORA_BYTES) return false;
    for (unsigned i = 0; i < 2 * LORA_BYTES; i++) {
        const char c = s[i];
        unsigned digit;
        if (c >= '0' && c <= '9') digit = c - '0';
        else if (c >= 'a' && c <= 'f') digit = c - 'a' + 10;
        else if (c >= 'A' && c <= 'F') digit = c - 'A' + 10;
        else return false;
        if (i & 1) data[i / 2] |= digit;
        else data[i / 2] = digit << 4;
    }
    return true;
}

static bool lora_peer_command(const char *line) {
    if (!strcmp(line, "LORA?")) {
        reply("LORA 1 SF6 812500 2441400 8\n");
        return true;
    }
    if (!strcmp(line, "LORAINBOX?")) {
        peer_inbox.enabled = true;
        reply("LORAINBOX 1\n");
        return true;
    }
    if (!strncmp(line, "LORAPULL", 8)) {
        uint32_t cursor;
        if (!peer_inbox.enabled || line[8] != ' ' || !inbox_cursor(line + 9, &cursor)) goto invalid;
        peer_pull(cursor);
        return true;
    }
    const bool ping = !strncmp(line, "LORAPING ", 9);
    const bool echo = !strncmp(line, "LORAECHO ", 9);
    const bool listen = echo || !strncmp(line, "LORARX ", 7);
    if (!ping && !listen && strncmp(line, "LORATX ", 7)) return false;
    const char *args = line + ((ping || echo) ? 9 : 7);
    unsigned count = 0;
    if (!ping) {
        const size_t digits = strspn(args, "0123456789");
        if (!digits || digits > 5 || (args[digits] && args[digits] != ' ')) goto invalid;
        for (size_t i = 0; i < digits; i++) count = count * 10 + (args[i] - '0');
        if (!count || count > (listen ? 60000u : 250u)) goto invalid;
        args += digits;
    }
    uint8_t data[LORA_BYTES];
    if (!listen) {
        while (*args == ' ') args++;
        if (!peer_payload(args, data)) goto invalid;
        args += 2 * LORA_BYTES;
    }
    while (*args == ' ') args++;
    if (*args && strcmp(args, "0") && strcmp(args, "1")) goto invalid;
    const bool inverted = *args == '1';
    if (ping) {
        if (tx_repeat(data, PEER_PING_COPIES, PEER_CHANNEL, inverted, PEER_PING_SYNC, false)) {
            uint8_t answer[LORA_BYTES];
            peer_listen(600, inverted, PEER_ECHO_SYNC, answer, false);
        }
    } else if (listen) {
        if (peer_listen(count, inverted, echo ? PEER_PING_SYNC : LORA_SYNC_PEER, data, false) && echo)
            peer_echo(data, inverted, false);
    } else {
        tx_repeat(data, count, PEER_CHANNEL, inverted, LORA_SYNC_PEER, false);
    }
    return true;
invalid:
    reply("ERR args\n");
    return true;
}
