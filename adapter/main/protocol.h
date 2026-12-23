// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define LP_MAX 96u
#define LP_PACKET_BYTES (4u * ((LP_MAX + 5u + 2u) / 3u))
#define LP_GAP_MS 250u

/* NDQ and NDR have six characters of framing followed by 84 hex digits. */
#if LP_MAX < 90
#error "The adapter must carry the complete device envelope"
#endif

/* Zero-initialize both parsers. There is one USB MIDI cable, number 0. */
typedef struct {
    uint32_t last_ms;
    char text[LP_MAX + 1];
    size_t used;
    bool active, have_p;
} lp_midi_t;

typedef struct {
    char text[LP_MAX + 1];
    size_t used;
    bool discard, cr;
} lp_uart_t;

/* Returns the number of bytes ready for UART, including LF, or zero. */
size_t lp_midi_packet(lp_midi_t *state, const uint8_t packet[4], uint32_t now_ms,
                      char line[LP_MAX + 1]);

/* Returns a count of four-byte USB MIDI events, or zero. Only lp_uart_byte
 * accepts input from the modem. lp_pack handles the SysEx envelope alone. */
size_t lp_uart_byte(lp_uart_t *state, uint8_t byte, uint8_t events[LP_PACKET_BYTES]);
size_t lp_pack(const char *text, size_t length, uint8_t events[LP_PACKET_BYTES]);
