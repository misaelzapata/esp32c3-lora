"""Serial protocol checks. No serial devices or transmitted signal are needed."""
import argparse
from contextlib import redirect_stdout
from io import StringIO
import unittest
from unittest.mock import patch

from tools import peer


class Port:
    port = "C3"

    def __init__(self, *replies):
        self.replies = iter(replies)
        self.commands = []

    def write(self, data):
        self.commands.append(data)

    def readline(self):
        return next(self.replies, b"")


READY = b"LORAREADY\n"
REPORT = b"LORAEND 5 2 2 0\n"
EMPTY = b"LORAEND 20 0 0 0\n"
SENT = b"TXFIXEND 32 cycles 532484 for 13312\n"
DATA = b"LORADATA 486f6c6120433321\n"


class PeerTest(unittest.TestCase):
    def test_eight_bytes_including_binary_or_utf8(self):
        self.assertEqual(peer.message("Hola C3!"), b"Hola C3!")
        self.assertEqual(peer.message("\u00e1"), b"\xc3\xa1" + bytes(6))
        self.assertEqual(peer.payload("00Ff0a0d80aa5500"), b"\x00\xff\n\r\x80\xaaU\0")
        for invalid in ("", "too long!", "\u00e1" * 5):
            self.assertRaises(argparse.ArgumentTypeError, peer.message, invalid)
        for invalid in ("11", "g" * 16, "11 22 33 44 55 66 77 88"):
            self.assertRaises(argparse.ArgumentTypeError, peer.payload, invalid)

    def test_no_automatic_guess_when_ports_are_ambiguous(self):
        self.assertRaises(ValueError, peer.ports, ["same", "same"], 2)
        self.assertRaises(ValueError, peer.ports, ["x", "y", "z"], 2)
        self.assertEqual(peer.ports(["b", "a"], 2), ["b", "a"])

    def test_only_origin_gets_the_random_bytes_over_usb(self):
        tx, rx = Port(SENT, READY, DATA, REPORT), Port(READY, DATA, REPORT, SENT)

        def fresh(size):
            self.assertEqual(rx.commands, [b"LORAECHO 1000 1\n"])
            self.assertEqual(tx.commands, [])
            self.assertEqual(size, 8)
            return b"Hola C3!"

        with patch.object(peer.secrets, "token_bytes", fresh), redirect_stdout(StringIO()):
            self.assertTrue(peer.ping(tx, rx, True))
        self.assertEqual(tx.commands, [b"LORAPING 486f6c6120433321 1\n"])
        self.assertEqual(rx.commands, [b"LORAECHO 1000 1\n"])

    def test_mismatched_or_missing_echo_cannot_pass(self):
        for reply in ((b"LORADATA 0000000000000000\n", REPORT), (EMPTY,)):
            tx, rx = Port(SENT, READY, *reply), Port(READY, DATA, REPORT, SENT)
            with redirect_stdout(StringIO()):
                self.assertFalse(peer.ping(tx, rx, False, b"Hola C3!"))

    def test_one_way_transfer_checks_all_eight_bytes(self):
        for data, expected in ((b"Hola C3!", True), (b"Hola C3?", False)):
            tx, rx = Port(SENT), Port(READY, DATA, REPORT)
            with redirect_stdout(StringIO()):
                self.assertEqual(peer.transfer(tx, rx, 32, False, data), expected)
            self.assertEqual(rx.commands, [b"LORARX 378 0\n"])

    def test_no_silent_success_on_a_truncated_or_invalid_report(self):
        self.assertIsNone(peer.receive(Port(EMPTY), 100))
        for bad in (b"ERR memory\n", b"TXFIXEND 0 cycles 0 for 13312\n", b"LORAEND 5 1 1 0\n"):
            self.assertRaises(RuntimeError, peer.receive, Port(DATA, bad), 100)
        self.assertRaises(TimeoutError, peer.receive, Port(b"LORADATA 0011"), 100)
        self.assertRaises(RuntimeError, peer.send, Port(SENT), bytes(8), 40, False)
        self.assertRaises(ValueError, peer.send, Port(), bytes(7), 32, False)
