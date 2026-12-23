/* C3 CPU-paced I/Q playback, included after peer_rx.h. A full SF6 frame fits at 4 MS/s.
 * The DAC repeats a single word. The CPU updates it at 40-cycle intervals at 160 MHz.
 * Based on the hardware sequence in https://github.com/SP8ESA/ESP32-DATV. */
#pragma once
#include "lora_modulator.h"

#define TX_DAC          ((volatile uint32_t *)LONG_UPPER)
#define TX_DAC_CONTROL  0x60033d64u
#define TX_DAC_RUN      (0x80000u | 1u)
#define TX_CYCLES       (CONFIG_ESP_DEFAULT_CPU_FREQ_MHZ * 1000000 / LORA_TX_RATE)
#define TX_PACKET_US    4000
#define TX_FIRST_MHZ    2400u /* channel n is 2400.4 + n MHz */
#define TX_OFFSET_KHZ   400

extern void **g_phyFuns;
extern void txcal_work_mode(void);
/* The Wi-Fi channel (1 to 13) whose centre is nearest a channel, for the PA bring-up. */
static unsigned tx_wifi_channel(unsigned channel_index) {
    const int mhz = (int)TX_FIRST_MHZ + (int)channel_index;
    int channel = (mhz - 2412 + 2) / 5 + 1;
    if (channel < 1) channel = 1;
    if (channel > 13) channel = 13;
    return (unsigned)channel;
}

_Static_assert(CONFIG_ESP_DEFAULT_CPU_FREQ_MHZ * 1000000 % LORA_TX_RATE == 0, "integer DAC interval");
_Static_assert(LORA_TX_US < TX_PACKET_US, "frame too long");

/* The radio owns both capture banks while the DAC is running. Use ordinary internal RAM.
 * A 4 KiB phase table and a few dozen frequency ramps replace a 53,248-byte I/Q buffer. */
typedef struct {
    uint32_t table[LORA_PHASES];
    lora_plan_t plans[];
} tx_stream_t;

static tx_stream_t *tx_allocate_mode(bool inverted, unsigned count, bool silent) {
    tx_stream_t *stream = heap_caps_malloc(sizeof(*stream) + count * sizeof(lora_plan_t),
                                            MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    if (!stream) {
        if (!silent) reply("ERR memory\n");
    } else {
        lora_modulator_init();
        lora_phase_table(inverted, stream->table);
    }
    return stream;
}

#ifdef C3_SF5_TEST
static tx_stream_t *tx_allocate(bool inverted, unsigned count) {
    return tx_allocate_mode(inverted, count, false);
}
#endif

static void tx_force(bool on) {
    ((void (*)(int))g_phyFuns[50])(on);
}

/* Follow the C3 ESP32-DATV tune sequence. Calibrate on the nearest Wi-Fi channel, move the PLL,
 * and leave the PHY in normal receive mode until tx_force() takes over. */
static void tx_tune(unsigned channel, int trim_khz) {
    rx_lo_select(false);
    set_chanfreq(2407u + 5u * tx_wifi_channel(channel), 0);
    phy_set_freq(TX_FIRST_MHZ + channel, TX_OFFSET_KHZ + trim_khz);
    stop_tx_tone(1);
    rom_pbus_workmode();
    rom_pbus_xpd_tx_off();
    rom_pbus_xpd_rx_on(1);
    rom_set_rxclk_en(1);
    force_rx_gain(0, 40, 0);
}

/* Hands the upper half of the radio memory to the transmit converter and forces the PHY into transmit,
 * so the samples the CPU writes to the held word go out. Returns the owner to restore. */
static uint32_t tx_on(void) {
    const uint32_t owner = REG_READ(SRAM_OWNER_REG);
    TX_DAC[0] = 0;
    tx_force(true);
    REG_WRITE(SRAM_OWNER_REG, (owner & ~7u) | 2u | 8u);
    __asm__ volatile("fence rw,rw" ::: "memory");
    REG_WRITE(TX_DAC_CONTROL, REG_READ(TX_DAC_CONTROL) & ~(1u << 31));
    REG_WRITE(TX_DAC_CONTROL, TX_DAC_RUN);
    REG_WRITE(TX_DAC_CONTROL, TX_DAC_RUN | 1u << 31);
    return owner;
}

static void tx_off(uint32_t owner) {
    /* Mute before stopping playback, so the final sample cannot become a carrier. */
    rom_pbus_xpd_tx_off();
    tx_force(false);
    TX_DAC[0] = 0;
    REG_WRITE(TX_DAC_CONTROL, REG_READ(TX_DAC_CONTROL) & ~(1u << 31));
    REG_WRITE(SRAM_OWNER_REG, owner);
    __asm__ volatile("fence rw,rw" ::: "memory");
}

/* Run the phase accumulator in IRAM. Form each word before the wait, keeping the DAC
 * write adjacent to its deadline even across symbol boundaries and chirp wraps. */
static uint32_t IRAM_ATTR tx_send(const tx_stream_t *stream, const lora_plan_t *plan, int64_t when_us) {
    while (esp_timer_get_time() < when_us - 100) {}
    const unsigned irq = portSET_INTERRUPT_MASK_FROM_ISR();
    while (esp_timer_get_time() < when_us) {}
    volatile uint32_t *const dac = TX_DAC;
    const uint32_t began = esp_cpu_get_cycle_count();
    uint32_t next = began, phase = 0;
    const lora_ramp_t *r = plan->ramps;
    const lora_ramp_t *const end = r + plan->count;
    for (; r != end; r++) {
        uint32_t step = r->step;
        const uint32_t delta = r->delta;
        const uint32_t until = began + r->end * TX_CYCLES;
        do {
            phase += step;
            step += delta;
            const uint32_t word = stream->table[phase >> (32 - LORA_PHASE_BITS)];
            while ((int32_t)(esp_cpu_get_cycle_count() - next) < 0) {}
            *dac = word;
            next += TX_CYCLES;
        } while (next != until);
    }
    while ((int32_t)(esp_cpu_get_cycle_count() - next) < 0) {}
    const uint32_t span = esp_cpu_get_cycle_count() - began;
    *dac = 0;
    portCLEAR_INTERRUPT_MASK_FROM_ISR(irq);
    return span;
}

static void tx_finish(tx_stream_t *stream) {
    txcal_work_mode();
    rx_watchdog(&peer_rx, false);
    heap_caps_free(stream);
    rx_ready = false;
    prepare_rx();
}

/* Repeat a single full frame at precisely spaced slots. Once a preamble has been seen, the
 * receiving C3 can place its next 2 ms capture over the two reference symbols and all the data. */
static bool tx_repeat(const uint8_t data[LORA_BYTES], unsigned copies, unsigned channel, bool inverted,
                      uint8_t sync, bool silent) {
    tx_stream_t *stream = tx_allocate_mode(inverted, 1, silent);
    if (!stream) return false;
    lora_plan(data, sync, stream->plans);
    prepare_rx();
    rx_watchdog(&peer_rx, true);
    tx_tune(channel, 0);
    const uint32_t owner = tx_on();
    unsigned sent = 0, cycles = 0;
    const int64_t start = esp_timer_get_time() + 100;
    for (unsigned i = 0; i < copies && (silent || !burst_serial_stop_requested()); i++) {
        const int64_t when = start + (int64_t)i * TX_PACKET_US;
        wdt_hal_write_protect_disable(&peer_rx.watchdog);
        wdt_hal_feed(&peer_rx.watchdog);
        wdt_hal_write_protect_enable(&peer_rx.watchdog);
        if (esp_timer_get_time() > when) continue;
        cycles = tx_send(stream, stream->plans, when);
        sent++;
    }
    tx_off(owner);
    tx_finish(stream);
    if (silent) return sent == copies;
    char line[64];
    snprintf(line, sizeof(line), "TXFIXEND %u cycles %u for %u\n", sent, cycles, (unsigned)LORA_TX_SAMPLES);
    reply(line);
    return sent == copies;
}
