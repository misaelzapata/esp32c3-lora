#include "channel_filter.h"

#ifdef ESP_PLATFORM
#include "esp_attr.h"
#else
#define IRAM_ATTR
#endif

typedef struct {
    int32_t re, im;
} sum_t;

static inline int32_t part_i(uint32_t word) { return (int32_t)(word << 22) >> 22; }
static inline int32_t part_q(uint32_t word) { return (int32_t)(word << 12) >> 22; }

/* Four samples turned by a quarter of a circle each, which moves the channel to zero, and added. */
static inline __attribute__((always_inline)) sum_t quarter(const uint32_t *w) {
    return (sum_t){part_i(w[0]) - part_q(w[1]) - part_i(w[2]) + part_q(w[3]),
                   part_q(w[2]) - part_q(w[0]) - part_i(w[1]) + part_i(w[3])};
}

unsigned IRAM_ATTR channel_filter(const iq_piece_t *pieces, unsigned piece_count, bool mirror, iq16_t *out,
                                  unsigned *peak) {
    uint32_t joined[CHANNEL_DECIMATION];
    unsigned piece = 0, at = 0, produced = 0;
    uint32_t bits = 0;
    sum_t before = {0, 0}, last = {0, 0};
    for (;;) {
        const uint32_t *block;
        while (piece < piece_count && at == pieces[piece].count) {
            piece++;
            at = 0;
        }
        if (piece == piece_count) break;
        if (pieces[piece].count - at >= CHANNEL_DECIMATION) {
            block = pieces[piece].words + at;
            at += CHANNEL_DECIMATION;
        } else {
            unsigned have = 0;
            while (have < CHANNEL_DECIMATION && piece < piece_count) {
                if (at == pieces[piece].count) {
                    piece++;
                    at = 0;
                } else
                    joined[have++] = pieces[piece].words[at++];
            }
            if (have < CHANNEL_DECIMATION) break;
            block = joined;
        }
        /* Taps 1 3 3 1 on the sums remove what the second halving would fold onto the channel. */
        const sum_t a = quarter(block), b = quarter(block + 4);
        const int32_t re = before.re + b.re + 3 * (last.re + a.re);
        int32_t im = before.im + b.im + 3 * (last.im + a.im);
        before = a;
        last = b;
        if (mirror) im = -im;
        bits |= (uint32_t)(re ^ re >> 31) | (uint32_t)(im ^ im >> 31);
        out[produced++] = (iq16_t){(int16_t)re, (int16_t)im};
    }
    *peak = bits;
    return produced;
}
