/* Receives 8-byte SF6 packets (LoRa SF6, 812.5 kHz) whose time is roughly known. Portable C.
 * Integer arithmetic except for the interpolation of peaks, for chips without a floating-point unit.
 *
 * Times are in samples at 2 MS/s with 8 fractional bits, relative to the start of the recording. A
 * packet starts with its preamble, which may lie before the recording. */
#pragma once
#include <stdbool.h>
#include <stdint.h>
#include "channel_filter.h"

#define LORA_BYTES        8
#define LORA_TIME_ONE     256   /* one sample, half a microsecond */
#define LORA_SYMBOL_TIME  40330 /* 64 chips */
/* Symbols from the start of a packet to the two chirps that lora_receive aligns with, and to the end. */
#define LORA_ALIGN_QUARTERS 73 /* 18.25 symbols */
#define LORA_END_QUARTERS   169
#define LORA_SYNC_PEER      0x34

typedef struct {
    uint8_t data[LORA_BYTES]; /* the caller checks the checksum */
    uint8_t fixed;            /* bits corrected */
    uint8_t failed;           /* codewords that could not be corrected, 0 for a usable packet */
} lora_frame_t;

void lora_track_init(void);
/* Look for the preamble and sync symbols of a packet. Stores when the packet starts. */
bool lora_find(const iq16_t *x, unsigned count, unsigned peak, int32_t *start);
bool lora_find_sync(const iq16_t *x, unsigned count, unsigned peak, int32_t *start, uint8_t sync);
/* Decode a packet expected at *start, within half a symbol, and correct *start.
 * The end of the packet may be missing. Returns false when the recording holds too little of it. */
bool lora_receive(const iq16_t *x, unsigned count, unsigned peak, int32_t *start, lora_frame_t *frame);
