/* Exercise the same bounded RAM ring as the C3, without any modem or serial port. */
#include <assert.h>
#include <stdio.h>
#include "lora_track.h"
#include "peer_inbox.h"

static void append(uint64_t value) {
    uint8_t frame[LORA_BYTES];
    memcpy(frame, &value, sizeof(frame));
    inbox_append(&peer_inbox, frame);
    memset(frame, 0, sizeof(frame));
}

static void expect(uint32_t cursor, uint32_t sequence, uint64_t value) {
    uint8_t frame[LORA_BYTES];
    uint32_t actual;
    assert(inbox_after(&peer_inbox, cursor, &actual, frame));
    assert(actual == sequence && memcmp(frame, &value, sizeof(frame)) == 0);
}

int main(void) {
    _Static_assert(LORA_BYTES == sizeof(uint64_t), "eight-byte frames");
    uint8_t frame[LORA_BYTES];
    uint32_t sequence;
    assert(!peer_inbox.enabled && !inbox_after(&peer_inbox, 0, &sequence, frame));
    assert(inbox_cursor("abcdef09", &sequence) && sequence == 0xabcdef09);
    for (uint32_t i = 1; i <= INBOX_CAPACITY; ++i) append(i);
    expect(0, 1, 1);
    append(513);
    append(514);
    expect(0, 3, 3);
    expect(1, 3, 3);
    for (unsigned i = 3; i <= 514; ++i) expect(i - 1, i, i);
    expect(0, 3, 3);
    assert(!inbox_after(&peer_inbox, 514, &sequence, frame));
    assert(!inbox_after(&peer_inbox, 515, &sequence, frame));
    peer_inbox.written = UINT32_MAX - 1;
    append(111);
    append(222);
    append(333);
    expect(UINT32_MAX - 1, UINT32_MAX, 111);
    expect(UINT32_MAX, 1, 222);
    expect(1, 2, 333);
    assert(!inbox_after(&peer_inbox, 2, &sequence, frame));
    printf("OK %u\n", INBOX_CAPACITY);
    return 0;
}
