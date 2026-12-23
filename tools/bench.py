"""Two C3s on USB, with real radio traffic. Never flash or change stored data."""
import argparse
import secrets
import sys
import time
from contextlib import ExitStack

from tools import peer


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def negative_controls(port):
    port.write(b"LORAPING " + secrets.token_hex(8).encode() + b"\n")
    peer.sent(port, 32)
    peer.ready(port)
    require(peer.receive(port, 600) is None, "reply without a responder")
    port.write(b"LORAECHO 160\n")
    peer.ready(port)
    require(peer.receive(port, 160) is None, "reply to silence")
    port.write(b"LORA?\n")
    require(peer.response(port, 1) == peer.CAPABILITY, "unexpected transmission")
    peer.listen(port, 2000, False)
    port.write(b"\n")
    require(peer.receive(port, 120) is None, "failed to cancel reception")
    for bad in (b"LORATX 0 0011223344556677", b"LORATX 5 001122334455667g",
                b"LORATX 20 00112233445566770", b"LORATX 251 0011223344556677",
                b"LORATX 1 0011223344556677 2", b"LORARX 0", b"LORARX 60001",
                b"LORARX 2 2", b"LORAPING 0123456789abcdef0"):
        port.timeout = 1
        port.write(bad + b"\n")
        require(port.readline().strip() == b"ERR args", f"accepted malformed command {bad!r}")


def verify(a, b, rounds, echoes):
    for tx, rx in ((a, b), (b, a)):
        negative_controls(rx)
        peer.listen(rx, 320, False)
        peer.send(tx, secrets.token_bytes(8), 32, True)
        require(peer.receive(rx, 320) is None, "accepted mismatched chirp polarity")
    print("OK both negative-control sets, cancellation and malformed commands", flush=True)
    vectors = (bytes(8), b"\xff" * 8, b"\xaa\x55" * 4, b"\x00\x00\r\n\x80\x01\x02\xff")
    edges = 0
    for tx, rx in ((a, b), (b, a)):
        for k, data in enumerate(vectors):
            edges += peer.transfer(tx, rx, peer.DEFAULT_COPIES, bool(k % 2), data)
            time.sleep(.1)
    print(f"{edges}/8 edge cases", flush=True)
    passed = peer.check(a, b, peer.DEFAULT_COPIES, rounds)
    replies = 0
    times = []
    for k in range(echoes):
        tx, rx = (a, b) if k % 2 == 0 else (b, a)
        start = time.monotonic()
        ok = peer.ping(tx, rx, k % 4 >= 2)
        if ok:
            times.append(round(1000 * (time.monotonic() - start), 1))
            replies += 1
        time.sleep(.2)
    print(f"{replies}/{echoes} round trips. Elapsed ms {times}")
    return passed and edges == 8 and replies == echoes


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", action="append", help="repeat once per board")
    parser.add_argument("--rounds", type=int, default=10)
    parser.add_argument("--echoes", type=int, default=12)
    args = parser.parse_args(argv)
    if not 1 <= args.rounds <= 25 or not 1 <= args.echoes <= 100:
        parser.error("choose 1 to 25 rounds and 1 to 100 echoes")
    try:
        with ExitStack() as stack:
            ports = [stack.enter_context(peer.board(path)) for path in peer.ports(args.port, 2)]
            return 0 if verify(*ports, args.rounds, args.echoes) else 1
    except (OSError, ValueError, RuntimeError) as error:
        print(error, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
