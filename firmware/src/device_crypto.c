#include "device_crypto.h"
#include "psa/crypto.h"

bool nd_crypto_init(void) {
    return psa_crypto_init() == PSA_SUCCESS;
}

bool nd_random(uint8_t *out, size_t len) {
    return psa_generate_random(out,len) == PSA_SUCCESS;
}

static bool import_key(const uint8_t *key, psa_key_type_t type, psa_algorithm_t alg,
                       psa_key_usage_t usage, psa_key_id_t *id) {
    psa_key_attributes_t attributes = PSA_KEY_ATTRIBUTES_INIT;
    psa_set_key_usage_flags(&attributes,usage);
    psa_set_key_algorithm(&attributes,alg);
    psa_set_key_type(&attributes,type);
    psa_set_key_bits(&attributes,ND_KEY*8);
    const psa_status_t status = psa_import_key(&attributes,key,ND_KEY,id);
    psa_reset_key_attributes(&attributes);
    return status == PSA_SUCCESS;
}

bool nd_hmac(const uint8_t key[ND_KEY], const uint8_t *in, size_t len, uint8_t out[ND_KEY]) {
    const psa_algorithm_t alg = PSA_ALG_HMAC(PSA_ALG_SHA_256);
    psa_key_id_t id = 0;
    if (!import_key(key,PSA_KEY_TYPE_HMAC,alg,PSA_KEY_USAGE_SIGN_MESSAGE,&id)) return false;
    size_t bytes = 0;
    const psa_status_t status = psa_mac_compute(id,alg,in,len,out,ND_KEY,&bytes);
    return psa_destroy_key(id) == PSA_SUCCESS && status == PSA_SUCCESS && bytes == ND_KEY;
}

bool nd_aead(bool seal, const uint8_t key[ND_KEY], const uint8_t nonce[ND_IV],
             const uint8_t *aad, size_t aad_size, const uint8_t *in, uint8_t *out) {
    psa_key_id_t id = 0;
    const psa_key_usage_t usage = seal ? PSA_KEY_USAGE_ENCRYPT : PSA_KEY_USAGE_DECRYPT;
    if (!import_key(key,PSA_KEY_TYPE_AES,PSA_ALG_GCM,usage,&id)) return false;
    size_t bytes = 0;
    const size_t expected = seal ? ND_PLAIN+ND_TAG : ND_PLAIN;
    const psa_status_t status = seal ?
        psa_aead_encrypt(id,PSA_ALG_GCM,nonce,ND_IV,aad,aad_size,in,ND_PLAIN,out,expected,&bytes) :
        psa_aead_decrypt(id,PSA_ALG_GCM,nonce,ND_IV,aad,aad_size,in,ND_PLAIN+ND_TAG,out,expected,&bytes);
    return psa_destroy_key(id) == PSA_SUCCESS && status == PSA_SUCCESS && bytes == expected;
}
