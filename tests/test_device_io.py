"""Drive the real ESP32-C3 I/O code against fake ESP-IDF GPIO, ADC and I2C APIs."""
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]


class DeviceIOTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        work = tempfile.TemporaryDirectory()
        cls.addClassCleanup(work.cleanup)
        cls.program = Path(work.name) / "device-io"
        subprocess.run([
            "cc", "-std=c11", "-Wall", "-Wextra", "-Werror", "-pedantic", "-O2",
            "-I", ROOT / "tests/device_io", "-I", ROOT / "firmware/src",
            ROOT / "tests/device_io.c", ROOT / "firmware/src/device_io.c",
            "-o", cls.program,
        ], check=True)

    def check_scenario(self, name):
        result = subprocess.run([self.program, name], capture_output=True, timeout=10, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip(), "OK")

    def test_all_configuration_bytes_and_reserved_pins(self):
        self.check_scenario("configs")

    def test_active_high_low_relay_off_on_start_stop_and_contact_pull(self):
        self.check_scenario("digital")

    def test_relay_errors_and_bad_pin_readback_disable_drive(self):
        self.check_scenario("digital_failure")

    def test_adc1_limits_and_failure_cleanup(self):
        self.check_scenario("analog")

    def test_sht31_temperature_and_humidity_crc(self):
        self.check_scenario("sht31")

    def test_aht20_calibration_busy_checksum_and_scaling(self):
        self.check_scenario("aht20")

    def test_bh1750_one_time_lux_and_saturation(self):
        self.check_scenario("bh1750")

    def test_i2c_peripheral_errors_and_reconfiguration(self):
        self.check_scenario("i2c_faults")


if __name__ == "__main__":
    unittest.main()
