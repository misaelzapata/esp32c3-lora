# SF5 two-board bench test

This test uses the nine-byte format from
[offcats/esp32-bare-lora](https://github.com/offcats/esp32-bare-lora/blob/a71dc3ed3e2f8c3e84f840be5af115ae10f72139/src/main.c)
and the two frequencies and directions in its
[ESP32-S3 test](https://github.com/offcats/esp32-bare-lora/blob/a71dc3ed3e2f8c3e84f840be5af115ae10f72139/tools/test_esp_to_esp.py).
The frame layout and whitening sequence are adapted under GPL-3.0.

The C3 generates 24 chirps at 2 MHz bandwidth with spreading factor 5. Four upchirps
and two downchirps precede 18 data symbols. The 90 data bits contain nine bytes,
a big-endian CRC-16/CCITT (initial value 0xffff, polynomial 0x1021) and two zero
padding bits. A frame lasts 384 µs. This custom format is separate from the regular
eight-byte SF6 messages.

## Run on a computer

Run from the project root. The C test requires a C11 compiler. The serial protocol
tests use mock ports and the Python standard library.

```sh
mkdir -p build
cc -std=c11 -O2 -Wall -Wextra -Werror -Ifirmware/src tests/sf5/host.c \
   firmware/src/channel_filter.c firmware/src/lora_modulator.c -lm -o build/sf5-host
build/sf5-host
build/sf5-host --stress
python3 tests/sf5/test_bench.py
```

- The default run checks a known vector, all 90 single-bit changes, missing
  downchirps, a corrupt data symbol, 50 noise-only captures and 576 noisy frames.
  It covers all eight ADC sampling phases and nine carrier offsets from −81 to
  +81 kHz, including half-bin offsets.
- The stress run simulates 100 random messages × 20 snapshots for each source.
  The C3 uses the firmware's 4 MS/s phase table and ramps. The S3 model uses
  40 MS/s with continuous playback. Both feed the same C3 receive filter and
  decoder. A physical S3 is outside the scope of these tests.

## Run on two C3s

Use firmware with the optional SF5 commands enabled on both boards. The build
includes `css5.h` and `bench.h` alongside the C3 sources, includes `bench.h` after
the playback and peer headers, and calls `css5_command(line)` from the serial
dispatcher. Both ports must answer `CSS5?` with `CSS5 1 9 20 2472 2479`.

Install pyserial in the active Python environment and substitute both USB port
paths. Only run this test where operation on both frequencies is permitted.

```sh
python3 tests/sf5/bench.py --port-a /dev/PORT_A --port-b /dev/PORT_B
```

For each direction at 2472 and 2479 MHz the script first checks 20 snapshots
with the other board silent. It sends a fresh nine-byte challenge only to the
transmitting board. The transmitter schedules 2,600 copies at 512 µs intervals
(about 1.33 s). The receiver uses gain code 40 and takes 20 snapshots of
16,380 complex samples at 16 MS/s. It checks the CRC and padding on the board.

A link passes with at least one exact match, zero other decoded payloads and
complete reports. A missed snapshot counts separately. The reported dB value
compares the dechirped peak with the mean of the other 31 bins. Snapshot totals
measure reception of repeated copies and cannot determine single-packet loss.
The script exits with a nonzero status on silence, payload or protocol failures.
