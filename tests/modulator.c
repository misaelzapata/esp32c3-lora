/* Modulates packets with random contents and decodes them as the receiver would. Prints how many came out
 * right, for each direction of the chirps. */
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "lora_modulator.h"
#include "device_mesh.h"

#define PACKETS   40
#define RECORDING 32700
#define UPSAMPLE  4    /* the receiver records at 16 MS/s */
#define LEAD_US   1359 /* where the receiver starts to record a packet that it expects */

static uint32_t sent[LORA_TX_SAMPLES], full[LORA_TX_SAMPLES], words[RECORDING];
static iq16_t channel[RECORDING / CHANNEL_DECIMATION];

static int check_plan(const uint8_t data[LORA_BYTES], bool inverted, uint8_t sync) {
    lora_plan_t plan;
    uint32_t table[LORA_PHASES], phase = 0;
    lora_phase_table(inverted, table);
    lora_plan(data, sync, &plan);
    lora_modulate_sync(data, inverted, sync, full);
    unsigned n = 0;
    for (unsigned k = 0; k < plan.count; k++) {
        const lora_ramp_t r = plan.ramps[k];
        if (r.end <= n || r.end > LORA_TX_SAMPLES) return 0;
        uint32_t step = r.step;
        while (n < r.end) {
            phase += step;
            step += r.delta;
            if (full[n++] != table[phase >> (32 - LORA_PHASE_BITS)]) return 0;
        }
    }
    return n == LORA_TX_SAMPLES;
}

static int field(uint32_t word, unsigned shift) {
    return (int)((word >> shift & 1023) ^ 512) - 512;
}

/* Hold each sample, move the signal 4 MHz up and store I and minus Q, as the board does. */
static void record(void) {
    for (unsigned n = 0; n < RECORDING; n++) {
        const unsigned at = (n + LEAD_US * 16) / UPSAMPLE;
        int i = 0, q = 0;
        if (at < LORA_TX_SAMPLES) {
            i = field(sent[at], 0);
            q = field(sent[at], 10);
        }
        static const int turns[4][2] = {{1, 0}, {0, 1}, {-1, 0}, {0, -1}};
        const int re = (i * turns[n % 4][0] - q * turns[n % 4][1]) / 16;
        const int im = (i * turns[n % 4][1] + q * turns[n % 4][0]) / 16;
        words[n] = ((uint32_t)re & 1023) | ((uint32_t)-im & 1023) << 10;
    }
}

int main(void) {
    lora_track_init();
    lora_modulator_init();
    for (int inverted = 0; inverted < 2; inverted++) {
        unsigned right = 0;
        for (unsigned k = 0; k < PACKETS; k++) {
            uint8_t data[LORA_BYTES];
            for (unsigned i = 0; i < LORA_BYTES; i++) data[i] = (uint8_t)(256 * drand48());
            if (k % 2) {
                lora_modulate_data(data, inverted, sent); /* over the previous packet's words */
                lora_modulate(data, inverted, full);
                if (memcmp(sent, full, sizeof(sent))) return 1;
            } else
                lora_modulate(data, inverted, sent);
            if (!check_plan(data, inverted, 0x12) || !check_plan(data, inverted, 0x34) ||
                !check_plan(data, inverted, 0x45) || !check_plan(data, inverted, 0x56) ||
                !check_plan(data, inverted, ND_SYNC)) return 2;
            record();
            const iq_piece_t piece = {words, RECORDING};
            unsigned peak;
            const unsigned count = channel_filter(&piece, 1, inverted, channel, &peak);
            int32_t start = -LEAD_US * 2 * LORA_TIME_ONE;
            lora_frame_t frame;
            right += lora_receive(channel, count, peak, &start, &frame) && !frame.failed &&
                     !memcmp(frame.data, data, sizeof(data));
        }
        printf("%u ", right);
    }
    printf("\n");
}
