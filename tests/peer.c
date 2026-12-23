/* Run the actual C3 peer commands, filter and decoder on a simulated board.
 * Arguments are a serial command, receive scenario, IQ polarity and carrier offset in Hz. */
#include <assert.h>
#include "board.h"
#include "lora_modulator.h"
#include "device_mesh.h"

#define TX_PACKET_US 4000
static uint32_t air[LORA_TX_SAMPLES];
static uint32_t datagram[ND_SYMBOLS][LORA_TX_SAMPLES];
static bool stream;
static unsigned erased, start_us;
#define BURST_US (TX_PACKET_US * ND_COPIES)
#define SPACING_US (BURST_US + 14000u)

/* The ND stream has 11 different bursts. Gaps, repeated copies and the
 * 23 ms receiver preparation in board.h all advance on a single clock. */
static uint32_t stream_sample(int64_t ticks) {
    if (ticks < 0) return 0;
    unsigned k = (unsigned)(ticks / (SPACING_US * 16));
    unsigned part = (unsigned)(ticks % (SPACING_US * 16));
    if (k >= ND_SYMBOLS || k == erased || part >= BURST_US * 16) return 0;
    unsigned sample = part % (TX_PACKET_US * 16) / 4;
    return sample < LORA_TX_SAMPLES ? datagram[k][sample] : 0;
}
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
    if (!stream) lora_modulate_sync(bytes, mirror, sync_word, air);
    for (unsigned i = 0; i < RECORDING; i++) {
        /* The first packet starts 137 us after t=0. Include the gap before the next copy. */
        unsigned index = ((r->start_us + TX_PACKET_US - 137) * 16 + i) % (TX_PACKET_US * 16);
        uint32_t w = index / 4 < LORA_TX_SAMPLES ? air[index / 4] : 0;
        if (stream) w = stream_sample((r->start_us - start_us) * 16 + i);
        else if (!strcmp(scenario, "quiet")) w = 0;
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

static unsigned quiet_echoes;
static double input_at;
static bool burst_serial_pending(void) { return input_at > 0 && now_us >= input_at; }

static bool tx_repeat(const uint8_t data[LORA_BYTES], unsigned copies, unsigned channel, bool inv,
                      uint8_t sync, bool silent) {
    if (silent) {
        assert(copies == 32 && channel == 41 && !inv && sync == 0x56);
        assert(!memcmp(message, data, LORA_BYTES));
        quiet_echoes++;
        return true;
    }
    printf("TX %u %u %u %02x ", copies, channel, inv, sync);
    for (unsigned i = 0; i < LORA_BYTES; i++) printf("%02x", data[i]);
    puts("");
    return true;
}

#include "lora_peer.h"

static void device_stream(unsigned missing, unsigned lead_us) {
    nd_packet_t sent, decoded;
    nd_rx_t receiver = {0};
    uint8_t data[LORA_BYTES],box[ND_BOX];
    for (unsigned i = 0; i < ND_BOX; i++) box[i] = (uint8_t)(i*37 + missing);
    nd_request(&sent,box,2);
    for (unsigned i = 0; i < ND_SYMBOLS; i++) {
        assert(nd_fragment(&sent,i,data));
        lora_modulate_sync(data,false,ND_SYNC,datagram[i]);
    }
    stream = true;
    erased = missing;
    start_us = lead_us;
    while (now_us < start_us + ND_SYMBOLS * SPACING_US + 200000) {
        if (peer_listen(115,false,ND_SYNC,data,true) &&
            nd_part(&receiver,data,esp_timer_get_time()/1000,&decoded)) {
            assert(!memcmp(&decoded,&sent,sizeof(sent)));
            printf("ND matched %u\n",erased);
            return;
        }
        vTaskDelay(1);
    }
    printf("ND incomplete %x\n",receiver.mask);
}

int main(int argc, char **argv) {
    if (argc < 5) return 1;
    scenario = argv[2];
    mirror = atoi(argv[3]);
    carrier = atoi(argv[4]);
    sync_word = !strcmp(scenario, "device") ? ND_SYNC :
                !strcmp(scenario, "radio") ? 0x12 :
                !strcmp(scenario, "ping") ? PEER_PING_SYNC :
                !strcmp(scenario, "echo") ? PEER_ECHO_SYNC : LORA_SYNC_PEER;
    lora_modulator_init();
    noise = 3;
    if (!strcmp(argv[1],"@stream") && argc == 7) {
        device_stream(atoi(argv[5]),atoi(argv[6]));
        return 0;
    }
    // Optional extra commands exercise one uninterrupted simulated power cycle.
    for (int i = 1; i < argc; i = i == 1 ? 5 : i + 1) {
        if (!strcmp(argv[i], "@device")) {
            uint8_t out[LORA_BYTES];
            if (peer_listen(115,false,ND_SYNC,out,true)) {
                assert(!memcmp(out,message,sizeof(out)));
                puts("ND match");
            }
        } else if (!strcmp(argv[i], "@idle")) {
            lora_peer_idle();
        } else if (!strcmp(argv[i], "@pending")) {
            input_at = now_us + 15000;
            lora_peer_idle();
            assert(burst_serial_pending() && now_us - input_at < 50000);
            input_at = 0;
        } else if (!strcmp(argv[i], "@stats")) {
            printf("SIM %u %u %u %u\n", (unsigned)peer_inbox.written, quiet_echoes, stop_checks, (unsigned)now_us);
        } else if (!lora_peer_command(argv[i])) return 2;
    }
    if (tuned_channel > 79) return 3;
    return 0;
}
