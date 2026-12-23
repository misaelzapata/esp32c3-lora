// SPDX-License-Identifier: GPL-3.0-or-later
#include "protocol.h"
#include <string.h>

static bool printable(unsigned char ch) {
    return ch >= 0x20 && ch <= 0x7e;
}

static bool hexadecimal(const char *s, unsigned length, bool lower) {
    for (unsigned i = 0; i < length; ++i) {
        char c = s[i];
        if (!(('0' <= c && c <= '9') || ('a' <= c && c <= 'f') || (!lower && 'A' <= c && c <= 'F')))
            return false;
    }
    return true;
}

/* Require a canonical unsigned decimal token and reject overflow before multiplying. */
static bool number(const char **cursor, uint32_t max) {
    const char *s = *cursor;
    if (*s < '0' || *s > '9' || (*s == '0' && s[1] >= '0' && s[1] <= '9')) return false;
    uint32_t value = 0;
    do {
        uint32_t digit = (unsigned)(*s++ - '0');
        if (value > max / 10 || (value == max / 10 && digit > max % 10)) return false;
        value = value * 10 + digit;
    } while (*s >= '0' && *s <= '9');
    *cursor = s;
    return true;
}

static bool command(const char *line) {
    if (!*line || !strcmp(line, "LORA?") || !strcmp(line, "LORAINBOX?")) return true;
    /* No device configuration crosses the phone bridge. The only payload
     * here is the gateway's fixed-size, opaque 42-byte envelope. */
    if (!strcmp(line, "ND?")) return true;
    if (!strncmp(line, "NDQ ", 4))
        return (line[4] == '0' || line[4] == '2') && line[5] == ' ' &&
               hexadecimal(line + 6, 84, true) && !line[90];
    if (!strncmp(line, "LORAPULL ", 9))
        return hexadecimal(line + 9, 8, true) && !line[17];
    if (!strncmp(line, "LORAPING ", 9))
        return hexadecimal(line + 9, 16, false) && !strcmp(line + 25, " 0");
    if (strncmp(line, "LORAECHO ", 9)) return false;
    const char *ms = line + 9;
    return *ms != '0' && number(&ms, 1200) && !strcmp(ms, " 0");
}

static bool response(const char *line) {
    if (!strcmp(line, "ND 1 gateway") || !strcmp(line, "ND 1 output") ||
        !strcmp(line, "ND 1 forwarder") || !strcmp(line, "ND 1 unconfigured") ||
        !strcmp(line, "NDTIMEOUT") || !strcmp(line, "ERR node")) return true;
    if (!strncmp(line, "NDR ", 4))
        return line[4] >= '0' && line[4] <= '2' && line[5] == ' ' &&
               hexadecimal(line + 6, 84, true) && !line[90];
    if (!strcmp(line, "LORA 1 SF6 812500 2441400 8") || !strcmp(line, "LORAREADY")) return true;
    if (!strcmp(line, "LORAINBOX 1") || !strcmp(line, "LORANONE")) return true;
    if (!strncmp(line, "LORABUF ", 8))
        return hexadecimal(line + 8, 8, true) && strncmp(line + 8, "00000000", 8) &&
               line[16] == ' ' && hexadecimal(line + 17, 16, true) && !line[33];
    if (!strncmp(line, "LORADATA ", 9)) return hexadecimal(line + 9, 16, false) && !line[25];
    if (!strncmp(line, "LORAEND ", 8)) {
        const char *s = line + 8;
        for (unsigned i = 0; i < 4; ++i) {
            if (!number(&s, UINT32_MAX) || (i < 3 && *s++ != ' ')) return false;
        }
        return !*s;
    }
    if (!strncmp(line, "TXFIXEND ", 9)) {
        const char *s = line + 9;
        if (!number(&s, 32) || strncmp(s, " cycles ", 8)) return false;
        s += 8;
        return number(&s, UINT32_MAX) && !strcmp(s, " for 13312");
    }
    return !strcmp(line, "ERR busy") || !strcmp(line, "ERR stopped") ||
           !strcmp(line, "ERR args") || !strcmp(line, "ERR memory") ||
           !strcmp(line, "ERR command") || !strcmp(line, "ERR command_length");
}

size_t lp_midi_packet(lp_midi_t *s, const uint8_t p[4], uint32_t now_ms, char line[LP_MAX + 1]) {
    /* The envelope is F0 7D 4C 50 ... F7. CIN 4 begins or continues SysEx.
     * CIN 5/6/7 ends it with one, two or three bytes including F7. */
    if (p[0] == 4 && p[1] == 0xf0 && p[2] == 0x7d && p[3] == 0x4c) {
        *s = (lp_midi_t){.last_ms = now_ms, .active = true};
        return 0;
    }
    if (!s->active) return 0;
    s->active = false;  /* Any malformed packet abandons this frame. */
    if (now_ms - s->last_ms >= LP_GAP_MS || p[0] < 4 || p[0] > 7) return 0;
    const bool last = p[0] != 4;
    const unsigned count = last ? p[0] - 4u : 3u;
    if (last && p[count] != 0xf7) return 0;
    for (unsigned i = count + 1; i < 4; ++i)
        if (p[i] != 0) return 0;
    for (unsigned i = 1; i <= count - (unsigned)last; ++i) {
        if (!s->have_p) {
            if (p[i] != 0x50) return 0;
            s->have_p = true;
        } else {
            if (!printable(p[i]) || s->used == LP_MAX) return 0;
            s->text[s->used++] = (char)p[i];
        }
    }
    if (!last) {
        s->last_ms = now_ms;
        s->active = true;
        return 0;
    }
    s->text[s->used] = 0;
    if (!s->have_p || !command(s->text)) return 0;
    memcpy(line, s->text, s->used);
    line[s->used] = '\n';
    return s->used + 1;
}

size_t lp_pack(const char *text, size_t length, uint8_t events[LP_PACKET_BYTES]) {
    if (length > LP_MAX) return 0;
    uint8_t frame[LP_MAX + 5] = {0xf0, 0x7d, 0x4c, 0x50};
    for (size_t i = 0; i < length; ++i) {
        if (!printable(text[i])) return 0;
        frame[i + 4] = (uint8_t)text[i];
    }
    frame[4 + length] = 0xf7;
    size_t packets = 0;
    for (size_t offset = 0; offset < length + 5; offset += 3) {
        size_t left = length + 5 - offset;
        uint8_t *p = &events[4 * packets++];
        p[0] = left > 3 ? 4 : (uint8_t)(4 + left);
        p[1] = frame[offset];
        p[2] = left > 1 ? frame[offset + 1] : 0;
        p[3] = left > 2 ? frame[offset + 2] : 0;
    }
    return packets;
}

size_t lp_uart_byte(lp_uart_t *s, uint8_t byte, uint8_t events[LP_PACKET_BYTES]) {
    if (byte == '\n') {
        s->text[s->used] = 0;
        size_t count = 0;
        if (!s->discard && response(s->text)) count = lp_pack(s->text, s->used, events);
        *s = (lp_uart_t){0};
        return count;
    }
    if (s->discard) return 0;
    if (s->cr) s->discard = true;
    else if (byte == '\r') s->cr = true;
    else if (!printable(byte) || s->used == LP_MAX) s->discard = true;
    else s->text[s->used++] = (char)byte;
    return 0;
}
