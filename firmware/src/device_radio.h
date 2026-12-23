/* Included by the ESP32-C3 backend after lora_peer.h. A single task owns
 * the modem. The controller never needs the name or key of an endpoint. */
#pragma once
#include "device_mesh.h"
#include "device_serial.h"
#include "driver/gpio.h"
#include "nvs.h"

#define ND_SETUP_PIN GPIO_NUM_9

static nd_endpoint_t nd_board;
static nd_forwarder_t nd_forward;
static nd_rx_t nd_receiver;
static int64_t nd_last_rx,nd_last_answer;
static bool nd_boot_released,nd_crypto_ready;

static int64_t nd_now(void) { return esp_timer_get_time()/1000; }

static bool nd_load(nd_config_t *cfg, bool allow_fresh) {
    nvs_handle_t handle;
    esp_err_t err=nvs_open("lpdevice",NVS_READONLY,&handle);
    size_t len=sizeof(*cfg);
    if (err==ESP_OK) {
        err=nvs_get_blob(handle,"profile",cfg,&len);
        nvs_close(handle);
    }
    if (allow_fresh && err==ESP_ERR_NVS_NOT_FOUND) {
        *cfg=(nd_config_t){.version=ND_SCHEMA,.board=ND_GATEWAY};
        return true;
    }
    return err==ESP_OK && len==sizeof(*cfg) && nd_valid_config(cfg);
}

static bool nd_save(const nd_config_t *cfg) {
    nvs_handle_t handle;
    if (!nd_valid_config(cfg) || nvs_open("lpdevice",NVS_READWRITE,&handle)!=ESP_OK) return false;
    const bool written=nvs_set_blob(handle,"profile",cfg,sizeof(*cfg))==ESP_OK &&
                       nvs_commit(handle)==ESP_OK;
    nvs_close(handle);
    nd_config_t verify;
    const bool ok=written && nd_load(&verify,false) && !memcmp(cfg,&verify,sizeof(verify));
    nd_zero(&verify,sizeof(verify));
    return ok;
}

/* A commissioned output is already initialized and inactive. Do not release
 * and drive its pin a second time after writing flash. */
static void nd_use(const nd_config_t *cfg, bool initialized) {
    if (!initialized) device_io_stop();
    nd_zero(&nd_board,sizeof(nd_board));
    nd_zero(&nd_forward,sizeof(nd_forward));
    nd_zero(&nd_receiver,sizeof(nd_receiver));
    nd_zero(&peer_inbox,sizeof(peer_inbox));
    nd_last_rx=nd_last_answer=0;
    nd_board.cfg=*cfg;
    if (cfg->board==ND_OUTPUT) nd_board.ready=initialized || device_io_start(cfg->io);
}

static void nd_init(void) {
    const gpio_config_t pin={
        .pin_bit_mask=UINT64_C(1)<<ND_SETUP_PIN,
        .mode=GPIO_MODE_INPUT,
        .pull_up_en=GPIO_PULLUP_ENABLE,
        .pull_down_en=GPIO_PULLDOWN_DISABLE,
        .intr_type=GPIO_INTR_DISABLE
    };
    ESP_ERROR_CHECK(gpio_config(&pin));
    nd_crypto_ready=nd_crypto_init();
    nd_boot_released=gpio_get_level(ND_SETUP_PIN)!=0;
    nd_config_t cfg;
    if (nd_load(&cfg,true) && (nd_crypto_ready || cfg.board==ND_GATEWAY))
        nd_use(&cfg,false);
    nd_zero(&cfg,sizeof(cfg));
}

/* Send a whole datagram, leaving a receive turnaround gap between fragments.
 * A short burst can still work when one repeated copy missed its deadline.
 * The final success indication always comes from the endpoint, not TX alone. */
static bool nd_transmit(const nd_packet_t *packet) {
    for (unsigned i=0; i<ND_SYMBOLS; i++) {
        if (burst_serial_pending()) return false;
        uint8_t frame[8];
        nd_fragment(packet,i,frame);
        (void)tx_repeat(frame,ND_COPIES,PEER_CHANNEL,false,ND_SYNC,true);
        vTaskDelay(pdMS_TO_TICKS(14));
    }
    return true;
}

static bool nd_receive(nd_packet_t *packet) {
    uint8_t frame[8];
    if (!peer_listen(115,false,ND_SYNC,frame,true)) return false;
    nd_last_rx=nd_now();
    return nd_part(&nd_receiver,frame,nd_last_rx,packet);
}

static void nd_idle(void) {
    if (gpio_get_level(ND_SETUP_PIN)) nd_boot_released=true;
    if (nd_board.cfg.board==ND_GATEWAY) { lora_peer_idle(); return; }
    if (!nd_crypto_ready || !nd_board.cfg.board || burst_serial_pending()) return;
    nd_packet_t packet;
    if (nd_board.cfg.board==ND_FORWARDER) {
        if (nd_forward_due(&nd_forward,nd_now(),nd_last_rx,&packet)) {
            nd_transmit(&packet);
        } else if (nd_receive(&packet)) {
            uint32_t jitter;
            if (nd_random((uint8_t *)&jitter,sizeof(jitter)))
                nd_offer(&nd_forward,&packet,nd_now(),jitter);
        }
        return;
    }
    if (!nd_receive(&packet) || packet.type!=ND_ASK) return;
    const int64_t received=nd_now();
    if (nd_last_answer && received-nd_last_answer<1800) return;
    uint8_t answer[ND_BOX];
    if (!nd_answer(&nd_board,packet.box,answer,received,nd_save)) return;
    nd_packet_t response;
    nd_response(&response,&packet,answer);
    /* Don't overlap the last data/parity repeats from the previous node. */
    while (nd_now()-received<345 && !burst_serial_pending()) vTaskDelay(1);
    nd_last_answer=nd_now();
    nd_transmit(&response);
}

static void nd_query(const char *line) {
    uint8_t limit,box[ND_BOX];
    if (nd_board.cfg.board!=ND_GATEWAY || !nd_parse_query(line,&limit,box)) {
        reply("ERR node\n");
        return;
    }
    nd_packet_t packet,answer;
    nd_request(&packet,box,limit);
    memset(&nd_receiver,0,sizeof(nd_receiver));
    if (nd_transmit(&packet)) {
        const int64_t until=nd_now()+(limit ? 19000 : 4700);
        while (nd_now()<until && !burst_serial_pending()) {
            if (!nd_receive(&answer) || !nd_matches(&packet,&answer)) continue;
            char result[96];
            snprintf(result,sizeof(result),"NDR %u ",(unsigned)answer.limit);
            nd_hex_write(answer.box,ND_BOX,result+6);
            strcat(result,"\n");
            /* A reply may complete before the redundant fragment finishes. */
            vTaskDelay(pdMS_TO_TICKS(315));
            reply(result);
            return;
        }
    }
    reply("NDTIMEOUT\n");
}

static bool nd_boot_held(void) {
    if (!nd_boot_released || gpio_get_level(ND_SETUP_PIN)) return false;
    const int64_t start=nd_now();
    while (nd_now()-start<85) {
        if (gpio_get_level(ND_SETUP_PIN)) return false;
        vTaskDelay(1);
    }
    nd_boot_released=false;
    return true;
}

/* A failed setup must never energize an output. Only restore a verified
 * prior profile, and bring its relay back in the inactive state. */
static void nd_restore(void) {
    nd_config_t previous={0};
    if (!nd_load(&previous,true) || memcmp(&previous,&nd_board.cfg,sizeof(previous)))
        nd_zero(&previous,sizeof(previous));
    nd_use(&previous,false);
    nd_zero(&previous,sizeof(previous));
}

static void nd_configure(char *line) {
    nd_config_t cfg;
    const bool valid=nd_parse_setup(line,&cfg);
    nd_zero(line,strlen(line));
    const char *message="ERR node\n";
    uint8_t proof[ND_KEY]={0};
    if (!valid || !nd_crypto_ready || burst_serial_port()!=BURST_SERIAL_USB) goto done;
    if (!nd_boot_held()) { message="ERR boot\n"; goto done; }
    if (cfg.board==ND_OUTPUT) {
        const uint8_t data[]={'L','P','D','1','/','s','e','t','u','p',cfg.io.kind,cfg.io.pin,cfg.io.aux};
        if (!nd_hmac(cfg.access[0].root,data,sizeof(data),proof)) goto done;
    }
    /* Leave outputs inactive before a role change. Refuse to activate a
     * profile unless both hardware initialization and NVS readback pass. */
    device_io_stop();
    nd_board.ready=false;
    if (cfg.board==ND_OUTPUT && !device_io_start(cfg.io)) {
        nd_restore();
        message="ERR pins\n";
        goto done;
    }
    if (!nd_save(&cfg)) {
        nd_restore();
        message="ERR save\n";
        goto done;
    }
    nd_use(&cfg,cfg.board==ND_OUTPUT);
    if (cfg.board==ND_OUTPUT) {
        char result[48]="NDOK output ";
        nd_hex_write(proof,16,result+12);
        strcat(result,"\n");
        reply(result);
        message=NULL;
    } else message=cfg.board==ND_FORWARDER ? "NDOK forwarder\n" : "NDOK gateway\n";
done:
    nd_zero(proof,sizeof(proof));
    nd_zero(&cfg,sizeof(cfg));
    if (message) reply(message);
}

static bool nd_command(char *line) {
    if (!strcmp(line,"ND?")) {
        char result[32];
        snprintf(result,sizeof(result),"ND 1 %s\n",nd_board_label(nd_board.cfg.board));
        reply(result);
        return true;
    }
    if (!strncmp(line,"NDSET",5)) { nd_configure(line); return true; }
    if (!strncmp(line,"NDQ",3)) { nd_query(line); return true; }
    /* Non-gateway boards are dedicated endpoints; only serial identity and
     * local BOOT-gated setup work on them. No generic GPIO/SDR path. */
    if (nd_board.cfg.board!=ND_GATEWAY) {
        if (!strcmp(line,"LORA?")) reply("LORA 1 SF6 812500 2441400 8\n");
        else reply("ERR node\n");
        return true;
    }
    return false;
}
