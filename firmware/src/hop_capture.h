/* Timed I/Q capture for the C3 modem. Requires long_capture.h. */
#define HOP_MARK_FROM 15400u
#define HOP_SETTLE_US 250
#define HOP_MAX_WAIT_US 100000

/* Moves the LO without the 20 ms calibration, which prepare_rx has already done nearby. */
static void lo_move(unsigned mhz, int offset_khz) {
    phy_set_freq(mhz, offset_khz);
    rom_pbus_workmode();
    rom_pbus_xpd_tx_off();
    rom_pbus_xpd_rx_on(1);
    rom_set_rxclk_en(1);
    esp_rom_delay_us(HOP_SETTLE_US);
    gain_apply();
}
static unsigned hop_record(uint32_t when, long_result_t *r) {
    for (unsigned i = HOP_MARK_FROM; i < LONG_PAIRS; i++) LONG_LOWER[i] = LONG_UPPER[i] = LONG_MARK;
    rx_filter_apply();
    if (when) {
        const int32_t wait = (int32_t)(when - (uint32_t)esp_timer_get_time());
        if (wait > 0 && wait < HOP_MAX_WAIT_US)
            while ((int32_t)(when - (uint32_t)esp_timer_get_time()) > 0) {}
    }
    long_run(6, r);
    rx_filter_restore();
    r->lower_end = r->upper_end = HOP_MARK_FROM;
    while (r->lower_end < LONG_PAIRS && LONG_LOWER[r->lower_end] != LONG_MARK) r->lower_end++;
    while (r->upper_end < LONG_PAIRS && LONG_UPPER[r->upper_end] != LONG_MARK) r->upper_end++;
    r->upper_start = r->upper_end;
    while (r->upper_start < LONG_PAIRS && LONG_UPPER[r->upper_start] == LONG_MARK) r->upper_start++;
    return r->timeout || r->lower_end != r->upper_start ? 0 : LONG_PAIRS + r->upper_end;
}
