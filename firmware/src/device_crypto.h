/* LoRaPhone device protocol v1. All AEAD and MAC operations use PSA Crypto
 * on the ESP32-C3. Host fixtures supply OpenSSL for interoperability checks. */
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

enum { ND_KEY = 32, ND_IV = 12, ND_PLAIN = 14, ND_TAG = 16, ND_BOX = ND_IV + ND_PLAIN + ND_TAG };

bool nd_crypto_init(void);
bool nd_random(uint8_t *out, size_t len);
bool nd_hmac(const uint8_t key[ND_KEY], const uint8_t *in, size_t len, uint8_t out[ND_KEY]);
bool nd_aead(bool seal, const uint8_t key[ND_KEY], const uint8_t nonce[ND_IV],
             const uint8_t *aad, size_t aad_size, const uint8_t *in, uint8_t *out);

static inline void nd_zero(void *p, size_t size) {
    volatile uint8_t *bytes = p;
    while (size--) *bytes++ = 0;
}

static inline bool nd_grant_key(const uint8_t owner[ND_KEY], uint8_t slot, uint8_t role,
                                const uint8_t nonce[ND_IV], uint8_t key[ND_KEY]) {
    uint8_t input[12 + ND_IV] = {'L','P','D','1','/','g','r','a','n','t',slot,role};
    memcpy(input+12, nonce, ND_IV);
    return nd_hmac(owner, input, sizeof(input), key);
}

/* Separate direction keys. A reply authenticates the entire request nonce.
 * An opaque relay can forward a box unchanged without knowing that key. */
static inline bool nd_open_request(const uint8_t root[ND_KEY], const uint8_t box[ND_BOX],
                                   uint8_t plain[ND_PLAIN]) {
    const uint8_t aad[] = {'N','D',1,0};
    static const uint8_t label[] = "LPD1/command";
    uint8_t key[ND_KEY];
    bool ok = nd_hmac(root,label,sizeof(label)-1,key) &&
              nd_aead(false,key,box,aad,sizeof(aad),box+ND_IV,plain);
    if (!ok) nd_zero(plain,ND_PLAIN);
    nd_zero(key,sizeof(key));
    return ok;
}

static inline bool nd_seal_result(const uint8_t root[ND_KEY], const uint8_t request[ND_BOX],
                                  const uint8_t result[ND_PLAIN], uint8_t box[ND_BOX]) {
    uint8_t aad[4 + ND_IV] = {'N','D',1,1};
    memcpy(aad+4,request,ND_IV);
    static const uint8_t label[] = "LPD1/reply";
    uint8_t key[ND_KEY];
    bool ok = nd_hmac(root,label,sizeof(label)-1,key) && nd_random(box,ND_IV) &&
              nd_aead(true,key,box,aad,sizeof(aad),result,box+ND_IV);
    if (!ok) nd_zero(box,ND_BOX);
    nd_zero(key,sizeof(key));
    return ok;
}
