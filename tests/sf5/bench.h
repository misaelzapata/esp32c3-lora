/* Optional C3 bench commands. Include after lora_playback.h in receiver.c. */
#pragma once
#include "css5.h"

enum { CSS_SLOTS = 2600, CSS_PERIOD_US = 512, CSS_GAIN = 40 };
_Static_assert(CSS_SAMPLES == LORA_TX_RATE / 1000000 * 384, "incorrect SF5 sample rate");
_Static_assert(IQ_WORDS == 16380 && IQ_WORDS / CHANNEL_DECIMATION == CSS_CAPTURE, "capture size");

static void css_feed(void) {
    wdt_hal_write_protect_disable(&peer_rx.watchdog);
    wdt_hal_feed(&peer_rx.watchdog);
    wdt_hal_write_protect_enable(&peer_rx.watchdog);
}

static void css_transmit(unsigned mhz, const uint8_t data[CSS_BYTES]) {
    tx_stream_t *stream = tx_allocate(false, 1);
    if (!stream) return;
    css_plan(data, stream->plans);
    prepare_rx();
    rx_watchdog(&peer_rx, true);
    tx_tune(mhz - TX_FIRST_MHZ, -TX_OFFSET_KHZ);
    const uint32_t owner = tx_on();
    const int64_t start = esp_timer_get_time() + 100;
    unsigned sent = 0;
    for (unsigned n = 0; n < CSS_SLOTS && !burst_serial_stop_requested(); n++) {
        const int64_t when = start + (int64_t)n * CSS_PERIOD_US;
        css_feed();
        if (esp_timer_get_time() > when) continue;
        tx_send(stream, stream->plans, when);
        sent++;
    }
    tx_off(owner);
    tx_finish(stream);
    char line[48];
    snprintf(line, sizeof(line), "CSS5TXEND %u %u\n", sent, CSS_SLOTS);
    reply(line);
}

static void css_listen(unsigned mhz) {
    const unsigned previous_mhz = frequency_mhz, previous_gain = gain_code;
    const burst_gain_mode_t previous_mode = gain_mode;
    frequency_mhz = mhz - 4; /* channel_filter mixes out the 4 MHz offset */
    gain_mode = GAIN_MANUAL;
    gain_code = CSS_GAIN;
    rx_ready = false;
    prepare_rx();
    rx_watchdog(&peer_rx, true);
    char line[80];
    unsigned shots = 0, hits = 0;
    for (; shots < CSS_SHOTS && !burst_serial_stop_requested(); shots++) {
        css_feed();
        unsigned elapsed;
        if (!gain_applied || gain_code != CSS_GAIN || !acquire_iq(IQ_WORDS, 6, &elapsed)) break;
        /* Stagger decimation by half a chip. Both phases use the same raw snapshot. */
        for (unsigned offset = 0; offset <= 4; offset += 4) {
            const iq_piece_t piece = {IQ_BUFFER + offset, IQ_WORDS - offset};
            iq16_t *samples = (iq16_t *)LONG_LOWER;
            unsigned peak;
            const unsigned count = channel_filter(&piece, 1, false, samples, &peak);
            css_frame_t frame;
            if (!css_receive(samples, count, &frame)) continue;
            unsigned used = snprintf(line, sizeof(line), "CSS5DATA %u %u %d ", shots, frame.position, frame.peak_db10);
            for (unsigned j = 0; j < CSS_BYTES; j++)
                used += snprintf(line + used, sizeof(line) - used, "%02x", frame.data[j]);
            strcpy(line + used, "\n");
            reply(line);
            hits++;
            break;
        }
    }
    rx_watchdog(&peer_rx, false);
    frequency_mhz = previous_mhz;
    gain_mode = previous_mode;
    gain_code = previous_gain;
    rx_ready = false;
    prepare_rx();
    snprintf(line, sizeof(line), "CSS5RXEND %u %u\n", shots, hits);
    reply(line);
}

static bool css5_command(const char *line) {
    if (!strcmp(line, "CSS5?")) {
        reply("CSS5 1 9 20 2472 2479\n");
        return true;
    }
    const bool tx = !strncmp(line, "CSS5TX ", 7);
    if (!tx && strncmp(line, "CSS5RX ", 7)) return false;
    const char *p = line + 7;
    const unsigned mhz = !strncmp(p, "2472", 4) ? 2472 : !strncmp(p, "2479", 4) ? 2479 : 0;
    if (!mhz || strlen(p) != (tx ? 5 + 2 * CSS_BYTES : 4)) goto bad;
    if (!tx) {
        css_listen(mhz);
        return true;
    }
    if (p[4] != ' ') goto bad;
    uint8_t data[CSS_BYTES] = {0};
    for (unsigned i = 0; i < 2 * CSS_BYTES; i++) {
        const char c = p[5 + i];
        unsigned digit;
        if (c >= '0' && c <= '9') digit = c - '0';
        else if (c >= 'a' && c <= 'f') digit = c - 'a' + 10;
        else if (c >= 'A' && c <= 'F') digit = c - 'A' + 10;
        else goto bad;
        data[i / 2] = (data[i / 2] << 4) | digit;
    }
    css_transmit(mhz, data);
    return true;
bad:
    reply("ERR args\n");
    return true;
}
