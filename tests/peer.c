/* Run the actual C3 peer commands, filter and decoder on a simulated board.
 * Arguments are a serial command, receive scenario, IQ polarity and carrier offset in Hz. */
#include "board.h"
#include "lora_modulator.h"

#define TX_PACKET_US 4000
static uint32_t air[LORA_TX_SAMPLES];
static int carrier;
static const char *scenario;
static uint8_t sync_word;
static bool mirror;
static unsigned captures;
static const uint8_t message[] = {0x00, 0xff, 0x88, 0x99, 0x0a, 0x0d, 0x34, 0x12};

static int field(uint32_t word, unsigned shift) {
    return (int)((word >> shift & 1023) ^ 512) - 512;
}

static unsigned peer_record(uint32_t when, long_result_t *r) {
    if (when > now_us) now_us = when;
    *r = (long_result_t){.lower_end = LOWER_END, .upper_start = LOWER_END, .upper_end = UPPER_END,
                         .start_us = (int64_t)now_us};
    uint8_t bytes[LORA_BYTES];
    memcpy(bytes, message, sizeof(bytes));
    if (!strcmp(scenario, "changing")) bytes[0] = ++captures;
    lora_modulate_sync(bytes, mirror, sync_word, air);
    for (unsigned i = 0; i < RECORDING; i++) {
        /* The first packet starts 137 us after t=0. Include the gap before the next copy. */
        unsigned index = ((r->start_us + TX_PACKET_US - 137) * 16 + i) % (TX_PACKET_US * 16);
        uint32_t w = index / 4 < LORA_TX_SAMPLES ? air[index / 4] : 0;
        if (!strcmp(scenario, "quiet")) w = 0;
        const double a = field(w, 0), b = field(w, 10);
        const double phase = TWO_PI * (4e6 + carrier) * i / 16e6;
        uint32_t *bank = i < LOWER_END ? lower_bank : upper_bank;
        bank[i % LONG_PAIRS] = sample_word(a * cos(phase) - b * sin(phase), b * cos(phase) + a * sin(phase));
    }
    now_us += RECORD_US + FILTER_US * RECORDING;
    return RECORDING;
}
#define hop_record peer_record
#include "peer_rx.h"

static bool tx_repeat(const uint8_t data[LORA_BYTES], unsigned copies, unsigned channel, bool inv, uint8_t sync) {
    printf("TX %u %u %u %02x ", copies, channel, inv, sync);
    for (unsigned i = 0; i < LORA_BYTES; i++) printf("%02x", data[i]);
    puts("");
    return true;
}

#include "lora_peer.h"

int main(int argc, char **argv) {
    if (argc != 5) return 1;
    scenario = argv[2];
    mirror = atoi(argv[3]);
    carrier = atoi(argv[4]);
    sync_word = !strcmp(scenario, "radio") ? 0x12 :
                !strcmp(scenario, "ping") ? PEER_PING_SYNC :
                !strcmp(scenario, "echo") ? PEER_ECHO_SYNC : LORA_SYNC_PEER;
    lora_modulator_init();
    noise = 3;
    if (!lora_peer_command(argv[1])) return 2;
    if (tuned_channel > 79) return 3;
    return 0;
}
