/* Strict native USB setup grammar. No serial command reads a key back. */
#pragma once
#include "device_endpoint.h"

static inline bool nd_hex_read(const char *s, uint8_t *dst, unsigned n) {
    if (strlen(s)!=2u*n) return false;
    for (unsigned i=0;i<2u*n;i++) {
        const unsigned c=(unsigned char)s[i];
        const unsigned v=(c>='0' && c<='9') ? c-'0' : (c>='a' && c<='f') ? c-'a'+10 : 16;
        if (v>15) return false;
        if (!(i&1)) dst[i/2]=(uint8_t)(v<<4);
        else dst[i/2]|=(uint8_t)v;
    }
    return true;
}

static inline void nd_hex_write(const uint8_t *src, unsigned n, char *s) {
    const char digits[]="0123456789abcdef";
    for (unsigned i=0; i<n; i++) {
        *s++=digits[src[i]>>4];
        *s++=digits[src[i]&15];
    }
    *s=0;
}

static inline const char *nd_board_label(unsigned board) {
    if (board==ND_GATEWAY) return "gateway";
    if (board==ND_FORWARDER) return "forwarder";
    if (board==ND_OUTPUT) return "output";
    return "unconfigured";
}

/* NDSET O kkppaa <64 hex>, kk=kind, pp=pin, aa=argument. */
static inline bool nd_parse_setup(const char *line,nd_config_t *cfg) {
    *cfg=(nd_config_t){.version=ND_SCHEMA};
    if (!strcmp(line,"NDSET G")) cfg->board=ND_GATEWAY;
    else if (!strcmp(line,"NDSET F")) cfg->board=ND_FORWARDER;
    else if (!strncmp(line,"NDSET O ",8) && strlen(line)==79 && line[14]==' ') {
        char hex[7]={0};
        memcpy(hex,line+8,6);
        cfg->board=ND_OUTPUT;
        cfg->access[0].permission=ND_OWNER;
        if (!nd_hex_read(hex,(uint8_t *)&cfg->io,3) ||
            !nd_hex_read(line+15,cfg->access[0].root,ND_KEY)) return false;
    } else return false;
    return nd_valid_config(cfg);
}

static inline bool nd_parse_query(const char *s,uint8_t *limit,uint8_t *box) {
    if (strncmp(s,"NDQ ",4) || (s[4]!='0' && s[4]!='2') || s[5]!=' ') return false;
    *limit=(uint8_t)(s[4]-'0');
    return nd_hex_read(s+6,box,ND_BOX);
}
