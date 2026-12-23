/* Turns an eight-byte frame (LoRa SF6, 812.5 kHz) into the baseband samples that the radio's
 * transmit converter takes. Portable C. */
#pragma once
#include <stdbool.h>
#include <stdint.h>
#include "lora_track.h"

#define LORA_TX_RATE    4000000 /* samples per second */
#define LORA_TX_SAMPLES 13312   /* 42.25 symbols */
#define LORA_TX_DATA    6381    /* ceil(20.25 symbols): first sample dependent on the packet */
#define LORA_TX_US      3328    /* one complete frame, without the gap between frames */
#define LORA_PHASE_BITS 10
#define LORA_PHASES (1u << LORA_PHASE_BITS)

/* A chirp is a linear frequency ramp, split once if it wraps inside the symbol.
 * The DAC loop adds delta to step and step to phase. All three wrap at 2^32. */
typedef struct {
    uint32_t step, delta, end; /* exclusive end, in samples from the start of the packet */
} lora_ramp_t;
typedef struct {
    lora_ramp_t ramps[2 * 43]; /* 42 complete symbols and a quarter */
    unsigned count;
} lora_plan_t;

void lora_phase_table(bool inverted, uint32_t table[LORA_PHASES]);
void lora_plan(const uint8_t data[LORA_BYTES], uint8_t sync, lora_plan_t *plan);

void lora_modulator_init(void);

/* Each word holds I in bits 0 to 9 and Q in bits 10 to 19, both two's complement. `inverted` flips the
 * direction of the chirps, selected for both boards. */
void lora_modulate(const uint8_t data[LORA_BYTES], bool inverted, uint32_t words[LORA_TX_SAMPLES]);
void lora_modulate_sync(const uint8_t data[LORA_BYTES], bool inverted, uint8_t sync, uint32_t words[LORA_TX_SAMPLES]);
/* Rewrites only the part that depends on the packet, in words that lora_modulate filled with the same
 * direction. It takes less than half as long. */
void lora_modulate_data(const uint8_t data[LORA_BYTES], bool inverted, uint32_t words[LORA_TX_SAMPLES]);
