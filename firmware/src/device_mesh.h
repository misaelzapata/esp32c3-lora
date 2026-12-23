/* Short, anonymous store-and-forward path for encrypted device packets.
 * The routing envelope is untrusted. Only a device with the correct credential
 * can authenticate the command; only the original client accepts its reply. */
#pragma once
#include "device_crypto.h"

enum { ND_ASK=0x51, ND_RESULT=0x52, ND_MAX_HOPS=2, ND_PARTS=10, ND_CHUNK=5,
       ND_SYMBOLS=ND_PARTS+1, ND_SEEN=12 };
#define ND_SYNC 0x67
#define ND_COPIES 32
#define ND_WINDOW_MS 4000
#define ND_ROUTE_MS 30000
#define ND_GUARD_MS 290

typedef struct {
    uint8_t type,limit,hops,reserved;
    uint8_t route[4];  /* random prefix of request IV, used for this exchange only */
    uint8_t box[ND_BOX];
} nd_packet_t;
_Static_assert(sizeof(nd_packet_t) == ND_PARTS*ND_CHUNK,"fixed device datagram");

static inline bool nd_packet_valid(const nd_packet_t *p) {
    if (p->reserved || p->limit > ND_MAX_HOPS || p->hops > p->limit) return false;
    if (p->type == ND_ASK)
        return (p->limit == 0 || p->limit == ND_MAX_HOPS) && !memcmp(p->route,p->box,sizeof(p->route));
    return p->type == ND_RESULT;
}

static inline void nd_request(nd_packet_t *p, const uint8_t *box, uint8_t limit) {
    *p = (nd_packet_t){.type=ND_ASK,.limit=limit};
    memcpy(p->box,box,ND_BOX);
    memcpy(p->route,box,sizeof(p->route));
}

static inline void nd_response(nd_packet_t *p, const nd_packet_t *q, const uint8_t *box) {
    *p = (nd_packet_t){.type=ND_RESULT,.limit=q->hops};
    memcpy(p->box,box,ND_BOX);
    memcpy(p->route,q->route,sizeof(p->route));
}

static inline bool nd_matches(const nd_packet_t *q, const nd_packet_t *a) {
    return nd_packet_valid(a) && a->type==ND_RESULT && a->limit<=q->limit &&
           !memcmp(a->route,q->route,sizeof(q->route));
}

/* The CRC is a reassembly check, never an authorization mechanism. */
static inline uint16_t nd_crc(const uint8_t *bytes,size_t n) {
    uint16_t crc=0xffff;
    for (size_t i=0; i<n; i++) {
        crc ^= (uint16_t)bytes[i]<<8;
        for (unsigned bit=0; bit<8; bit++)
            crc=(uint16_t)((crc<<1)^((crc&0x8000) ? 0x1021 : 0));
    }
    return crc;
}

/* Every packet has ten data fragments and a final XOR parity fragment. */
static inline bool nd_fragment(const nd_packet_t *p,unsigned index,uint8_t out[8]) {
    if (index >= ND_SYMBOLS) return false;
    const uint8_t *raw=(const uint8_t *)p;
    const uint16_t tag=nd_crc(raw,sizeof(*p));
    out[0]=0xe0u | index;
    out[1]=tag>>8;
    out[2]=tag;
    if (index<ND_PARTS) memcpy(out+3,raw+index*ND_CHUNK,ND_CHUNK);
    else {
        memset(out+3,0,ND_CHUNK);
        for (unsigned j=0; j<sizeof(*p); j++) out[3+j%ND_CHUNK]^=raw[j];
    }
    return true;
}

typedef struct {
    uint16_t tag,mask;
    int64_t until;
    bool complete;
    uint8_t payload[ND_CHUNK*ND_SYMBOLS];
} nd_rx_t;

static inline bool nd_part(nd_rx_t *r, const uint8_t frame[8], int64_t now, nd_packet_t *out) {
    const unsigned index=frame[0]&15;
    const uint16_t tag=(uint16_t)frame[1]<<8 | frame[2];
    if ((frame[0]&0xf0)!=0xe0 || index>=ND_SYMBOLS) return false;
    if (!r->mask || now>=r->until || tag!=r->tag)
        *r=(nd_rx_t){.tag=tag,.until=now+ND_WINDOW_MS};
    if (r->complete || (r->mask & (1u<<index))) return false;
    memcpy(r->payload+index*ND_CHUNK,frame+3,ND_CHUNK);
    r->mask |= (uint16_t)(1u<<index);
    unsigned missing=0,absent=0;
    for (unsigned i=0; i<ND_PARTS; i++) if (!(r->mask&(1u<<i))) {
        missing++; absent=i;
    }
    if (missing>1 || (missing && !(r->mask&(1u<<ND_PARTS)))) return false;
    nd_packet_t packet;
    memcpy(&packet,r->payload,sizeof(packet));
    uint8_t *raw=(uint8_t *)&packet;
    if (missing) {
        uint8_t *chunk=raw+absent*ND_CHUNK;
        memcpy(chunk,r->payload+sizeof(packet),ND_CHUNK);
        for (unsigned i=0; i<ND_PARTS; i++) if (i!=absent)
            for (unsigned j=0; j<ND_CHUNK; j++) chunk[j]^=raw[i*ND_CHUNK+j];
    }
    if (nd_crc(raw,sizeof(packet))!=tag || !nd_packet_valid(&packet)) return false;
    r->complete=true;
    *out=packet;
    return true;
}

typedef struct {
    uint8_t route[4],depth;
    int64_t until;
    bool returned;
} nd_path_t;

typedef struct {
    nd_path_t recent[ND_SEEN];
    unsigned next;
    nd_packet_t pending;
    bool waiting;
    int64_t due,expire,quiet;
} nd_forwarder_t;

static inline nd_path_t *nd_path(nd_forwarder_t *f,const nd_packet_t *packet,int64_t now) {
    for (unsigned i=0; i<ND_SEEN; i++)
        if (now<f->recent[i].until && !memcmp(f->recent[i].route,packet->route,4))
            return &f->recent[i];
    return NULL;
}

/* Direct requests spend no repeater airtime. Only the fallback carries a
 * hop budget. A result travels back over nodes which forwarded that query.
 * Random backoff and overhearing a competing copy suppress parallel relays. */
static inline void nd_offer(nd_forwarder_t *f,const nd_packet_t *packet,int64_t now,uint32_t jitter) {
    if (!nd_packet_valid(packet)) return;
    if (f->waiting && !memcmp(f->pending.route,packet->route,4) &&
        ((f->pending.type==packet->type && packet->hops>=f->pending.hops) ||
         (f->pending.type==ND_ASK && packet->type==ND_RESULT))) f->waiting=false;
    if (!packet->limit || packet->hops>=packet->limit || f->waiting || now<f->quiet) return;
    nd_path_t *path=nd_path(f,packet,now);
    if (packet->type==ND_ASK) {
        if (path) return;
        path=&f->recent[f->next++%ND_SEEN];
        *path=(nd_path_t){.depth=packet->hops+1,.until=now+ND_ROUTE_MS};
        memcpy(path->route,packet->route,4);
    } else {
        if (!path || path->returned || path->depth!=packet->limit-packet->hops) return;
        path->returned=true;
    }
    f->pending=*packet;
    f->pending.hops++;
    f->waiting=true;
    f->due=now+(packet->type==ND_ASK ? 715 : 355)+jitter%495;
    f->expire=f->due+2400;
}

/* Passing last_rx lets the radio loop defer TX while another packet is
 * being received, including the final parity fragment of the previous one. */
static inline bool nd_forward_due(nd_forwarder_t *f,int64_t now,int64_t last_rx,nd_packet_t *out) {
    if (!f->waiting) return false;
    if (now>=f->expire) { f->waiting=false; return false; }
    if (now<f->due || now-last_rx<ND_GUARD_MS) return false;
    f->waiting=false;
    *out=f->pending;
    f->quiet=now+1750;
    return true;
}
