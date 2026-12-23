/* Boundary tests for the production fragment assembler and relay scheduler. */
#include "device_mesh.h"
#include <assert.h>
#include <stdio.h>

static nd_packet_t request(void) {
    uint8_t box[ND_BOX];
    for (unsigned i = 0; i < ND_BOX; ++i) box[i] = (uint8_t)(i * 11);
    nd_packet_t q;
    nd_request(&q, box, 2);
    assert(nd_packet_valid(&q));
    return q;
}

static void fragments(void) {
    assert(nd_crc((const uint8_t *)"123456789", 9) == 0x29b1);
    nd_packet_t q = request(), out;
    uint8_t frames[ND_SYMBOLS][8];
    for (unsigned i = 0; i < ND_SYMBOLS; ++i) assert(nd_fragment(&q, i, frames[i]));
    assert(!nd_fragment(&q, ND_SYMBOLS, frames[0]));
    /* Every loss mask, in forward and reverse order, with duplicates.
     * Ten distinct symbols suffice, fewer never produce a datagram. */
    for (unsigned mask = 0; mask < (1u << ND_SYMBOLS); ++mask) {
        for (unsigned reverse = 0; reverse <= 1; ++reverse) {
            nd_rx_t r = {0};
            unsigned packets = 0, received = 0;
            for (unsigned j = 0; j < ND_SYMBOLS; ++j) {
                unsigned i = reverse ? ND_SYMBOLS - 1 - j : j;
                if (!(mask & (1u << i))) continue;
                ++received;
                if (nd_part(&r, frames[i], j, &out)) {
                    ++packets;
                    assert(!memcmp(&q, &out, sizeof(q)));
                }
                assert(!nd_part(&r, frames[i], j, &out));
            }
            assert(packets == (received >= ND_PARTS));
        }
    }
    /* Damaged payload, bad fragment headers and expired partial packets. */
    for (unsigned i = 0; i < ND_PARTS; ++i) {
        nd_rx_t r = {0};
        frames[i][7] ^= 1;
        for (unsigned j = 0; j < ND_SYMBOLS; ++j) assert(!nd_part(&r, frames[j], j, &out));
        frames[i][7] ^= 1;
    }
    nd_rx_t r = {0};
    assert(!nd_part(&r, (uint8_t[8]){0xeb}, 1, &out));
    assert(!nd_part(&r, (uint8_t[8]){0x20}, 1, &out));
    assert(!r.mask);
    for (unsigned i = 0; i < ND_PARTS - 1; ++i) assert(!nd_part(&r, frames[i], 0, &out));
    assert(!nd_part(&r, frames[ND_PARTS - 1], ND_WINDOW_MS, &out));
    assert(!nd_part(&r, frames[ND_PARTS], ND_WINDOW_MS + 1, &out));
}

static void invalid(void) {
    const nd_packet_t original = request();
    for (unsigned i = 0; i < 6; ++i) {
        nd_packet_t q = original, out;
        switch (i) {
        case 0: q.type = 0; break;
        case 1: q.hops = 3; break;
        case 2: q.limit = 3; break;
        case 3: q.limit = 1; break;
        case 4: q.route[3] ^= 1; break;
        case 5: q.reserved = 1; break;
        }
        assert(!nd_packet_valid(&q));
        nd_rx_t rx = {0};
        for (unsigned f = 0; f < ND_SYMBOLS; ++f) {
            uint8_t frame[8];
            assert(nd_fragment(&q, f, frame));
            assert(!nd_part(&rx, frame, f, &out));
        }
        nd_forwarder_t relay = {0};
        nd_offer(&relay, &q, 1000, 0);
        assert(!relay.waiting);
    }
    nd_packet_t a;
    nd_response(&a, &original, original.box);
    assert(nd_matches(&original, &a));
    a.route[0] ^= 1;
    assert(!nd_matches(&original, &a));
    assert(!nd_matches(&original, &original));
}

static void routing(void) {
    nd_packet_t q = request(), one, two, a;
    nd_forwarder_t first = {0}, second = {0}, extra = {0};
    q.limit = 0;
    nd_offer(&first, &q, 1000, 0);
    assert(!first.waiting && !nd_path(&first, &q, 1000));
    q.limit = 2;
    nd_offer(&first, &q, 1000, 0);
    assert(first.waiting && !nd_forward_due(&first, first.due - 1, 0, &one));
    assert(!nd_forward_due(&first, first.due, first.due - ND_GUARD_MS + 1, &one));
    assert(nd_forward_due(&first, first.due, first.due - ND_GUARD_MS, &one));
    assert(one.hops == 1 && !memcmp(one.box, q.box, ND_BOX));
    nd_offer(&second, &one, 4000, 7);
    assert(nd_forward_due(&second, second.due, 4000, &two));
    assert(two.hops == 2 && !memcmp(two.box, q.box, ND_BOX));
    nd_offer(&extra, &two, 6000, 0);
    assert(!extra.waiting);
    nd_offer(&first, &q, 6000, 0);
    assert(!first.waiting); /* same route already sent */
    nd_response(&a, &two, q.box);
    nd_offer(&extra, &a, 8000, 0);
    nd_offer(&first, &a, 8000, 0);
    assert(!extra.waiting && !first.waiting); /* no path or wrong reverse depth */
    nd_offer(&second, &a, 8000, 0);
    assert(nd_forward_due(&second, second.due, 8000, &one));
    nd_offer(&first, &one, 10100, 0);
    assert(nd_forward_due(&first, first.due, 10100, &two));
    assert(two.hops == 2 && nd_matches(&q, &two) && !memcmp(two.box, a.box, ND_BOX));
    nd_offer(&first, &one, 14000, 0);
    assert(!first.waiting);
    nd_offer(&second, &a, 14000, 0);
    assert(!second.waiting);
    nd_offer(&first, &q, 1000 + ND_ROUTE_MS, 0);
    assert(first.waiting);
    assert(!nd_forward_due(&first, first.expire, 0, &one) && !first.waiting);
    nd_offer(&extra, &q, 15000, 0);
    assert(extra.waiting);
    nd_offer(&extra, &extra.pending, 15100, 0);
    assert(!extra.waiting); /* another relay already transmitted */
}

int main(int argc, char **argv) {
    assert(argc == 2);
    if (!strcmp(argv[1], "fragments")) fragments();
    else if (!strcmp(argv[1], "invalid")) invalid();
    else if (!strcmp(argv[1], "routing")) routing();
    else return 2;
    puts("OK");
    return 0;
}
