/* Only the PSA primitive implementations are replaced for this host build.
 * Wire format, key derivation, authorization and replay state are firmware. */
#include "device_crypto.h"
#include <limits.h>
#include <openssl/evp.h>
#include <openssl/hmac.h>
#include <openssl/rand.h>

bool nd_crypto_init(void) {
    return RAND_status() == 1;
}

bool nd_random(uint8_t *out, size_t len) {
    return len <= INT_MAX && RAND_bytes(out, (int)len) == 1;
}

bool nd_hmac(const uint8_t key[ND_KEY], const uint8_t *in, size_t len, uint8_t out[ND_KEY]) {
    unsigned n = 0;
    return HMAC(EVP_sha256(), key, ND_KEY, in, len, out, &n) != NULL && n == ND_KEY;
}

bool nd_aead(bool seal, const uint8_t key[ND_KEY], const uint8_t nonce[ND_IV],
             const uint8_t *aad, size_t aad_size, const uint8_t *in, uint8_t *out) {
    EVP_CIPHER_CTX *ctx = EVP_CIPHER_CTX_new();
    uint8_t buf[ND_PLAIN + EVP_MAX_BLOCK_LENGTH], tag[ND_TAG];
    int n = 0, tail = 0;
    bool ok = ctx && aad_size <= INT_MAX &&
        EVP_CipherInit_ex(ctx, EVP_aes_256_gcm(), NULL, key, nonce, seal) == 1 &&
        EVP_CipherUpdate(ctx, NULL, &n, aad, (int)aad_size) == 1 &&
        EVP_CipherUpdate(ctx, buf, &n, in, ND_PLAIN) == 1;
    if (ok && !seal) {
        memcpy(tag, in + ND_PLAIN, ND_TAG);
        ok = EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_GCM_SET_TAG, ND_TAG, tag) == 1;
    }
    ok = ok && EVP_CipherFinal_ex(ctx, buf + n, &tail) == 1 && n + tail == ND_PLAIN;
    if (ok && seal) ok = EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_GCM_GET_TAG, ND_TAG, tag) == 1;
    if (ok) {
        memcpy(out, buf, ND_PLAIN);
        if (seal) memcpy(out + ND_PLAIN, tag, ND_TAG);
    } else nd_zero(out, seal ? ND_PLAIN + ND_TAG : ND_PLAIN);
    nd_zero(buf, sizeof(buf));
    nd_zero(tag, sizeof(tag));
    EVP_CIPHER_CTX_free(ctx);
    return ok;
}
