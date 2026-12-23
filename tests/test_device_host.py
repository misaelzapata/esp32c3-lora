"""Offline firmware integration with emulated C3s and an independent Node wire client."""
import hmac
from pathlib import Path
import subprocess
import tempfile
import unittest


SRC = Path(__file__).resolve().parent / "device-host"


class DeviceHostTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        cls.host = Path(temp.name) / "host"
        cls.mesh = Path(temp.name) / "mesh"
        subprocess.run([SRC / "build.sh", cls.host], check=True, timeout=60)
        subprocess.run([SRC / "build.sh", "--mesh", cls.mesh], check=True, timeout=60)

    def serial(self, *commands):
        # Pass raw protocol lines. Verify one and only one reply per command.
        result = subprocess.run([self.host], input="\n".join(commands) + "\n", timeout=10,
                                capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(result.stderr)
        replies = result.stdout.splitlines()
        self.assertEqual(len(replies), len(commands))
        return replies

    def suite(self, program, *args):
        result = subprocess.run([program, *args], capture_output=True, text=True, timeout=20)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(result.stderr)
        if program == self.mesh:
            self.assertEqual(result.stdout.strip(), "OK")

    def test_identity_boot_proof_and_role_selection(self):
        key = bytes(range(32))
        config = "010301"
        setup = f"NDSET O {config} {key.hex()}"
        proof = hmac.digest(key, b"LPD1/setup" + bytes.fromhex(config), "sha256")[:16].hex()
        self.assertEqual(self.serial(
            "LORA?\r", "ND?", "TEST BOOT 0", setup, "ND?", "TEST BOOT 1", setup, "ND?",
            "TEST BOARD gateway", "ND?", "TEST BOARD device", "ND?", "TEST REBOOT", "ND?",
            "NDSET F", "ND?", "NDSET G", "ND?",
        ), [
            "LORA 1 SF6 812500 2441400 8", "ND 1 gateway", "OK", "ERR boot", "ND 1 gateway",
            "OK", "NDOK output " + proof, "ND 1 output", "OK", "ND 1 gateway", "OK", "ND 1 output",
            "OK", "ND 1 output", "NDOK forwarder", "ND 1 forwarder", "NDOK gateway", "ND 1 gateway",
        ])

    def test_malformed_lines_and_disallowed_profiles_are_rejected(self):
        key = "aa" * 32
        invalid = [
            "", "NDSET", "NDSET G ", "NDSET F\x00G", "NDSET O 010301 " + "00" * 32,
            "NDSET O 010301 " + key.upper(), "NDSET O 010301 " + key[:-1],
            "NDQ", "NDQ 0 " + "ff" * 41, "NDQ 1 " + "ff" * 42, "NDQ 2 " + "FF" * 42,
            "NDSET F" + " " * 5000,
        ]
        for profile in ("000000", "010601", "010700", "010a01", "010901", "010302",
                        "020201", "031200", "030500", "030301", "040303", "050409", "060b04"):
            invalid.append(f"NDSET O {profile} {key}")
        self.assertEqual(self.serial(*invalid, "ND?"), ["ERR node"] * len(invalid) + ["ND 1 gateway"])

    def test_test_controls_are_strict_and_persistent(self):
        invalid = ["BOARD", "HOPS 4", "HOPS 2 ", "BOOT 2", "IO yes", "SAVE 00", "REBOOT 1",
                   "TIME ", "TIME -1", "TIME 12x", "TIME 4294967296", "TIME 999999999999999999999"]
        self.assertEqual(self.serial(*["TEST " + s for s in invalid]), ["ERR test"] * len(invalid))
        self.assertEqual(self.serial("TEST SAVE 0", "NDSET F", "TEST REBOOT", "NDSET F", "ND?"),
                         ["OK", "ERR save", "OK", "ERR save", "ND 1 gateway"])

    def test_every_fragment_loss_mask_in_both_orders_and_crc(self):
        self.suite(self.mesh, "fragments")

    def test_malformed_datagrams_are_never_delivered_or_repeated(self):
        self.suite(self.mesh, "invalid")

    def test_forwarding_guard_duplicate_suppression_and_return_path(self):
        self.suite(self.mesh, "routing")

    def test_direct_one_two_and_unreachable_routes(self):
        self.suite("node", SRC / "protocol.cjs", self.host, "routes")

    def test_all_sensor_units_and_relay_polarities(self):
        self.suite("node", SRC / "protocol.cjs", self.host, "sensors")

    def test_retry_expiry_reboot_and_off_state(self):
        self.suite("node", SRC / "protocol.cjs", self.host, "lifecycle")

    def test_grants_permissions_revocation_and_failed_commit(self):
        self.suite("node", SRC / "protocol.cjs", self.host, "grants")

    def test_production_device_api(self):
        self.suite("node", SRC / "client.mjs", self.host)

    def test_rejected_commands_and_failed_reconfiguration(self):
        self.suite("node", SRC / "protocol.cjs", self.host, "errors")


if __name__ == "__main__":
    unittest.main()
