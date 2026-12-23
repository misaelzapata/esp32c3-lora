/* Volatile log of opaque, eight-byte ping frames. Only the serial task touches
 * it. A read advances the caller's cursor only, never the log itself. */
#pragma once
#include <stdint.h>
#include <stdbool.h>
#include <string.h>

#define INBOX_CAPACITY 512u
#define INBOX_WAIT_MS 400u

typedef struct {
    uint8_t frames[INBOX_CAPACITY][LORA_BYTES];
    uint64_t written;
    bool enabled;
} peer_inbox_t;

static peer_inbox_t peer_inbox;

static void inbox_append(peer_inbox_t *box, const uint8_t data[LORA_BYTES]) {
    memcpy(box->frames[box->written % INBOX_CAPACITY], data, LORA_BYTES);
    box->written++;
}

/* Zero selects the oldest available entry. On rollover skip zero on the
 * wire. Keep the ring index independent of that reserved cursor value. */
static bool inbox_after(const peer_inbox_t *box, uint32_t cursor, uint32_t *sequence, uint8_t data[LORA_BYTES]) {
    const uint64_t last = box->written;
    if (!last) return false;
    uint64_t next = last > INBOX_CAPACITY ? last - INBOX_CAPACITY + 1 : 1;
    if (cursor) {
        const uint64_t epoch = (last - 1) / UINT32_MAX * UINT32_MAX;
        uint64_t read = epoch + cursor;
        if (read > last && epoch) read -= UINT32_MAX;
        if (read >= last) return false;
        if (read >= next) next = read + 1;
    }
    *sequence = (uint32_t)((next - 1) % UINT32_MAX) + 1;
    memcpy(data, box->frames[(next - 1) % INBOX_CAPACITY], LORA_BYTES);
    return true;
}

static bool inbox_cursor(const char *s, uint32_t *cursor) {
    uint32_t value = 0;
    for (unsigned i = 0; i < 8; i++) {
        const char c = s[i];
        if (c >= '0' && c <= '9') value = (value << 4) | (unsigned)(c - '0');
        else if (c >= 'a' && c <= 'f') value = (value << 4) | (unsigned)(c - 'a' + 10);
        else return false;
    }
    if (s[8]) return false;
    *cursor = value;
    return true;
}
