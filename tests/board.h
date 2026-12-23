/* Stand in for a C3 clock and the two recording banks. */
#pragma once
#include <math.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define LONG_PAIRS 16384u
#define LONG_LOWER lower_bank
#define LONG_UPPER upper_bank
#define LOWER_END 15803u
#define UPPER_END 15605u
#define RECORDING (LONG_PAIRS + UPPER_END)
#define RECORD_US 2060
#define FILTER_US .0766
#define TWO_PI 6.283185307179586
typedef struct {
    unsigned lower_end, upper_start, upper_end;
    int64_t start_us;
} long_result_t;
typedef int wdt_hal_context_t;
static uint32_t lower_bank[LONG_PAIRS], upper_bank[LONG_PAIRS];
static double now_us, noise;
static unsigned frequency_mhz;
static int tuned_channel = -1;
static bool rx_ready;
static int64_t esp_timer_get_time(void) { return (int64_t)(now_us += .3); }
static bool rx_recalibration_stale(void) { return false; }
static void prepare_rx(void) { now_us += 23000; rx_ready = true; }
static void lo_move(unsigned mhz, int khz) {
    if (khz != 400) abort();
    now_us += 890;
    tuned_channel = (int)mhz - 2396;
}
static double gauss(void) {
    return sqrt(-2 * log(1 - drand48())) * cos(TWO_PI * drand48());
}
static uint32_t sample_word(double re, double im) {
    const int i = (int)lrint(re + noise * gauss()), q = (int)lrint(-(im + noise * gauss()));
    return ((uint32_t)i & 1023) | ((uint32_t)q & 1023) << 10;
}
static unsigned stop_checks;
static bool burst_serial_stop_requested(void) { stop_checks++; return false; }
static void reply(const char *text) { fputs(text, stdout); }
static void vTaskDelay(unsigned ticks) { now_us += 1000 * ticks; }
#define wdt_hal_init(ctx, ...) (void)(ctx)
#define wdt_hal_write_protect_disable(...) (void)0
#define wdt_hal_write_protect_enable(...) (void)0
#define wdt_hal_config_stage(...) (void)0
#define wdt_hal_enable(...) (void)0
#define wdt_hal_disable(...) (void)0
#define wdt_hal_feed(...) (void)0
