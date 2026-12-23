#include "lora_track.h"

#include <math.h>
#include <string.h>

#ifdef ESP_PLATFORM
#include "esp_attr.h"
#else
#define IRAM_ATTR
#endif

#define FFT_SIZE       256
#define SYMBOL_SAMPLES 157  /* whole samples in a symbol */
#define BANDWIDTH_BINS 104  /* 812.5 kHz */
#define PEAK_ONE       256  /* one bin */
#define PEAK_CIRCLE    (BANDWIDTH_BINS * PEAK_ONE)
#define CHIPS          64
#define SLOPE          169  /* bins that a chirp rises per sample, times 256 */
#define BIN_TIME       388  /* samples per bin, times 256 */
#define INPUT_BITS     13
#define PREAMBLE       14
#define DATA_SYMBOLS   22
#define MIN_SYMBOLS    11 /* half of the bits of every codeword are enough without interference */
#define SYMBOL_BITS    6
#define ALIGN_PEAK     (PEAK_CIRCLE / CHIPS) /* the two chirps before the data stand for 1 */
#define PI_F           3.14159265358979f

static iq16_t twiddle[3 * FFT_SIZE / 4], down_chirp[SYMBOL_SAMPLES], work[FFT_SIZE];
static uint8_t order[FFT_SIZE]; /* place of each bin in the output of the transform */

/* Codeword of each nibble: the nibble, lowest bit first, and four parity bits. */
static const uint8_t codewords[16] = {0x00, 0xd1, 0x72, 0xa3, 0xb4, 0x65, 0xc6, 0x17,
                                      0xe8, 0x39, 0x9a, 0x4b, 0x5c, 0x8d, 0x2e, 0xff};
static const uint8_t whitening[LORA_BYTES] = {0xff, 0xfe, 0xfc, 0xf8, 0xf0, 0xe1, 0xc2, 0x85};

static iq16_t unit(float angle) {
    return (iq16_t){(int16_t)lrintf(32767 * cosf(angle)), (int16_t)lrintf(32767 * sinf(angle))};
}

void lora_track_init(void) {
    for (unsigned i = 0; i < 3 * FFT_SIZE / 4; i++) twiddle[i] = unit(-2 * PI_F * i / FFT_SIZE);
    for (unsigned i = 0; i < FFT_SIZE; i++)
        order[i] = (uint8_t)((i & 3) << 6 | (i & 12) << 2 | (i & 48) >> 2 | i >> 6);
    const float symbol = (float)LORA_SYMBOL_TIME / LORA_TIME_ONE;
    for (unsigned i = 0; i < SYMBOL_SAMPLES; i++) {
        const float chips = CHIPS * i / symbol;
        down_chirp[i] = unit(-PI_F * (chips * chips / CHIPS - chips));
    }
}

static inline iq16_t turned(int32_t re, int32_t im, iq16_t w) {
    return (iq16_t){(int16_t)((re * w.re - im * w.im) >> 17), (int16_t)((re * w.im + im * w.re) >> 17)};
}

/* Radix-4 transform of work[], scaled by 1 / FFT_SIZE, with its output in the order of order[]. */
static void IRAM_ATTR transform(void) {
    for (unsigned size = FFT_SIZE, stride = 1; size > 1; size >>= 2, stride <<= 2) {
        const unsigned part = size / 4;
        for (unsigned k = 0; k < part; k++) {
            const iq16_t w1 = twiddle[k * stride], w2 = twiddle[2 * k * stride], w3 = twiddle[3 * k * stride];
            for (iq16_t *a = work + k; a < work + FFT_SIZE; a += size) {
                iq16_t *b = a + part, *c = b + part, *d = c + part;
                const int32_t sum_re = a->re + c->re, sum_im = a->im + c->im;
                const int32_t gap_re = a->re - c->re, gap_im = a->im - c->im;
                const int32_t odd_re = b->re + d->re, odd_im = b->im + d->im;
                const int32_t off_re = b->re - d->re, off_im = b->im - d->im;
                *a = (iq16_t){(int16_t)((sum_re + odd_re) >> 2), (int16_t)((sum_im + odd_im) >> 2)};
                *b = turned(gap_re + off_im, gap_im - off_re, w1);
                *c = turned(sum_re - odd_re, sum_im - odd_im, w2);
                *d = turned(gap_re - off_im, gap_im + off_re, w3);
            }
        }
    }
}

static inline uint32_t power(iq16_t v) {
    return (uint32_t)(v.re * v.re) + (uint32_t)(v.im * v.im);
}
/* A chirp that wraps continues one bandwidth lower, so both places are added. */
static inline uint32_t bin_power(unsigned bin) {
    return power(work[order[bin]]) + power(work[order[bin + FFT_SIZE - BANDWIDTH_BINS]]);
}

typedef struct {
    const iq16_t *x;
    unsigned count;
    int shift; /* brings the samples to INPUT_BITS */
} record_t;

static record_t record(const iq16_t *x, unsigned count, unsigned peak) {
    int used = 0;
    while (peak >> used) used++;
    return (record_t){x, count, INPUT_BITS - used};
}

/* Position of the strongest bin for a symbol that starts at a time, or -1 outside the recording. */
static int32_t IRAM_ATTR peak_at(const record_t *r, int32_t at) {
    const int32_t whole = (at + LORA_TIME_ONE - 1) >> 8;
    if (whole < 0 || whole + SYMBOL_SAMPLES > (int32_t)r->count) return -1;
    const iq16_t *in = r->x + whole;
    const int up = r->shift > 0 ? r->shift : 0, down = 15 + up - r->shift;
    for (unsigned i = 0; i < SYMBOL_SAMPLES; i++) {
        const int32_t re = in[i].re * (1 << up), im = in[i].im * (1 << up);
        const iq16_t c = down_chirp[i];
        work[i] = (iq16_t){(int16_t)((re * c.re - im * c.im) >> down), (int16_t)((re * c.im + im * c.re) >> down)};
    }
    memset(work + SYMBOL_SAMPLES, 0, sizeof(work) - SYMBOL_SAMPLES * sizeof(work[0]));
    transform();
    uint32_t top = 0;
    unsigned best = 0;
    for (unsigned bin = 0; bin < BANDWIDTH_BINS; bin++) {
        const uint32_t p = bin_power(bin);
        if (p > top) {
            top = p;
            best = bin;
        }
    }
    const float left = sqrtf((float)bin_power(best ? best - 1 : BANDWIDTH_BINS - 1));
    const float right = sqrtf((float)bin_power(best + 1 < BANDWIDTH_BINS ? best + 1 : 0));
    const float curve = 2 * sqrtf((float)top) - left - right;
    int32_t peak = (int32_t)best * PEAK_ONE + (curve > 0 ? (int32_t)(PEAK_ONE / 2 * (right - left) / curve) : 0);
    peak -= SLOPE * (whole * LORA_TIME_ONE - at) / LORA_TIME_ONE; /* the window began late by a fraction */
    return peak < 0 ? peak + PEAK_CIRCLE : peak >= PEAK_CIRCLE ? peak - PEAK_CIRCLE : peak;
}

/* The shorter way around the circle. */
static int32_t centered(int32_t peak) {
    while (peak >= PEAK_CIRCLE / 2) peak -= PEAK_CIRCLE;
    while (peak < -PEAK_CIRCLE / 2) peak += PEAK_CIRCLE;
    return peak;
}
static unsigned nearest_chip(int32_t peak) {
    return (unsigned)((peak * CHIPS + PEAK_CIRCLE / 2) / PEAK_CIRCLE) % CHIPS;
}
static bool is_chip(int32_t peak, unsigned chip) {
    return peak >= 0 && ((nearest_chip(peak) - chip + 1) & (CHIPS - 1)) <= 2;
}
static int32_t bins_to_time(int32_t peak) {
    return peak * BIN_TIME / PEAK_ONE;
}

/* Place of the sync symbols after a symbol boundary inside the preamble, or -1. */
static int find_sync(const record_t *r, int32_t boundary, uint8_t sync) {
    const unsigned first = (sync >> 4) * 8, second = (sync & 15) * 8;
    for (int symbol = 0; symbol <= PREAMBLE; symbol++) {
        const int32_t at = boundary + symbol * LORA_SYMBOL_TIME, peak = peak_at(r, at);
        if (is_chip(peak, first)) return is_chip(peak_at(r, at + LORA_SYMBOL_TIME), second) ? symbol : -1;
        if (!is_chip(peak, 0)) return -1;
    }
    return -1;
}

bool lora_find(const iq16_t *x, unsigned count, unsigned peak, int32_t *start) {
    return lora_find_sync(x, count, peak, start, LORA_SYNC_PEER);
}

bool lora_find_sync(const iq16_t *x, unsigned count, unsigned peak, int32_t *start, uint8_t sync) {
    const record_t r = record(x, count, peak);
    int32_t previous = -1;
    unsigned run = 0;
    for (int32_t at = 0;; at += LORA_SYMBOL_TIME) {
        const int32_t now = peak_at(&r, at);
        if (now < 0) return false;
        const int32_t change = previous < 0 ? PEAK_CIRCLE : centered(now - previous);
        run = change > -PEAK_ONE && change < PEAK_ONE ? run + 1 : 1;
        previous = now;
        if (run < 3) continue;
        const int32_t boundary = at - bins_to_time(now);
        const int symbol = find_sync(&r, boundary, sync);
        if (symbol < 0) continue;
        *start = boundary + (symbol - PREAMBLE) * LORA_SYMBOL_TIME;
        return true;
    }
}

static void unpack(const uint8_t values[DATA_SYMBOLS], unsigned received, lora_frame_t *frame) {
    uint8_t bits[DATA_SYMBOLS * SYMBOL_BITS];
    for (unsigned i = 0; i < sizeof(bits); i++) bits[i] = values[i / SYMBOL_BITS] >> i % SYMBOL_BITS & 1;
    memset(frame, 0, sizeof(*frame));
    for (unsigned nibble = 0; nibble < 2 * LORA_BYTES; nibble++) {
        unsigned word = 0, known = 0, best = 0, distance = 9;
        bool tie = false;
        for (unsigned bit = 0; bit < 8; bit++) {
            const unsigned place = nibble + 2 * LORA_BYTES * bit;
            word |= (unsigned)bits[place] << bit;
            known |= (unsigned)(place < received * SYMBOL_BITS) << bit;
        }
        for (unsigned value = 0; value < 16; value++) {
            const unsigned wrong = (unsigned)__builtin_popcount((codewords[value] ^ word) & known);
            tie = wrong == distance || (tie && wrong > distance);
            if (wrong >= distance) continue;
            distance = wrong;
            best = value;
        }
        frame->fixed += distance;
        frame->failed += tie;
        frame->data[nibble / 2] |= best << (nibble & 1 ? 4 : 0);
    }
    for (unsigned i = 0; i < LORA_BYTES; i++) frame->data[i] ^= whitening[i];
}

bool lora_receive(const iq16_t *x, unsigned count, unsigned peak, int32_t *start, lora_frame_t *frame) {
    const record_t r = record(x, count, peak);
    int32_t at = *start + LORA_ALIGN_QUARTERS * LORA_SYMBOL_TIME / 4;
    int32_t first = peak_at(&r, at), second = peak_at(&r, at + LORA_SYMBOL_TIME);
    if (first < 0 || second < 0) return false;
    first = centered(first - ALIGN_PEAK);
    second = centered(second - ALIGN_PEAK);
    /* Interference on one of the two chirps would misplace everything, and then the prediction is better. */
    const int32_t difference = centered(first - second);
    if (difference > -PEAK_ONE && difference < PEAK_ONE) {
        const int32_t shift = -bins_to_time(second + difference / 2);
        at += shift;
        *start += shift;
    }
    uint8_t values[DATA_SYMBOLS] = {0};
    unsigned received = 0;
    for (; received < DATA_SYMBOLS; received++) {
        const int32_t p = peak_at(&r, at + (int32_t)(received + 2) * LORA_SYMBOL_TIME);
        if (p < 0) break;
        const unsigned value = (nearest_chip(p) - 1) & (CHIPS - 1);
        values[received] = (uint8_t)(value ^ value >> 1);
    }
    if (received < MIN_SYMBOLS) return false;
    unpack(values, received, frame);
    return true;
}
