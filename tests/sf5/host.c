/* Portable SF5 tests. Build with channel_filter.c and lora_modulator.c. */
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include "css5.h"

#define TAU 6.283185307179586
#define CAPTURE 16380u
static uint32_t adc[CAPTURE];
static iq16_t iq[CSS_CAPTURE], dac[CSS_SAMPLES * 10];
static uint32_t random_state = 73;

static unsigned draw(void) {
    random_state = random_state * 1664525u + 1013904223u;
    return random_state >> 8;
}

static void check_format(void) {
    const uint8_t msg[] = "123456789";
    const uint8_t expected[] = {11, 31, 28, 16, 4, 19, 10, 3, 15, 9, 6, 23, 31, 23, 14, 28, 28, 22};
    uint8_t bins[CSS_SYMBOLS], decoded[CSS_BYTES];
    assert(css_crc(msg, CSS_BYTES) == 0x29b1);
    css_encode(msg, bins);
    assert(!memcmp(bins, expected, sizeof bins));
    for (unsigned bit = 0; bit < 90; bit++) {
        bins[bit / 5] ^= 1u << (bit % 5);
        assert(!css_decode(bins, 0, decoded));
        bins[bit / 5] ^= 1u << (bit % 5);
    }
    for (int offset = -31; offset <= 31; offset++) {
        for (unsigned s = 0; s < CSS_SYMBOLS; s++) bins[s] = (expected[s] + offset) & 31;
        assert(css_decode(bins, offset, decoded));
        assert(!memcmp(msg, decoded, CSS_BYTES));
    }
}

static int16_t unpack(uint32_t word, unsigned shift) {
    return (int16_t)((int)(((word >> shift) & 1023) ^ 512) - 512);
}

/* The same table, ramps and unsigned accumulator as the C3 playback loop. */
static void c3_wave(const uint8_t msg[CSS_BYTES]) {
    lora_plan_t plan;
    uint32_t table[LORA_PHASES], phase = 0;
    css_plan(msg, &plan);
    lora_phase_table(false, table);
    unsigned n = 0;
    for (unsigned i = 0; i < plan.count; i++) {
        lora_ramp_t ramp = plan.ramps[i];
        assert(n < ramp.end && ramp.end <= CSS_SAMPLES);
        while (n < ramp.end) {
            phase += ramp.step;
            ramp.step += ramp.delta;
            uint32_t word = table[phase >> (32 - LORA_PHASE_BITS)];
            dac[n++] = (iq16_t){unpack(word, 0), unpack(word, 10)};
        }
    }
    assert(n == CSS_SAMPLES);
}

/* Independent 40 MS/s generation using offcats' frequency convention. */
static void s3_wave(const uint8_t msg[CSS_BYTES]) {
    uint8_t bins[CSS_SYMBOLS];
    css_encode(msg, bins);
    double phase = 0;
    for (unsigned n = 0; n < 10 * CSS_SAMPLES; n++) {
        unsigned symbol = n / 640;
        unsigned shift = symbol < CSS_HEAD ? 0 : bins[symbol - CSS_HEAD];
        double frequency = ((n + 20 * shift) % 640) / 640.0 - .5;
        if (symbol == 4 || symbol == 5) frequency = -frequency;
        phase += TAU * frequency / 20.0;
        dac[n] = (iq16_t){(int16_t)lrint(96 * cos(phase)), (int16_t)lrint(96 * sin(phase))};
    }
}

/* ADC records I and -Q with the LO 4 MHz below the carrier. */
enum capture_mode { SINGLE, REPEATED, NO_SIGNAL };
static void capture(unsigned start, int cfo, bool s3, enum capture_mode mode) {
    for (unsigned n = 0; n < CAPTURE; n++) {
        /* S3 loops without a gap. C3 leaves 128 us between 384 us frames. */
        const unsigned period = s3 ? 6144 : 8192;
        unsigned t = mode == REPEATED ? (n + start) % period : n - start;
        iq16_t sample = {0};
        if (mode != NO_SIGNAL && t < CSS_FRAME * 8) sample = dac[s3 ? t * 5 / 2 : t / 4];
        double a = TAU * (4e6 + cfo) * n / 16e6;
        int re = (int)lrint(sample.re * cos(a) - sample.im * sin(a)) + (int)(draw() % 49) - 24;
        int im = (int)lrint(sample.re * sin(a) + sample.im * cos(a)) + (int)(draw() % 49) - 24;
        adc[n] = ((uint32_t)re & 1023) | (((uint32_t)-im & 1023) << 10);
    }
}

static bool receive(css_frame_t *result) {
    for (unsigned offset = 0; offset <= 4; offset += 4) {
        const iq_piece_t piece = {adc + offset, CAPTURE - offset};
        unsigned peak;
        unsigned count = channel_filter(&piece, 1, false, iq, &peak);
        assert(count == CSS_CAPTURE);
        if (css_receive(iq, count, result)) return true;
    }
    return false;
}

static int repeated(void) {
    css_frame_t frame;
    for (int s3 = 0; s3 <= 1; s3++) {
        unsigned hits = 0;
        for (unsigned run = 0; run < 100; run++) {
            const int cfo = (int)(draw() % 162001) - 81000;
            uint8_t msg[CSS_BYTES];
            for (unsigned i = 0; i < CSS_BYTES; i++) msg[i] = (uint8_t)draw();
            if (s3) s3_wave(msg);
            else c3_wave(msg);
            for (unsigned shot = 0; shot < CSS_SHOTS; shot++) {
                capture(draw() % 8192, cfo, s3, REPEATED);
                if (!receive(&frame)) continue;
                assert(!memcmp(frame.data, msg, CSS_BYTES));
                hits++;
            }
        }
        printf("SF5 simulated %s repeated frames, %u/2000 matched\n", s3 ? "S3" : "C3", hits);
        if (hits != 100 * CSS_SHOTS) return 1;
    }
    return 0;
}

int main(int argc, char **argv) {
    lora_modulator_init();
    if (argc == 2 && !strcmp(argv[1], "--stress")) return repeated();
    if (argc != 1) return 2;
    check_format();
    css_frame_t frame;
    assert(!css_receive(iq, CSS_FRAME - 1, &frame));
    assert(!css_receive(iq, CSS_CAPTURE, &frame));
    for (unsigned i = 0; i < 50; i++) {
        capture(0, 0, false, NO_SIGNAL);
        assert(!receive(&frame));
    }
    const uint8_t vector[] = "123456789";
    c3_wave(vector);
    memset(dac + 4 * 64, 0, 2 * 64 * sizeof(*dac)); /* missing SFD */
    capture(807, 0, false, SINGLE);
    assert(!receive(&frame));
    c3_wave(vector);
    memcpy(dac + 6 * 64, dac, 64 * sizeof(*dac)); /* corrupt one data chirp */
    capture(807, 0, false, SINGLE);
    assert(!receive(&frame));
    const int offsets[] = {-81000, -62500, -31250, -25000, 0, 25000, 31250, 62500, 81000};
    unsigned hits = 0;
    for (int s3 = 0; s3 <= 1; s3++) {
        for (unsigned f = 0; f < sizeof offsets / sizeof offsets[0]; f++) {
            for (unsigned timing = 0; timing < 8 * 4; timing++) {
                uint8_t msg[CSS_BYTES];
                for (unsigned i = 0; i < CSS_BYTES; i++) msg[i] = (uint8_t)draw();
                if (s3) s3_wave(msg);
                else c3_wave(msg);
                const unsigned start = 8 * (20 + draw() % 1200) + timing % 8;
                capture(start, offsets[f], s3, SINGLE);
                if (receive(&frame)) {
                    assert(!memcmp(frame.data, msg, CSS_BYTES));
                    assert(abs((int)frame.position - (int)start / 8) <= 5);
                    hits++;
                } else {
                    fprintf(stderr, "%s missed at %+d Hz, phase %u\n", s3 ? "S3" : "C3", offsets[f], timing % 8);
                    return 1;
                }
            }
        }
    }
    printf("SF5 host tests passed, %u noisy frames received, 90 single-bit changes and 50 noise windows rejected\n", hits);
    return 0;
}
