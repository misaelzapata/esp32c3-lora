"""Compile the portable C modem and exercise the actual serial command handler."""
from pathlib import Path
import subprocess
import unittest

ROOT = Path(__file__).resolve().parents[1]
SOURCES = ROOT / "firmware" / "src"
BUILD = ROOT / "build" / "host"


def compile_program(name):
    out = BUILD / name
    subprocess.run(["cc", "-O2", "-Wall", "-Wextra", "-Werror", "-I", str(SOURCES),
                    ROOT / "tests" / f"{name}.c", SOURCES / "channel_filter.c",
                    SOURCES / "lora_modulator.c", SOURCES / "lora_track.c",
                    "-lm", "-o", out], check=True)
    return out


def run(program, *arguments):
    return subprocess.run([program, *map(str, arguments)], check=True, timeout=10,
                          capture_output=True, text=True).stdout


class ModemTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        BUILD.mkdir(parents=True, exist_ok=True)
        cls.modulator = compile_program("modulator")
        cls.peer = compile_program("peer")

    def test_320_ramp_plans_and_80_full_decodes(self):
        self.assertEqual(run(self.modulator).split(), ["40", "40"])

    def test_peer_acquires_then_reads_two_full_copies(self):
        for inv in (0, 1):
            for offset in (-81000, 0, 81000):
                with self.subTest(inv=inv, offset=offset):
                    output = run(self.peer, f"LORARX 150 {inv}", "message", inv, offset)
                    self.assertIn("LORADATA 00ff88990a0d3412\n", output)
                    self.assertRegex(output, r"LORAEND \d+ 2 2 0\n$")

    def test_peer_does_not_report_noise_another_sync_or_disagreeing_copies(self):
        for source, inv in (("quiet", 0), ("radio", 0), ("message", 1), ("changing", 0), ("ping", 0)):
            with self.subTest(source=source, inv=inv):
                output = run(self.peer, "LORARX 130", source, inv, 20000)
                self.assertNotIn("LORADATA", output)
                self.assertIn("LORAEND", output)
                if source == "changing":
                    self.assertGreater(int(output.split()[-2]), 2)

    def test_peer_echo_requires_a_ping_and_never_echoes_an_echo(self):
        output = run(self.peer, "LORAECHO 150 1", "ping", 1, -81000)
        self.assertIn("TX 32 41 1 56 00ff88990a0d3412", output)
        for source in ("message", "radio", "quiet", "echo"):
            self.assertNotIn("TX ", run(self.peer, "LORAECHO 150", source, 0, 20000))
        ping = run(self.peer, "LORAPING ffFFCC00aAbB1234", "quiet", 0, 0)
        self.assertIn("TX 32 41 0 45 ffffcc00aabb1234", ping)
        self.assertNotIn("LORADATA", ping)

    def test_peer_serial_commands_fail_closed(self):
        data = "0123456789abcdef"
        for command in ("LORARX 600000", "LORARX 20 2", "LORAECHO 0", f"LORATX 251 {data}",
                        f"LORATX 1 {data}0", f"LORATX 2 {data} 0 1", f"LORATX 1{data}",
                        "LORAPING 0123", "LORATX -2 nothex"):
            self.assertEqual(run(self.peer, command, "quiet", 0, 0), "ERR args\n", command)
        self.assertEqual(run(self.peer, f"LORATX 32 {data} 1", "quiet", 0, 0), f"TX 32 41 1 34 {data}\n")
