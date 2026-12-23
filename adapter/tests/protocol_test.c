// SPDX-License-Identifier: GPL-3.0-or-later
#include "protocol.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

#define COUNT(x) (sizeof(x) / sizeof((x)[0]))
#define ENVELOPE "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123"
_Static_assert(sizeof(ENVELOPE) == 85, "expected 42 bytes");

static void decode(const uint8_t *bytes, size_t count, uint32_t start, const char *expected) {
    lp_midi_t decoder = {0};
    char uart[LP_MAX + 1];
    for (size_t i = 0; i < count; ++i) {
        memset(uart, 0x55, sizeof(uart));
        size_t n = lp_midi_packet(&decoder, bytes + 4 * i, start + (uint32_t)i, uart);
        if (i + 1 == count && expected) {
            assert(n == strlen(expected));
            assert(!memcmp(uart, expected, n));
        } else {
            assert(n == 0);
            assert(uart[0] == 0x55);
        }
    }
}

static void commands(void) {
    const uint8_t query[] = {4, 0xf0, 0x7d, 0x4c, 4, 0x50, 'L', 'O', 4, 'R', 'A', '?', 5, 0xf7, 0, 0};
    const uint8_t stop[] = {4, 0xf0, 0x7d, 0x4c, 6, 0x50, 0xf7, 0};
    uint8_t events[LP_PACKET_BYTES];
    assert(lp_pack("LORA?", 5, events) == 4 && !memcmp(query, events, sizeof(query)));
    assert(lp_pack("", 0, events) == 2 && !memcmp(stop, events, sizeof(stop)));
    decode(query, 4, UINT32_MAX - 1, "LORA?\n");
    decode(stop, 2, 0, "\n");
    for (size_t i = 0; i < sizeof(query); ++i) {
        for (unsigned ch = 0; ch < 256; ++ch) {
            if (query[i] == ch) continue;
            memcpy(events, query, sizeof(query));
            events[i] = (uint8_t)ch;
            decode(events, 4, 0, NULL);
        }
    }
    const char *valid[] = {"ND?", "NDQ 0 " ENVELOPE, "NDQ 2 " ENVELOPE,
                           "LORAINBOX?", "LORAPULL 00000000", "LORAPULL 1234abcd", "LORAPULL ffffffff",
                           "LORAECHO 1 0", "LORAECHO 1000 0", "LORAECHO 1200 0",
                           "LORAPING 0123456789aBcDeF 0", "LORAPING 0000000000000000 0"};
    for (size_t i = 0; i < COUNT(valid); ++i) {
        char expected[LP_MAX + 2];
        snprintf(expected, sizeof(expected), "%s\n", valid[i]);
        size_t packets = lp_pack(valid[i], strlen(valid[i]), events);
        assert(packets);
        decode(events, packets, 1, expected);
    }
    const char *bad[] = {"NDSET G", "NDSET F",
                         "NDSET O 010401 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
                         "ND", "ND? ", "NDQ", "NDCFG", "NDQ 1 " ENVELOPE, "NDQ 3 " ENVELOPE,
                         "NDQ 00 " ENVELOPE, "NDQ  2 " ENVELOPE, "NDQ 0  " ENVELOPE,
                         "NDQ 2 " ENVELOPE "0", "NDQ 2 " ENVELOPE " ", "NDR 2 " ENVELOPE,
                         "LORAINBOX", "LORAINBOX? ", "LORAPULL 1234567", "LORAPULL 000000001",
                         "LORAPULL 1234567F", "LORAPULL 1234567g", "LORAPULL 00000000 0", "LORA? ", " LORA?", "LORAECHO 0 0", "LORAECHO 001 0", "LORAECHO 1201 0",
                         "LORAECHO +1 0", "LORAECHO 1 1", "LORAECHO 1  0", "LORAECHO 1000",
                         "LORAECHO 4294967297 0", "LORAPING 0123456789abcdef 1", "LORAPING 0123456789abcdef",
                         "LORAPING 0123456789abcde 0", "LORAPING 0123456789abcdef0 0",
                         "LORAPING 0123456789abcdeg 0", "LORAPING 0123456789abcdef 0 ",
                         "LORATX 32 0123456789abcdef 0", "LORARX 100 0", "BAUD?", "RELEASE", "LORAREADY"};
    for (size_t i = 0; i < COUNT(bad); ++i) {
        size_t packets = lp_pack(bad[i], strlen(bad[i]), events);
        assert(packets);
        decode(events, packets, 1, NULL);
    }
    char query_line[] = "NDQ 2 " ENVELOPE;
    for (size_t len = 1; len < strlen(query_line); ++len)
        decode(events, lp_pack(query_line, len, events), 1, NULL);
    for (size_t i = 6; i < strlen(query_line); ++i) {
        char saved = query_line[i];
        query_line[i] = 'F';
        decode(events, lp_pack(query_line, strlen(query_line), events), 1, NULL);
        query_line[i] = saved;
    }
    lp_midi_t decoder = {0};
    char uart[LP_MAX + 1];
    assert(!lp_midi_packet(&decoder, stop, 1, uart));
    assert(!lp_midi_packet(&decoder, stop + 4, 1 + LP_GAP_MS, uart));
    assert(!lp_midi_packet(&decoder, query, 254, uart));
    assert(!lp_midi_packet(&decoder, stop, 255, uart));
    assert(lp_midi_packet(&decoder, stop + 4, 256, uart) == 1 && uart[0] == '\n');
    assert(!lp_midi_packet(&decoder, stop + 4, 257, uart));
    assert(!lp_midi_packet(&decoder, query, 258, uart));
    assert(!lp_midi_packet(&decoder, query + 4, 259, uart));
    for (unsigned i = 0; i < 1000; ++i)
        assert(!lp_midi_packet(&decoder, query + 8, 260 + i, uart));
    assert(!lp_midi_packet(&decoder, query + 12, 1260, uart));
}

static void envelope(void) {
    char text[LP_MAX + 1];
    memset(text, 'a', sizeof(text));
    uint8_t events[LP_PACKET_BYTES];
    for (size_t n = 0; n <= LP_MAX; ++n) {
        size_t count = lp_pack(text, n, events);
        assert(count == (n + 7) / 3 && count * 4 <= sizeof(events));
        size_t pos = 0;
        const uint8_t prefix[] = {0xf0, 0x7d, 0x4c, 0x50};
        for (size_t i = 0; i < count; ++i) {
            const uint8_t *p = events + 4 * i;
            assert(i + 1 == count ? (p[0] >= 5 && p[0] <= 7) : p[0] == 4);
            for (size_t j = 1; j < 4; ++j, ++pos) {
                if (pos < 4) assert(p[j] == prefix[pos]);
                else if (pos < 4 + n) assert(p[j] == 'a');
                else if (pos == 4 + n) assert(p[j] == 0xf7 && p[0] == 4 + j);
                else assert(p[j] == 0);
            }
        }
    }
    assert(!lp_pack(text, sizeof(text), events));
    assert(!lp_pack("LORA?\n", 6, events));
    assert(!lp_pack("LORA?\0", 6, events));
    assert(!lp_pack("\x80", 1, events));
}

static void reports(void) {
    const char *good[] = {"ND 1 gateway", "ND 1 output", "ND 1 forwarder", "ND 1 unconfigured",
                          "NDR 0 " ENVELOPE, "NDR 1 " ENVELOPE, "NDR 2 " ENVELOPE, "NDTIMEOUT", "ERR node",
                          "LORAINBOX 1", "LORANONE", "LORABUF 00000001 00ff88990a0d3412",
                          "LORABUF ffffffff ffffffffffffffff", "LORA 1 SF6 812500 2441400 8", "LORAREADY", "LORADATA 0000000000000000",
                          "LORADATA deadBEEF12345678", "LORAEND 0 123 2 4294967295",
                          "TXFIXEND 32 cycles 532480 for 13312", "TXFIXEND 0 cycles 0 for 13312",
                          "ERR stopped", "ERR busy", "ERR args", "ERR memory", "ERR command", "ERR command_length"};
    const char *bad[] = {"ND 2 gateway", "ND 1 gateway 0", "ND 1 unknown", "NDTIMEOUT 2", "ERR node extra",
                         "ND?", "NDQ 0 " ENVELOPE, "NDR 3 " ENVELOPE, "NDR 01 " ENVELOPE,
                         "NDR 0 " ENVELOPE "0", "NDR 0 abc", "NDR 0  " ENVELOPE,
                         "LORAINBOX 2", "LORANONE 1", "LORABUF 00000000 0123456789abcdef",
                         "LORABUF 000001 0123456789abcdef", "LORABUF 00000001 0123456789abcdeg",
                         "LORABUF ABCDEFFF 0000000000000000", "LORABUF 00000001 0123456789abcdef ",
                         "boot", "LORAREADY!", "LORA 1 SF5 812500 2441400 8", "LORADATA 00001234",
                         "LORADATA badbadbadbadbadZ", "LORAEND 1 2 3", "LORAEND 1 2 3 4 5", "LORAEND 1 2 3 4294967296",
                         "TXFIXEND 33 cycles 1 for 13312", "TXFIXEND 32 cycles 1 for 123",
                         "LORAREADY\rgarbage", "ERR boot secret", "LORA?", "LORAECHO 1000 0"};
    lp_uart_t modem = {0};
    uint8_t events[LP_PACKET_BYTES], expected[LP_PACKET_BYTES];
    for (size_t i = 0; i < COUNT(bad); ++i) {
        for (size_t j = 0; bad[i][j]; ++j) assert(!lp_uart_byte(&modem, (uint8_t)bad[i][j], events));
        assert(!lp_uart_byte(&modem, '\n', events));
    }
    for (size_t i = 0; i < 120; ++i) assert(!lp_uart_byte(&modem, 'A', events));
    assert(!lp_uart_byte(&modem, '\n', events));
    const uint8_t invalid[] = {0, 0x1b, 0x7f, 0xff};
    for (size_t i = 0; i < COUNT(invalid); ++i) {
        assert(!lp_uart_byte(&modem, invalid[i], events));
        for (const char *p = "LORAREADY\n"; *p; ++p) assert(!lp_uart_byte(&modem, (uint8_t)*p, events));
    }
    for (size_t i = 0; i < COUNT(good); ++i) {
        for (size_t j = 0; good[i][j]; ++j) assert(!lp_uart_byte(&modem, (uint8_t)good[i][j], events));
        if (i & 1) assert(!lp_uart_byte(&modem, '\r', events));
        size_t count = lp_uart_byte(&modem, '\n', events);
        assert(count && count == lp_pack(good[i], strlen(good[i]), expected));
        assert(!memcmp(events, expected, 4 * count));
        decode(events, count, 0, NULL);  // A reflected reply cannot trigger a command.
    }
}

int main(void) {
    commands();
    envelope();
    reports();
    puts("OK: USB MIDI framing, 4080 single-byte query mutations, chat and device command limits, C3 report filtering");
    return 0;
}
