/* Turns a 16 MS/s recording into one 812.5 kHz channel at 2 MS/s. Portable C, integer only. */
#pragma once
#include <stdbool.h>
#include <stdint.h>

#define CHANNEL_DECIMATION 8u

typedef struct {
    int16_t re, im;
} iq16_t;

/* A recording in up to three pieces, in time order. */
typedef struct {
    const uint32_t *words; /* I in bits 0 to 9, Q in bits 10 to 19, two's complement */
    unsigned count;
} iq_piece_t;

/* The channel must lie 4 MHz above the tuned frequency. The recording is mirrored in frequency, and
 * mirror tells whether the transmitter's signal is mirrored too. out may overlay the first piece.
 * Returns the number of samples. *peak receives a bound of the size of both parts, one less than a power of two at most. */
unsigned channel_filter(const iq_piece_t *pieces, unsigned piece_count, bool mirror, iq16_t *out, unsigned *peak);
