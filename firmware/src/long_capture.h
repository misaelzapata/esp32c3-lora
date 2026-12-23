/* Two-bank capture. The dump engine runs as a 16384-pair ring in the lower half of the reserved
 * block and is moved to the upper half before the ring wraps, then stopped before it reaches
 * the place where it entered that half.
 *
 * The CPU cannot read the block while the engine owns it, so both halves are marked first. The
 * lower half must end exactly where the upper half begins, otherwise samples were lost.
 */
#include "esp_attr.h"
#include "esp_cpu.h"

#define LONG_LOWER   ((uint32_t *)0x3fca0000)
#define LONG_UPPER   ((uint32_t *)0x3fcb0000)
#define LONG_PAIRS   16384u
#define LONG_SWITCH  15800u /* leaves 36 us at 16 MS/s before the ring wraps */
#define LONG_STOP    15600u
#define LONG_MARK    0xa5c33c5au
#define LONG_CTRL    0x60033d5cu
#define LONG_INDEX   0x60033d60u
#define LONG_TIMEOUT (4000u * CONFIG_ESP_DEFAULT_CPU_FREQ_MHZ)

typedef struct {
    unsigned lower_end, upper_start, upper_end, switch_index, cycles;
    bool timeout;
    int64_t start_us;
} long_result_t;

static void IRAM_ATTR long_run(unsigned rate, long_result_t *r) {
    const uint32_t rate_bits = rate == 1 ? 1u << 15 : rate == 6 ? 1u << 16 : 0;
    const uint32_t ctrl = rate_bits | LONG_PAIRS | 1u << 17;
    unsigned irq = portSET_INTERRUPT_MASK_FROM_ISR();
    const uint32_t owner = REG_READ(SRAM_OWNER_REG), lower = (owner & ~15u) | 2u, upper = lower | 8u;
    REG_WRITE(LONG_CTRL, 0);
    REG_WRITE(0x60033d90, (1u << 6) | (2u << 12) | (3u << 18));
    REG_WRITE(SRAM_OWNER_REG, lower);
    (void)REG_READ(SRAM_OWNER_REG);
    REG_WRITE(LONG_CTRL, ctrl | 1u << 18);
    REG_WRITE(LONG_CTRL, ctrl);
    const uint32_t begin = esp_cpu_get_cycle_count();
    REG_WRITE(LONG_CTRL, ctrl | 1u << 31);
    r->start_us = esp_timer_get_time();
    unsigned at, previous;
    r->timeout = false;
    do at = REG_READ(LONG_INDEX) & (LONG_PAIRS - 1);
    while (at < LONG_SWITCH && !(r->timeout = esp_cpu_get_cycle_count() - begin > LONG_TIMEOUT));
    REG_WRITE(SRAM_OWNER_REG, upper);
    r->switch_index = previous = at;
    bool wrapped = false;
    while (!r->timeout) {
        at = REG_READ(LONG_INDEX) & (LONG_PAIRS - 1);
        if (at < previous) wrapped = true;
        if (wrapped && at >= LONG_STOP) break;
        previous = at;
        r->timeout = esp_cpu_get_cycle_count() - begin > LONG_TIMEOUT;
    }
    REG_WRITE(LONG_CTRL, 0);
    r->cycles = esp_cpu_get_cycle_count() - begin;
    REG_WRITE(SRAM_OWNER_REG, owner);
    (void)REG_READ(SRAM_OWNER_REG);
    portCLEAR_INTERRUPT_MASK_FROM_ISR(irq);
}
