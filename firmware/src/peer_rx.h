/* Fixed-channel 2 MS/s receive path for the eight-byte C3 modem.
 * Also used by the optional volatile inbox while the serial task is idle. */
#pragma once
#include "lora_track.h"

#ifdef ESP_PLATFORM
#include "esp_heap_caps.h"
#include "hal/wdt_hal.h"
#include "soc/rtc.h"
#endif

#define RX_TIME_ONE     (2 * LORA_TIME_ONE)
#define RX_PACKET_TIME  (4000 * RX_TIME_ONE)
#define RX_LISTEN_US    1359
#define RX_SEARCH_STEP_US 10300
#define RX_PREPARE_US   100
#define RX_CENTER_MHZ   2440u
#define RX_FIRST_MHZ    2396u /* tune four MHz below 2400.4 + channel */
#define RX_HUNG_MS      2000u
#define RX_WHOLE        (2 * LONG_PAIRS)

typedef struct {
    bool mirror;
    unsigned failed;
    int tuned;
    int64_t packet;
    wdt_hal_context_t watchdog;
} peer_rx_t;
static peer_rx_t peer_rx;

static void rx_watchdog(peer_rx_t *rx, bool on) {
    wdt_hal_init(&rx->watchdog, WDT_RWDT, 0, false);
    wdt_hal_write_protect_disable(&rx->watchdog);
    if (on) {
        wdt_hal_config_stage(&rx->watchdog, WDT_STAGE0, rtc_clk_slow_freq_get_hz() / 1000 * RX_HUNG_MS,
                             WDT_STAGE_ACTION_RESET_SYSTEM);
        wdt_hal_enable(&rx->watchdog);
    } else {
        wdt_hal_disable(&rx->watchdog);
    }
    wdt_hal_write_protect_enable(&rx->watchdog);
}

static void rx_tune(peer_rx_t *rx, unsigned channel) {
    if (rx_recalibration_stale() || !rx_ready) {
        frequency_mhz = RX_CENTER_MHZ;
        rx_ready = false;
        prepare_rx();
        rx->tuned = -1;
    }
    if (rx->tuned == (int)channel) return;
    rx->tuned = (int)channel;
    lo_move(RX_FIRST_MHZ + channel, 400);
}

typedef struct {
    const iq16_t *samples;
    unsigned count, peak;
    int64_t start_us;
} rx_record_t;

/* The second capture bank is a ring. Read its tail before its head. In-place
 * decimation is safe because the output advances more slowly than the input. */
static bool rx_record(peer_rx_t *rx, unsigned channel, int64_t when_us, rx_record_t *record) {
    long_result_t r;
    rx_tune(rx, channel);
    if (!hop_record((uint32_t)when_us, &r)) {
        rx->failed++;
        return false;
    }
    const iq_piece_t pieces[] = {{LONG_LOWER, r.lower_end},
                                 {LONG_UPPER + r.lower_end, LONG_PAIRS - r.lower_end},
                                 {LONG_UPPER, r.upper_end}};
    iq16_t *out = (iq16_t *)LONG_LOWER;
    record->samples = out;
    record->start_us = r.start_us;
    record->count = channel_filter(pieces, 3, rx->mirror, out, &record->peak);
    return true;
}
