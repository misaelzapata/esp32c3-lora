#include "lora_modulator.h"

#include <math.h>

/* Time is counted in 64ths of a chip. A chip lasts 4000000 / 812500 samples, so a sample is exactly 13. */
#define SAMPLE_UNITS   13
#define CHIP_UNITS     64
#define SYMBOL_UNITS   (64 * CHIP_UNITS)
/* Phase turns by this, out of 2^32 per sample, for each unit of frequency: 812500 / 4096 Hz. */
#define PHASE_PER_UNIT (13 * 16384)

#define PREAMBLE     14
#define DOWNCHIRPS   16 /* symbol where they begin */
#define DATA_START   (18 * SYMBOL_UNITS + SYMBOL_UNITS / 4)
#define DATA_SYMBOLS 22
#define SYMBOL_BITS  6
#define AMPLITUDE    96 /* DAC codes. Leave headroom for the C3 transmit path. */
#define TABLE_BITS   LORA_PHASE_BITS
#define TABLE_SIZE   LORA_PHASES

/* Codeword of each nibble: the nibble, lowest bit first, and four parity bits. */
static const uint8_t codewords[16] = {0x00, 0xd1, 0x72, 0xa3, 0xb4, 0x65, 0xc6, 0x17,
                                      0xe8, 0x39, 0x9a, 0x4b, 0x5c, 0x8d, 0x2e, 0xff};
static const uint8_t whitening[LORA_BYTES] = {0xff, 0xfe, 0xfc, 0xf8, 0xf0, 0xe1, 0xc2, 0x85};

static int16_t sine[TABLE_SIZE];

_Static_assert(LORA_TX_SAMPLES * SAMPLE_UNITS == LORA_END_QUARTERS * SYMBOL_UNITS / 4, "frame length");
_Static_assert(LORA_TX_DATA == (DATA_START + 2 * SYMBOL_UNITS + SAMPLE_UNITS - 1) / SAMPLE_UNITS, "data start");
_Static_assert(LORA_TX_US * (LORA_TX_RATE / 1000000) == LORA_TX_SAMPLES, "frame duration");

void lora_modulator_init(void) {
    for (unsigned i = 0; i < TABLE_SIZE; i++)
        sine[i] = (int16_t)lrintf(AMPLITUDE * sinf(6.2831853f * (float)i / TABLE_SIZE));
}

/* The chip shift of each data symbol: coding, interleaving and Gray mapping. */
static void encode(const uint8_t data[LORA_BYTES], uint8_t shifts[DATA_SYMBOLS]) {
    uint8_t bits[DATA_SYMBOLS * SYMBOL_BITS] = {0};
    for (unsigned nibble = 0; nibble < 2 * LORA_BYTES; nibble++) {
        const unsigned byte = data[nibble / 2] ^ whitening[nibble / 2];
        const unsigned word = codewords[byte >> (nibble & 1 ? 4 : 0) & 15];
        for (unsigned bit = 0; bit < 8; bit++) bits[nibble + 2 * LORA_BYTES * bit] = word >> bit & 1;
    }
    for (unsigned i = 0; i < DATA_SYMBOLS; i++) {
        unsigned gray = 0;
        for (unsigned bit = 0; bit < SYMBOL_BITS; bit++) gray |= (unsigned)bits[SYMBOL_BITS * i + bit] << bit;
        unsigned value = gray;
        while (gray >>= 1) value ^= gray;
        shifts[i] = (uint8_t)((value + 1) % 64);
    }
}

static unsigned chip_shift(unsigned symbol, const uint8_t shifts[DATA_SYMBOLS], uint8_t sync) {
    if (symbol < PREAMBLE) return 0;
    if (symbol == PREAMBLE) return (sync >> 4) * 8;
    if (symbol == PREAMBLE + 1) return (sync & 15) * 8;
    if (symbol < DOWNCHIRPS + 4) return 1;
    return shifts[symbol - DOWNCHIRPS - 4];
}

/* Compile the entire packet in the short gap between 250 Hz slots. Segment boundaries
 * fall between samples. Rounding each symbol length separately would accumulate drift. */
void lora_plan(const uint8_t data[LORA_BYTES], uint8_t sync, lora_plan_t *plan) {
    uint8_t shifts[DATA_SYMBOLS];
    encode(data, shifts);
    plan->count = 0;
    unsigned at = 0;
    for (unsigned i = 0; i < 43; i++) {
        const bool down = i >= DOWNCHIRPS && i <= DOWNCHIRPS + 2;
        const unsigned length = i == DOWNCHIRPS + 2 ? SYMBOL_UNITS / 4 : SYMBOL_UNITS;
        const unsigned shift = down ? 0 : chip_shift(i - (i > DOWNCHIRPS + 2), shifts, sync);
        const unsigned stop = at + length;
        const int slope = down ? -PHASE_PER_UNIT : PHASE_PER_UNIT;
        for (unsigned t = at; t < stop;) {
            const unsigned q = (t - at + shift * CHIP_UNITS) % SYMBOL_UNITS;
            const unsigned wrap = t + SYMBOL_UNITS - q;
            const unsigned end = wrap < stop ? wrap : stop;
            const unsigned first = (t + SAMPLE_UNITS - 1) / SAMPLE_UNITS;
            const unsigned last = (end + SAMPLE_UNITS - 1) / SAMPLE_UNITS;
            if (first < last) {
                const int f = (int)(q + first * SAMPLE_UNITS - t) - SYMBOL_UNITS / 2;
                plan->ramps[plan->count++] = (lora_ramp_t){(uint32_t)(f * slope),
                                                          (uint32_t)(SAMPLE_UNITS * slope), last};
            }
            t = end;
        }
        at = stop;
    }
}

static uint32_t iq_word(unsigned at, bool inverted) {
    const int i = sine[(at + TABLE_SIZE / 4) % TABLE_SIZE];
    const int q = inverted ? -sine[at] : sine[at];
    return ((uint32_t)i & 1023) | ((uint32_t)q & 1023) << 10;
}

void lora_phase_table(bool inverted, uint32_t table[LORA_PHASES]) {
    for (unsigned i = 0; i < LORA_PHASES; i++) table[i] = iq_word(i, inverted);
}

/* Frequency at a time, from -SYMBOL_UNITS / 2 to SYMBOL_UNITS / 2. */
static int32_t frequency(uint32_t time, const uint8_t shifts[DATA_SYMBOLS], uint8_t sync) {
    if (time >= DOWNCHIRPS * SYMBOL_UNITS && time < DATA_START)
        return SYMBOL_UNITS / 2 - (int32_t)(time % SYMBOL_UNITS);
    if (time >= DATA_START) time -= SYMBOL_UNITS / 4; /* the last downchirp is a quarter long */
    const unsigned symbol = time / SYMBOL_UNITS;
    const unsigned shift = chip_shift(symbol, shifts, sync);
    return (int32_t)((time + shift * CHIP_UNITS) % SYMBOL_UNITS) - SYMBOL_UNITS / 2;
}

/* Writes the samples from `from` on, starting from the phase that the earlier ones add up to. */
static void synthesize(const uint8_t shifts[DATA_SYMBOLS], bool inverted, uint8_t sync, unsigned from, uint32_t phase,
                       uint32_t *words) {
    for (unsigned n = from; n < LORA_TX_SAMPLES; n++) {
        phase += (uint32_t)(frequency(n * SAMPLE_UNITS, shifts, sync) * PHASE_PER_UNIT);
        const unsigned at = phase >> (32 - TABLE_BITS);
        words[n] = iq_word(at, inverted);
    }
}

void lora_modulate(const uint8_t data[LORA_BYTES], bool inverted, uint32_t words[LORA_TX_SAMPLES]) {
    lora_modulate_sync(data, inverted, LORA_SYNC_PEER, words);
}

void lora_modulate_sync(const uint8_t data[LORA_BYTES], bool inverted, uint8_t sync, uint32_t words[LORA_TX_SAMPLES]) {
    uint8_t shifts[DATA_SYMBOLS];
    encode(data, shifts);
    synthesize(shifts, inverted, sync, 0, 0, words);
}

void lora_modulate_data(const uint8_t data[LORA_BYTES], bool inverted, uint32_t words[LORA_TX_SAMPLES]) {
    static uint32_t phase_at_data; /* the same for every packet */
    static bool known;
    uint8_t shifts[DATA_SYMBOLS];
    encode(data, shifts);
    if (!known) {
        for (unsigned n = 0; n < LORA_TX_DATA; n++)
            phase_at_data += (uint32_t)(frequency(n * SAMPLE_UNITS, shifts, LORA_SYNC_PEER) * PHASE_PER_UNIT);
        known = true;
    }
    synthesize(shifts, inverted, LORA_SYNC_PEER, LORA_TX_DATA, phase_at_data, words);
}
