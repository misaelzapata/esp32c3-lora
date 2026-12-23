/* Optional interoperability test for offcats/esp32-bare-lora's SF5 format.
 * The C3 synthesizes at 4 MS/s and decodes at 2 MS/s. The payload holds nine bytes.
 * Frame format and whitening sequence from offcats/esp32-bare-lora, GPL-3.0. */
#pragma once
#include <math.h>
#include <string.h>
#include "lora_modulator.h"

enum { CSS_BYTES = 9, CSS_BINS = 32, CSS_SYMBOLS = 18, CSS_HEAD = 6, CSS_FRAME = 24 * 32,
       CSS_CAPTURE = 2047, CSS_SHOTS = 20, CSS_SAMPLES = 2 * CSS_FRAME };

static const uint8_t css_mask[CSS_SYMBOLS] = {13, 27, 5, 19, 2, 30, 11, 22, 9, 17, 29, 4, 15, 25, 7, 21, 10, 18};

static uint16_t css_crc(const uint8_t *p, unsigned n) {
    uint16_t crc = 0xffff;
    while (n--) {
        uint8_t v = (crc >> 8) ^ *p++;
        v ^= v >> 4;
        crc = (uint16_t)((crc << 8) ^ (v << 12) ^ (v << 5) ^ v);
    }
    return crc;
}

static void css_encode(const uint8_t msg[CSS_BYTES], uint8_t bins[CSS_SYMBOLS]) {
    uint8_t payload[12] = {0};
    memcpy(payload, msg, CSS_BYTES);
    const uint16_t crc = css_crc(msg, CSS_BYTES);
    payload[9] = crc >> 8;
    payload[10] = crc;
    for (unsigned s = 0; s < CSS_SYMBOLS; s++) {
        const unsigned pos = 5 * s, i = pos / 8;
        const unsigned pair = (payload[i] << 8) | payload[i + 1];
        bins[s] = ((pair >> (11 - pos % 8)) & 31) ^ css_mask[s];
    }
}

static bool css_decode(const uint8_t bins[CSS_SYMBOLS], int correction, uint8_t msg[CSS_BYTES]) {
    uint8_t payload[11];
    unsigned pending = 0, bits = 0, bytes = 0;
    for (unsigned s = 0; s < CSS_SYMBOLS; s++) {
        pending = (pending << 5) | (((bins[s] - correction) & 31) ^ css_mask[s]);
        bits += 5;
        if (bits >= 8) {
            bits -= 8;
            payload[bytes++] = (uint8_t)(pending >> bits);
        }
    }
    if ((pending & 3) || css_crc(payload, CSS_BYTES) != (uint16_t)(payload[9] * 256 + payload[10])) return false;
    memcpy(msg, payload, CSS_BYTES);
    return true;
}

/* Two DAC updates per chip. Frequency sweeps from -1 to +1 MHz in 64 samples. */
static void css_plan(const uint8_t msg[CSS_BYTES], lora_plan_t *plan) {
    uint8_t bins[CSS_SYMBOLS];
    css_encode(msg, bins);
    plan->count = 0;
    for (unsigned symbol = 0; symbol < CSS_HEAD + CSS_SYMBOLS; symbol++) {
        int direction = symbol == 4 || symbol == 5 ? -1 : 1;
        const unsigned start = symbol < CSS_HEAD ? 0 : 2 * bins[symbol - CSS_HEAD];
        const uint32_t delta = (uint32_t)direction << 25;
        const uint32_t stop = 64 * (symbol + 1);
        plan->ramps[plan->count++] = (lora_ramp_t){(start - 32) * delta, delta, stop - start};
        if (start) plan->ramps[plan->count++] = (lora_ramp_t){0u - 32 * delta, delta, stop};
    }
}

/* The 2 MS/s capture has exactly 32 samples per chirp. In 64ths of a
 * turn, an ideal upchirp has phase n*n - 32*n modulo 64. */
static const uint8_t css_phase[32] = {
    0, 33, 4, 41, 16, 57, 36, 17, 0, 49, 36, 25, 16, 9, 4, 1,
    0, 1, 4, 9, 16, 25, 36, 49, 0, 17, 36, 57, 16, 41, 4, 33,
};
static const int16_t css_cos[64] = {
    256, 255, 251, 245, 237, 226, 213, 198, 181, 162, 142, 121, 98, 74, 50, 25,
    0, -25, -50, -74, -98, -121, -142, -162, -181, -198, -213, -226, -237, -245, -251, -255,
    -256, -255, -251, -245, -237, -226, -213, -198, -181, -162, -142, -121, -98, -74, -50, -25,
    0, 25, 50, 74, 98, 121, 142, 162, 181, 198, 213, 226, 237, 245, 251, 255,
};

/* Squared matched-filter output. The Q8 references and 32 samples need
 * at most 30 signed bits in each sum, even at full-scale 16-bit input. */
static uint32_t css_power(const iq16_t *x, int direction, unsigned bin) {
    int32_t re = 0, im = 0;
    for (unsigned n = 0; n < CSS_BINS; n++) {
        unsigned phase = direction * css_phase[n] + n * bin;
        const int c = css_cos[phase & 63], s = css_cos[(phase - 16) & 63];
        re += x[n].re * c + x[n].im * s;
        im += x[n].im * c - x[n].re * s;
    }
    re >>= 14;
    im >>= 14;
    return (uint32_t)(re * re + im * im);
}

/* Score two consecutive downchirps. Each correlation is computed only once. */
static int css_find(const iq16_t *x, unsigned count) {
    uint32_t history[CSS_BINS] = {0}, strongest = 0;
    int best = -1;
    for (unsigned n = 4 * CSS_BINS; n + (CSS_SYMBOLS + 1) * CSS_BINS <= count; n++) {
        const uint32_t next = css_power(x + n, -1, 0);
        const uint32_t prev = history[n % CSS_BINS];
        history[n % CSS_BINS] = next;
        const uint32_t score = prev < next ? prev : next;
        if (score > strongest) {
            strongest = score;
            best = (int)n - 5 * CSS_BINS;
        }
    }
    if (best < 0) return -1;
    /* Reject unstructured energy. At least 1/6 of the power in each SFD
     * chirp must correlate. css_power returns the squared mean divided by 4. */
    for (unsigned symbol = 4; symbol <= 5; symbol++) {
        const iq16_t *p = x + best + symbol * CSS_BINS;
        uint64_t total = 0;
        for (unsigned i = 0; i < CSS_BINS; i++)
            total += (uint32_t)(p[i].re * p[i].re) + (uint32_t)(p[i].im * p[i].im);
        if (total > (uint64_t)css_power(p, -1, 0) * (4 * CSS_BINS * 6)) return -1;
    }
    return best;
}

static unsigned css_peak(const iq16_t *x, unsigned half, uint32_t *peak, uint32_t *others) {
    unsigned bin = 0;
    *peak = *others = 0;
    for (unsigned i = 0; i < CSS_BINS; i++) {
        const uint32_t p = css_power(x, 1, 2 * i + half);
        *others += p;
        if (p > *peak) {
            *peak = p;
            bin = i;
        }
    }
    *others -= *peak;
    return bin;
}

typedef struct {
    uint8_t data[CSS_BYTES];
    unsigned position;
    int peak_db10;
} css_frame_t;

static bool css_receive(const iq16_t *x, unsigned count, css_frame_t *frame) {
    if (count < CSS_FRAME || count > CSS_CAPTURE) return false;
    const int start = css_find(x, count);
    if (start < 0) return false;
    /* Crystal error moves the two downchirps and the four upchirps in
     * opposite directions. Align to nearby chips and use the preamble's
     * actual peak as the frequency correction common to the data symbols. */
    static const int shifts[] = {0, -1, 1, -2, 2};
    for (unsigned i = 0; i < sizeof(shifts) / sizeof(shifts[0]); i++) {
        int at = start + shifts[i];
        if (at < 0 || (unsigned)at + CSS_FRAME > count) continue;
        const iq16_t *p = x + at;
        /* Try the ordinary DFT grid and one shifted by half a bin.
         * This handles carrier offsets near multiples of 31.25 kHz. */
        for (unsigned half = 0; half <= 1; half++) {
            uint32_t peak, others;
            unsigned correction = css_peak(p + CSS_BINS, half, &peak, &others);
            if (peak <= others / 3 || css_peak(p + 2 * CSS_BINS, half, &peak, &others) != correction ||
                peak <= others / 3) continue;
            uint8_t bins[CSS_SYMBOLS];
            uint64_t signal = 0, residual = 0;
            for (unsigned s = 0; s < CSS_SYMBOLS; s++) {
                bins[s] = css_peak(p + (CSS_HEAD + s) * CSS_BINS, half, &peak, &others);
                signal += peak;
                residual += others;
            }
            if (!signal || !css_decode(bins, (int)correction, frame->data)) continue;
            frame->position = (unsigned)at;
            frame->peak_db10 = (int)lrintf(100 * log10f(31.0f * signal / (residual + 1)));
            return true;
        }
    }
    return false;
}
