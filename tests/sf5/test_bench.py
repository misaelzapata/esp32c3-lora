"""Exercise the SF5 host protocol without opening any port."""
import contextlib
import io
import unittest
from unittest.mock import MagicMock, call, patch

if __package__:
    from . import bench
else:
    import bench


class Port:
    def __init__(self, *lines):
        self.lines = iter(lines)
        self.commands = []

    def write(self, data):
        self.commands.append(data)

    def read_until(self, terminator, size):
        return next(self.lines, b"")


SILENCE = b"CSS5RXEND 20 0\n"
HIT = b"CSS5DATA 7 544 127 313233343536373839\n"
END = b"CSS5RXEND 20 1\n"
SENT = b"CSS5TXEND 2599 2600\n"


class BenchTest(unittest.TestCase):
    def attempt(self, tx, rx):
        with patch.object(bench.time, "sleep"), patch.object(bench.secrets, "token_bytes", return_value=b"123456789"):
            with contextlib.redirect_stdout(io.StringIO()):
                return bench.test_link(tx, rx, 2472, "A->B")

    def test_native_usb_retries_boot_fragment_then_enables_long_timeout(self):
        serial = MagicMock()
        device = serial.Serial.return_value.__enter__.return_value
        device.readline.side_effect = [b"boot fragment", bench.VERSION + b"\n"]
        with patch.dict("sys.modules", serial=serial), patch.object(bench.time, "sleep"):
            with bench.board("C3") as connected:
                self.assertEqual(connected.timeout, 4)
        serial.Serial.assert_called_once_with("C3", 115200, timeout=0.4, write_timeout=1, exclusive=True)
        self.assertEqual(device.reset_input_buffer.call_count, 2)
        self.assertEqual(device.write.call_args_list, [call(b"\n"), call(b"CSS5?\n"), call(b"CSS5?\n"), call(b"\n")])

    def test_unknown_firmware_never_transmits(self):
        serial = MagicMock()
        device = serial.Serial.return_value.__enter__.return_value
        device.readline.side_effect = [b"", b"ERR command\n"]
        with patch.dict("sys.modules", serial=serial), patch.object(bench.time, "sleep"):
            with self.assertRaisesRegex(RuntimeError, "ERR command"), bench.board("C3"):
                self.fail("Handshake accepted wrong firmware")
        self.assertEqual(device.write.call_args_list, [call(b"\n"), call(b"CSS5?\n"), call(b"CSS5?\n")])

    def test_only_tx_is_told_the_payload(self):
        tx, rx = Port(SENT), Port(SILENCE, HIT, END)
        self.assertTrue(self.attempt(tx, rx))
        self.assertEqual(tx.commands, [b"CSS5TX 2472 313233343536373839\n"])
        self.assertEqual(rx.commands, [b"CSS5RX 2472\n"] * 2)

    def test_silence_failure_blocks_transmission(self):
        tx = Port()
        self.assertRaises(RuntimeError, self.attempt, tx, Port(HIT, END))
        self.assertFalse(tx.commands)

    def test_empty_or_wrong_payload_fails(self):
        self.assertFalse(self.attempt(Port(SENT), Port(SILENCE, SILENCE)))
        wrong = HIT.replace(b" 7 ", b" 8 ").replace(b"39\n", b"00\n")
        self.assertFalse(self.attempt(Port(SENT), Port(SILENCE, HIT, wrong, b"CSS5RXEND 20 2\n")))

    def test_inconsistent_reports_fail(self):
        for reports in [(HIT, HIT), (HIT, SILENCE), (END,), (b"CSS5RXEND 1 0\n",), (b"ERR gain\n",),
                        (HIT.replace(b" 7 ", b" 20 "),), (HIT.replace(b"39\n", b"\n"),)]:
            self.assertRaises(RuntimeError, bench.listen, Port(*reports), 2479)
        self.assertRaises(TimeoutError, bench.listen, Port(HIT, b"CSS5RXEND 20 1"), 2472)
        self.assertRaises(RuntimeError, self.attempt, Port(b"CSS5TXEND 0 2600\n"), Port(SILENCE, HIT, END))


if __name__ == "__main__":
    unittest.main()
