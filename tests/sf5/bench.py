"""Check two USB-connected C3s with the optional SF5 firmware, in both directions."""
import argparse
from contextlib import contextmanager
from pathlib import Path
import re
import secrets
import sys
import time

FREQUENCIES = (2472, 2479)
SHOTS = 20
VERSION = b"CSS5 1 9 20 2472 2479"


def line(port):
    raw = port.read_until(b"\n", 96)
    if not raw.endswith(b"\n"):
        raise TimeoutError("Incomplete response from the C3")
    result = raw.strip()
    if result.startswith(b"ERR"):
        raise RuntimeError(result.decode(errors="replace"))
    return result


@contextmanager
def board(path):
    import serial

    with serial.Serial(path, 115200, timeout=0.4, write_timeout=1, exclusive=True) as device:
        device.write(b"\n")
        time.sleep(0.3)
        for _ in range(2):  # USB may deliver a boot-log fragment just after reset
            device.reset_input_buffer()
            device.write(b"CSS5?\n")
            report = device.readline().strip()
            if report == VERSION:
                break
        else:
            raise RuntimeError(f"{path} did not report the SF5 test firmware, received {report[:72]!r}")
        device.timeout = 4
        try:
            yield device
        finally:
            device.write(b"\n")  # cancel any pending operation


def listen(rx, mhz):
    rx.write(f"CSS5RX {mhz}\n".encode())
    samples = {}
    while True:
        report = line(rx)
        end = re.fullmatch(rb"CSS5RXEND (\d+) (\d+)", report)
        if end:
            if int(end[1]) != SHOTS or int(end[2]) != len(samples):
                raise RuntimeError("Incomplete or inconsistent receive totals")
            return samples
        data = re.fullmatch(rb"CSS5DATA (\d+) (\d+) (-?\d+) ([\da-fA-F]{18})", report)
        if not data or int(data[1]) >= SHOTS or int(data[1]) in samples or int(data[2]) > 2047 - 768:
            raise RuntimeError("Malformed SF5 capture report")
        samples[int(data[1])] = (bytes.fromhex(data[4].decode()), int(data[3]) / 10)


def test_link(tx, rx, mhz, direction):
    if listen(rx, mhz):
        raise RuntimeError(f"{direction} {mhz} MHz received a frame during the silence check")
    # Only the transmitter is ever told the random challenge.
    message = secrets.token_bytes(9)
    tx.write(f"CSS5TX {mhz} {message.hex()}\n".encode())
    time.sleep(0.1)
    samples = listen(rx, mhz)
    sent = re.fullmatch(rb"CSS5TXEND (\d+) (\d+)", line(tx))
    if not sent or not 0 < int(sent[1]) <= int(sent[2]) == 2600:
        raise RuntimeError("Invalid transmission total")
    matches = sum(data == message for data, _ in samples.values())
    passed = 0 < matches == len(samples)
    average = sum(db for _, db in samples.values()) / len(samples) if samples else None
    peak = f"{average:.1f} dB" if average is not None else "n/a"
    print(f"{'OK' if passed else 'FAIL'} {direction} {mhz} MHz, sent={message.hex()} "
          f"slots={int(sent[1])}/2600 matched={matches}/{SHOTS} wrong={len(samples) - matches} "
          f"mean peak/other bins={peak}", flush=True)
    return passed


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port-a", required=True)
    parser.add_argument("--port-b", required=True)
    args = parser.parse_args(argv)
    if Path(args.port_a).resolve() == Path(args.port_b).resolve():
        parser.error("select two different C3 ports")
    try:
        with board(args.port_a) as a, board(args.port_b) as b:
            results = [test_link(tx, rx, mhz, direction)
                       for tx, rx, direction in [(a, b, "A->B"), (b, a, "B->A")]
                       for mhz in FREQUENCIES]
        print(f"{sum(results)}/{len(results)} SF5 links passed")
        return 0 if all(results) else 1
    except (OSError, RuntimeError) as error:
        print(error, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
