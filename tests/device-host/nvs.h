/* One process-local NVS namespace. A failed commit leaves the old blob intact. */
#pragma once
#include "device_endpoint.h"
#include "esp_err.h"
#include <assert.h>

enum { NVS_READONLY, NVS_READWRITE, ESP_ERR_NVS_NOT_FOUND = 2 };
typedef int nvs_handle_t;
static nd_config_t profile, staged;
static bool stored, save_ok = true;

static esp_err_t nvs_open(const char *name, int mode, nvs_handle_t *h) {
    assert(!strcmp(name, "lpdevice"));
    *h = mode;
    return ESP_OK;
}

static esp_err_t nvs_set_blob(nvs_handle_t h, const char *key, const void *src, size_t size) {
    assert(h == NVS_READWRITE && !strcmp(key, "profile") && size == sizeof(staged));
    memcpy(&staged, src, size);
    return ESP_OK;
}

static esp_err_t nvs_commit(nvs_handle_t h) {
    assert(h == NVS_READWRITE);
    if (!save_ok) return ESP_FAIL;
    profile = staged;
    stored = true;
    return ESP_OK;
}

static esp_err_t nvs_get_blob(nvs_handle_t h, const char *key, void *dst, size_t *size) {
    assert(h == NVS_READONLY && !strcmp(key, "profile") && *size >= sizeof(profile));
    if (!stored) return ESP_ERR_NVS_NOT_FOUND;
    memcpy(dst, &profile, sizeof(profile));
    *size = sizeof(profile);
    return ESP_OK;
}

static void nvs_close(nvs_handle_t h) {
    if (h == NVS_READWRITE) nd_zero(&staged, sizeof(staged));
}
