"""Send eight bytes between two ESP32-C3s. Both the modem and decoder run on the boards."""
import argparse
from contextlib import ExitStack, contextmanager
import re
import secrets
import sys
import time

import serial
from serial.tools import list_ports

CAPABILITY = b"LORA 1 SF6 812500 2441400 8"
DEFAULT_COPIES = 32
BYTES = 8


def payload(value):
    if not re.fullmatch("[0-9a-fA-F]{16}", value):
        raise argparse.ArgumentTypeError("expected exactly 16 hex digits")
    return bytes.fromhex(value)


def message(value):
    data = value.encode()
    if not 1 <= len(data) <= BYTES:
        raise argparse.ArgumentTypeError("use 1 to 8 UTF-8 bytes")
    return data.ljust(BYTES, b"\0")


def ports(requested, count):
    if not requested:
        requested = sorted(p.device for p in list_ports.comports() if (p.vid, p.pid) == (0x303A, 0x1001))
    if len(requested) != count or len(set(requested)) != count:
        raise ValueError(f"select {count} distinct ESP32-C3 port(s) with --port, once per board")
    return requested


@contextmanager
def board(path):
    with serial.Serial(path, 115200, timeout=0.4, write_timeout=1, exclusive=True) as port:
        port.write(b"\n")  # exit the background radio reader
        time.sleep(0.3)
        for _ in range(2):  # native USB can deliver a fragment of the boot log after reset
            port.reset_input_buffer()
            port.write(b"LORA?\n")
            if port.readline().strip() == CAPABILITY:
                break
        else:
            raise RuntimeError(f"{path} did not report the C3 peer firmware")
        try:
            yield port
        finally:
            port.write(b"\n")  # stop a pending command, including on Ctrl-C


def response(port, timeout):
    port.timeout = timeout
    line = port.readline()
    if not line.endswith(b"\n"):
        raise TimeoutError(f"{port.port} did not finish its reply")
    line = line.strip()
    if line.startswith(b"ERR"):
        raise RuntimeError(f"{port.port}: {line.decode(errors='replace')}")
    return line


def ready(port):
    if response(port, 1) != b"LORAREADY":
        raise RuntimeError(f"{port.port} did not start listening")


def listen(port, ms, invert):
    port.write(f"LORARX {ms} {int(invert)}\n".encode())
    ready(port)


def receive(port, ms):
    line = response(port, 1 + ms / 1000)
    packet = re.fullmatch(rb"LORADATA ([0-9a-fA-F]{16})", line)
    if packet:
        line = response(port, 1)
    stats = re.fullmatch(rb"LORAEND (\d+) (\d+) (\d+) (\d+)", line)
    if not stats or (packet and int(stats[3]) < 2):
        raise RuntimeError(f"{port.port} returned an invalid receive report")
    return bytes.fromhex(packet[1].decode()) if packet else None


def sent(port, copies):
    report = re.fullmatch(rb"TXFIXEND (\d+) cycles (\d+) for 13312", response(port, 1 + copies * 0.004))
    if not report or int(report[1]) != copies:
        raise RuntimeError(f"{port.port} did not complete all {copies} transmissions")


def send(port, data, copies, invert):
    if len(data) != BYTES or not 1 <= copies <= 250:
        raise ValueError("expected 8 bytes and 1 to 250 copies")
    port.write(f"LORATX {copies} {data.hex()} {int(invert)}\n".encode())
    sent(port, copies)


def ping(origin, remote, invert, data=None):
    """The remote board sends its own answer. USB carries no payload to it."""
    remote.write(f"LORAECHO 1000 {int(invert)}\n".encode())
    ready(remote)
    if data is None:
        data = secrets.token_bytes(BYTES)
    origin.write(f"LORAPING {data.hex()} {int(invert)}\n".encode())
    sent(origin, DEFAULT_COPIES)
    ready(origin)
    answer = receive(origin, 600)
    received = receive(remote, 1000)
    if received is not None:
        sent(remote, DEFAULT_COPIES)
    success = data == received == answer
    result = "OK" if success else "FAIL"
    print(f"{result} {origin.port} -> {remote.port} -> {origin.port} sent={data.hex()} "
          f"read={received.hex() if received else 'timeout'} echo={answer.hex() if answer else 'timeout'}")
    return success


def transfer(tx, rx, copies, invert, data=None):
    ms = copies * 4 + 250
    listen(rx, ms, invert)
    if data is None:
        data = secrets.token_bytes(BYTES)  # only the TX port gets the challenge, after RX is listening
    send(tx, data, copies, invert)
    received = receive(rx, ms)
    actual = received.hex() if received is not None else "timeout"
    result = "OK" if received == data else "FAIL"
    print(f"{result} {tx.port} -> {rx.port} invert={int(invert)} sent={data.hex()} read={actual}", flush=True)
    return received == data


def check(a, b, copies, rounds):
    for rx in (a, b):
        listen(rx, 150, False)
        if receive(rx, 150) is not None:
            raise RuntimeError(f"{rx.port} received a message during the silence check")
    print("OK both silence checks", flush=True)
    passed = 0
    for _ in range(rounds):
        for invert in (False, True):
            for tx, rx in ((a, b), (b, a)):
                passed += transfer(tx, rx, copies, invert)
                time.sleep(0.1)
    print(f"{passed}/{4 * rounds} messages matched with {copies} copies per message")
    return passed == 4 * rounds


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    for action, help_text in (
        ("check", "check silence and random messages in both directions"),
        ("demo", "send and verify one message with both boards attached"),
        ("ping", "send and verify a radio echo from the other board"),
        ("send", "transmit from one board"),
        ("listen", "wait for one message on one board"),
    ):
        cmd = commands.add_parser(action, help=help_text)
        cmd.add_argument("--port", action="append", help="repeat for two boards, transmitter first")
        if action in ("send", "demo", "ping"):
            data = cmd.add_mutually_exclusive_group(required=action != "ping")
            data.add_argument("--text", type=message, dest="data", help="1 to 8 UTF-8 bytes, zero-padded")
            data.add_argument("--hex", type=payload, dest="data", help="16 hex digits")
        if action not in ("listen", "ping"):
            cmd.add_argument("--copies", type=int, default=DEFAULT_COPIES, help="1 to 250 (default 32)")
        if action == "check":
            cmd.add_argument("--rounds", type=int, default=1, help="four random messages per round")
        else:
            cmd.add_argument("--invert", action="store_true")
        if action == "listen":
            cmd.add_argument("--ms", type=int, default=10000, help="timeout in milliseconds (up to 60000)")
    args = parser.parse_args(argv)
    if not 1 <= getattr(args, "rounds", 1) <= 25 or not 1 <= getattr(args, "copies", 1) <= 250:
        parser.error("use 1 to 25 rounds and 1 to 250 copies")
    if not 1 <= getattr(args, "ms", 1) <= 60000:
        parser.error("use 1 to 60000 ms")
    try:
        with ExitStack() as stack:
            paths = ports(args.port, 2 if args.action in ("check", "demo", "ping") else 1)
            devices = [stack.enter_context(board(path)) for path in paths]
            if args.action == "check":
                return 0 if check(*devices, args.copies, args.rounds) else 1
            if args.action == "demo":
                return 0 if transfer(*devices, args.copies, args.invert, args.data) else 1
            if args.action == "ping":
                return 0 if ping(*devices, args.invert, args.data) else 1
            if args.action == "send":
                send(devices[0], args.data, args.copies, args.invert)
                print(f"Sent {args.data.hex()} in {args.copies} copies. Delivery unconfirmed.")
                return 0
            listen(devices[0], args.ms, args.invert)
            print(f"Listening on {paths[0]}", flush=True)
            data = receive(devices[0], args.ms)
            if data is None:
                print("No message received")
                return 1
            print(data.hex(), repr(data.rstrip(b"\0").decode(errors="replace")))
            return 0
    except (OSError, ValueError, RuntimeError) as exc:
        print(exc, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
