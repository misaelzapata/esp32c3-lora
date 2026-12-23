"""Compile the portable C modem and exercise the actual serial command handler."""
from pathlib import Path
import subprocess
import tempfile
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
        cls.inbox = compile_program("inbox")

    def test_400_ramp_plans_and_80_full_decodes(self):
        self.assertEqual(run(self.modulator).split(), ["40", "40"])

    def test_private_device_sync_and_chat_separation(self):
        for offset in (-81000, 0, 81000):
            self.assertEqual(run(self.peer, "@device", "device", 0, offset), "ND match\n")
        for source in ("message", "ping", "echo", "quiet", "changing"):
            self.assertEqual(run(self.peer, "@device", source, 0, 12000), "")
        self.assertNotIn("LORADATA", run(self.peer, "LORARX 130", "device", 0, 81000))
        self.assertNotIn("TX ", run(self.peer, "LORAECHO 150", "device", 0, 0))

    def test_private_device_stream_with_one_missing_fragment(self):
        for missing, lead, offset in [(11, 137, 0), (0, 70000, -81000), (5, 5000, 81000), (9, 130000, 15000)]:
            with self.subTest(missing=missing, lead=lead, offset=offset):
                self.assertEqual(run(self.peer, "@stream", "device", 0, offset, missing, lead),
                                 f"ND matched {missing}\n")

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

    def test_inbox_overwrite_reread_and_counter_rollover(self):
        self.assertEqual(run(self.inbox), "OK 512\n")

    def test_inbox_idle_echo_requires_activation_and_never_emits_unsolicited_serial(self):
        output = run(self.peer, "@idle", "ping", 0, -81000, "@stats", "LORAINBOX?", "@idle",
                     "LORAINBOX?", "LORAPULL 00000000", "LORAPULL 00000000", "LORA?", "@stats")
        self.assertEqual(output.splitlines()[:-1], [
            "SIM 0 0 0 0", "LORAINBOX 1", "LORAINBOX 1",
            "LORABUF 00000001 00ff88990a0d3412", "LORABUF 00000001 00ff88990a0d3412",
            "LORA 1 SF6 812500 2441400 8"])
        self.assertRegex(output.splitlines()[-1], r"^SIM 1 1 0 [0-9]+$")

    def test_inbox_pull_listens_if_empty_and_keeps_two_distinct_cursors(self):
        output = run(self.peer, "LORAINBOX?", "ping", 0, 81000, "LORAPULL 00000000",
                     "LORAPULL 00000001", "LORAPULL 00000000", "@stats")
        self.assertEqual(output.splitlines()[:-1], ["LORAINBOX 1", "LORABUF 00000001 00ff88990a0d3412",
                                                   "LORABUF 00000002 00ff88990a0d3412",
                                                   "LORABUF 00000001 00ff88990a0d3412"])
        self.assertRegex(output.splitlines()[-1], r"^SIM 2 2 0 [0-9]+$")

    def test_inbox_does_not_echo_noise_ordinary_frames_or_echoes(self):
        for scenario in ("quiet", "message", "echo", "radio"):
            lines = run(self.peer, "LORAINBOX?", scenario, 0, 0, "LORAPULL 00000000", "@stats").splitlines()
            self.assertEqual(lines[:-1], ["LORAINBOX 1", "LORANONE"])
            self.assertRegex(lines[-1], r"^SIM 0 0 0 [0-9]+$")
            self.assertTrue(390000 <= int(lines[-1].split()[-1]) <= 460000)

    def test_inbox_yields_to_pending_commands_without_using_the_cancel_reader(self):
        lines = run(self.peer, "LORAINBOX?", "quiet", 0, 0, "@pending", "LORA?", "@stats").splitlines()
        self.assertEqual(lines[:-1], ["LORAINBOX 1", "LORA 1 SF6 812500 2441400 8"])
        self.assertRegex(lines[-1], r"^SIM 0 0 0 [0-9]+$")

    def test_inbox_requires_opt_in_and_exact_lowercase_cursor(self):
        self.assertEqual(run(self.peer, "LORAPULL 00000000", "ping", 0, 0), "ERR args\n")
        for bad in ("LORAPULL", "LORAPULL ", "LORAPULL 0", "LORAPULL 0000000A", "LORAPULL 12345678 ",
                    "LORAPULL 123456789", "LORAPULL -0000000"):
            result = run(self.peer, "LORAINBOX?", "ping", 0, 0, bad, "@stats")
            self.assertEqual(result.splitlines(), ["LORAINBOX 1", "ERR args", "SIM 0 0 0 0"])

    def test_two_port_idle_and_lease_using_patched_serial_source(self):
        common = ROOT / "build/esp-sdr/main/common"
        if not (common / "burst_serial.c").exists():
            self.skipTest("Run tools/build.sh to prepare the patched ESP-SDR source first")
        with tempfile.TemporaryDirectory(dir=BUILD) as work:
            # Supply in-memory driver stubs in place of ESP-IDF headers.
            tmp = Path(work)
            for name in ("burst_serial.c", "burst_serial.h"):
                (tmp / name).write_bytes((common / name).read_bytes())
            for header in ("burst_gpio.h", "driver/uart.h", "esp_attr.h", "esp_check.h", "esp_timer.h",
                           "freertos/FreeRTOS.h", "freertos/task.h", "soc/soc_caps.h",
                           "hal/usb_serial_jtag_ll.h", "sdkconfig.h"):
                (tmp / header).parent.mkdir(exist_ok=True)
                (tmp / header).touch()
            program = tmp / "serial_idle"
            subprocess.run(["cc", "-O2", "-Wall", "-Wextra", "-Werror", "-I", tmp,
                            ROOT / "tests/serial_idle.c", "-o", program], check=True)
            self.assertEqual(run(program), "OK USB UART\n")
