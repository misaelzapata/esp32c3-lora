/* Private endpoints. The NVS record is changed only by a physical setup or
 * an authenticated grant/revocation. No per-reading or per-toggle flash writes. */
#pragma once
#include "device_io.h"
#include "device_crypto.h"

enum { ND_SCHEMA = 1, ND_GATEWAY = 1, ND_FORWARDER = 2, ND_OUTPUT = 3 };
enum { ND_SLOTS = 4, ND_VIEW = 1, ND_CONTROL = 2, ND_OWNER = 3 };
enum { ND_READ = 0, ND_ON = 1, ND_OFF = 2, ND_INVITE_VIEW = 3, ND_INVITE_CONTROL = 4, ND_REVOKE = 5 };
enum { ND_OK, ND_DENIED, ND_STALE, ND_HARDWARE, ND_OCCUPIED, ND_STORE, ND_INVALID };
#define ND_CHALLENGE_MS 90000u
#define ND_RETRY_MS 45000u

typedef struct {
    uint8_t permission;
    uint8_t root[ND_KEY];
} nd_authority_t;

typedef struct {
    uint8_t version,board;
    device_io_config_t io;
    nd_authority_t access[ND_SLOTS+1];
} nd_config_t;
_Static_assert(sizeof(nd_config_t)==170,"unexpected device configuration size");

typedef struct {
    uint8_t last[ND_BOX], answer[ND_BOX];
    int64_t issued_ms;
    bool answered, unused;
} nd_session_t;

typedef struct {
    nd_config_t cfg;
    nd_session_t sessions[ND_SLOTS+1];
    bool ready;
} nd_endpoint_t;

typedef bool (*nd_write_config)(const nd_config_t *cfg);

static inline bool nd_empty(const uint8_t *s, size_t n) {
    uint8_t result = 0;
    for (size_t i=0; i<n; i++) result |= s[i];
    return !result;
}

static inline bool nd_valid_config(const nd_config_t *cfg) {
    if (cfg->version != ND_SCHEMA) return false;
    if (cfg->board == ND_GATEWAY || cfg->board == ND_FORWARDER)
        return nd_empty((const uint8_t *)&cfg->io, sizeof(cfg->io)) &&
               nd_empty((const uint8_t *)cfg->access, sizeof(cfg->access));
    if (cfg->board != ND_OUTPUT || !device_io_valid(cfg->io) ||
        cfg->access[0].permission != ND_OWNER) return false;
    for (unsigned i=0; i<=ND_SLOTS; i++) {
        const nd_authority_t *a = &cfg->access[i];
        if (i && a->permission > ND_CONTROL) return false;
        if (a->permission == ND_CONTROL && cfg->io.kind != DEVICE_RELAY) return false;
        if (!!a->permission == nd_empty(a->root,ND_KEY)) return false;
        if (a->permission) for (unsigned k=0; k<i; k++)
            if (!memcmp(a->root,cfg->access[k].root,ND_KEY)) return false;
    }
    return true;
}

static inline uint8_t nd_permissions(const nd_config_t *cfg) {
    uint8_t bits = 0;
    for (unsigned k=1; k<=ND_SLOTS; k++)
        bits |= (uint8_t)(cfg->access[k].permission << (2*(k-1)));
    return bits;
}

static inline void nd_put32(uint8_t *out, uint32_t x) {
    out[0] = x>>24;
    out[1] = x>>16;
    out[2] = x>>8;
    out[3] = x;
}

static inline uint8_t nd_edit(nd_endpoint_t *d, uint8_t op, uint8_t slot,
                              const uint8_t request[ND_BOX], nd_write_config save) {
    nd_config_t updated = d->cfg;
    nd_authority_t *entry = &updated.access[slot];
    uint8_t status = ND_OK;
    if (op == ND_REVOKE) {
        nd_zero(entry,sizeof(*entry));
    } else if (entry->permission) {
        status = ND_OCCUPIED;
    } else {
        entry->permission = op == ND_INVITE_VIEW ? ND_VIEW : ND_CONTROL;
        if (!nd_grant_key(updated.access[0].root,slot,entry->permission,request,entry->root))
            status = ND_STORE;
    }
    if (status == ND_OK) {
        if (nd_valid_config(&updated) && save(&updated)) {
            d->cfg = updated;
            nd_zero(&d->sessions[slot],sizeof(d->sessions[slot]));
        } else status = ND_STORE;
    }
    nd_zero(&updated,sizeof(updated));
    return status;
}

/* No state changes from unauthenticated data. Mutating requests carry the
 * nonce of a recent authenticated reply for this credential and this boot.
 * Consume it before any side effect, even if producing the reply later fails. */
static inline uint8_t nd_apply(nd_endpoint_t *d, unsigned who, const uint8_t *request,
                               const uint8_t *cmd, int64_t now_ms, int32_t values[3],
                               nd_write_config save) {
    nd_session_t *session = &d->sessions[who];
    const uint8_t op=cmd[0], slot=cmd[1], permission=d->cfg.access[who].permission;
    if (op == ND_READ) {
        if (!nd_empty(cmd+1,ND_PLAIN-1)) return ND_INVALID;
        return d->ready && device_io_read(values) ? ND_OK : ND_HARDWARE;
    }
    if (op > ND_REVOKE) return ND_INVALID;
    if (op == ND_ON || op == ND_OFF) {
        if (slot || d->cfg.io.kind != DEVICE_RELAY) return ND_INVALID;
        if (permission != ND_OWNER && permission != ND_CONTROL) return ND_DENIED;
    } else {
        if (permission != ND_OWNER) return ND_DENIED;
        if (!slot || slot > ND_SLOTS) return ND_INVALID;
        if (op == ND_INVITE_CONTROL && d->cfg.io.kind != DEVICE_RELAY) return ND_INVALID;
    }
    if (!session->unused || now_ms < session->issued_ms ||
        now_ms-session->issued_ms >= ND_CHALLENGE_MS ||
        memcmp(cmd+2,session->answer,ND_IV)) return ND_STALE;
    session->unused = false;
    if (op >= ND_INVITE_VIEW) return nd_edit(d,op,slot,request,save);
    const bool on = op == ND_ON;
    return d->ready && device_io_set(on) && device_io_read(values) && values[0] == (int32_t)on
        ? ND_OK : ND_HARDWARE;
}

/* One recent result per credential. A relayed retry returns the same box.
 * No private identifier, name, permission, pin or sensor value is advertised. */
static inline bool nd_answer(nd_endpoint_t *d, const uint8_t request[ND_BOX],
                              uint8_t out[ND_BOX], int64_t now_ms, nd_write_config save) {
    if (d->cfg.board != ND_OUTPUT) return false;
    uint8_t cmd[ND_PLAIN] = {0};
    for (unsigned who=0; who<=ND_SLOTS; who++) {
        const nd_authority_t *a=&d->cfg.access[who];
        if (!a->permission) continue;
        nd_session_t *s=&d->sessions[who];
        if (s->answered && now_ms >= s->issued_ms && now_ms-s->issued_ms < ND_RETRY_MS &&
            !memcmp(request,s->last,ND_BOX)) {
            memcpy(out,s->answer,ND_BOX);
            return true;
        }
        if (!nd_open_request(a->root,request,cmd)) continue;
        int32_t values[3] = {0};
        const uint8_t status = nd_apply(d,who,request,cmd,now_ms,values,save);
        uint8_t result[ND_PLAIN] = {status,d->cfg.io.kind,who ? 0 : nd_permissions(&d->cfg),
                                    a->permission};
        if (status == ND_OK) {
            nd_put32(result+4,(uint32_t)values[0]);
            nd_put32(result+8,(uint32_t)values[1]);
        }
        result[12] = cmd[0];
        result[13] = cmd[1];
        const bool ok=nd_seal_result(a->root,request,result,out);
        if (ok) {
            memcpy(s->last,request,ND_BOX);
            memcpy(s->answer,out,ND_BOX);
            s->issued_ms=now_ms;
            s->answered=true;
            s->unused=true;
        }
        nd_zero(cmd,sizeof(cmd));
        nd_zero(result,sizeof(result));
        return ok;
    }
    return false;
}
