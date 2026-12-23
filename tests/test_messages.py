"""Offline checks for LoRaPhone frames, the two-board session and the volatile mailbox."""
import base64
from contextlib import contextmanager
from pathlib import Path
import shutil
import subprocess
from types import SimpleNamespace
import threading
import unittest
from unittest.mock import Mock, call, patch

from tools import messages as m


def envelope(size=30, fill=0, version=1):
    return base64.urlsafe_b64encode(bytes([version]) + bytes([fill]) * (size - 1)).decode().rstrip("=")


class FrameTest(unittest.TestCase):
    def test_matches_wire_js_crc_and_byte_order(self):
        # Generated with loraphone/wire.js encode('B', Uint8Array.of(1,...,30), 0x123).
        box = "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0e"
        expected = ("b123001e2b640102 b123010304050607 b1230208090a0b0c b123030d0e0f1011 "
                    "b123041213141516 b123051718191a1b b123061c1d1e0000")
        frames = m.encode("B", box, 0x123)
        self.assertEqual(" ".join(f.hex() for f in frames), expected)
        self.assertEqual(m.decode(frames), box)

    def test_every_envelope_size_and_both_addresses(self):
        for size in range(30, 190):
            box = envelope(size, 255)
            for side, number, prefix in (("A", 0, b"\xa0\x00"), ("B", 4095, b"\xbf\xff")):
                frames = m.encode(side, box, number)
                self.assertEqual(len(frames), (size + 7) // 5)
                self.assertTrue(all(len(p) == 8 and p[:2] == prefix and p[2] == n
                                    for n, p in enumerate(frames)))
                self.assertEqual(m.decode(frames), box)

    def test_v2_boundary_headers_and_crc(self):
        for size, count, first, last in (
                (34, 8, "afff0022dec30201", "afff072021000000"),
                (255, 52, "afff00ff096d0201", "afff33fcfdfe0000"),
                (256, 52, "cffc000100e2d902", "cffc33fbfcfdfeff"),
                (267, 55, "cffc00010b2d4b02", "cffc360a00000000")):
            data = bytes([2]) + bytes(i % 256 for i in range(1, size))
            box = base64.urlsafe_b64encode(data).decode().rstrip("=")
            frames = m.encode("A", box, 4095)
            self.assertEqual((len(frames), frames[0].hex(), frames[-1].hex()), (count, first, last))
            self.assertEqual(m.decode(frames), box)
            if size > 255:
                self.assertEqual(frames, m.encode("A", box, 1023))
        for frame, byte in ((0, 3), (0, 4), (0, 5), (0, 7), (5, 1), (25, 2), (50, 6), (-1, 7)):
            damaged = [bytearray(f) for f in frames]
            damaged[frame][byte] ^= 1
            self.assertRaises(ValueError, m.decode, damaged)

    @unittest.skipUnless(shutil.which("node"), "JS interoperability requires Node.js")
    def test_exact_js_parity_all_lengths_both_envelope_versions_and_sides(self):
        # Compare every byte from the actual JavaScript encoder in one offline process.
        js = """
            import { encode, hex } from './loraphone/wire.js';
            for (const [v, min, max] of [[1,30,189],[2,34,267]]) {
              for (let n = min; n <= max; ++n) {
                const data = Uint8Array.from({length: n}, (_,i) => i ? i & 255 : v);
                for (const side of ['A','B'])
                  console.log(encode(side, data, 0xabc).map(hex).join(''));
              }
            }
        """
        lines = subprocess.check_output(["node", "--input-type=module", "-e", js], text=True,
                                        cwd=Path(__file__).resolve().parents[1], timeout=15).splitlines()
        self.assertEqual(len(lines), 788)
        outputs = iter(lines)
        for version, sizes in ((1, range(30, 190)), (2, range(34, 268))):
            for size in sizes:
                data = bytes([version]) + bytes(i % 256 for i in range(1, size))
                box = base64.urlsafe_b64encode(data).decode().rstrip("=")
                for side in ("A", "B"):
                    python_frames = m.encode(side, box, 0xabc)
                    js_bytes = bytes.fromhex(next(outputs))
                    self.assertEqual(b"".join(python_frames), js_bytes, (version, size, side))
                    self.assertEqual(m.decode([js_bytes[i:i+8] for i in range(0, len(js_bytes), 8)]), box)

    def test_format_version_bounds_and_canonical_base64url(self):
        for bad in (None, b"abc", 1, "", envelope(29), envelope(190), "A" * 40,
                    envelope(33, version=2), envelope(268, version=2), envelope(40, version=3),
                    envelope() + "=", "A" * 41, envelope(31)[:-1] + "B", "!" * 40):
            self.assertRaises(ValueError, m.box_bytes, bad)
        for side, number in (("C", 1), ("a", 0), ("A", -1), ("B", 4096)):
            self.assertRaises(ValueError, m.encode, side, envelope(), number)

    def test_crc_padding_length_and_sequence_errors(self):
        parts = m.encode("A", envelope(), 12)
        for invalid in ([], parts[:-1], parts + [parts[0]], parts[::-1],
                        [parts[0][:-1], *parts[1:]], [parts[0], *parts[2:]]):
            self.assertRaises(ValueError, m.decode, invalid)
        # Address, transfer, index, size, CRC, data and padding.
        for frame, offset in ((0, 0), (2, 1), (3, 2), (0, 3), (0, 4), (4, 6), (-1, 7)):
            changed = parts.copy()
            p = bytearray(changed[frame])
            p[offset] ^= 0x80
            changed[frame] = bytes(p)
            self.assertRaises(ValueError, m.decode, changed)


class PairTest(unittest.TestCase):
    def setUp(self):
        self.entered, self.closed = [], []

        @contextmanager
        def board(path):
            self.entered.append(path)
            try:
                yield path
            finally:
                self.closed.append(path)

        def device(path, vid=0x303A, pid=0x1001):
            return SimpleNamespace(device=path, vid=vid, pid=pid)

        self.devices = [device("b"), device("other", 0), device("a")]
        self.ports = patch.object(m.list_ports, "comports", return_value=self.devices)
        self.radio = Mock()
        self.clock = Mock(return_value=20.0)
        self.timers = Mock(side_effect=lambda *args: Mock())
        for mock in (self.ports, patch.object(m.peer, "board", board), patch.object(m.time, "sleep"),
                     patch.object(m.time, "monotonic", self.clock), patch.object(m.threading, "Timer", self.timers),
                     patch.object(m.peer, "listen", self.radio.listen), patch.object(m.peer, "send", self.radio.send),
                     patch.object(m.peer, "receive", self.radio.receive)):
            mock.start()
            self.addCleanup(mock.stop)
        self.pair = m.BoardPair()
        self.addCleanup(self.pair.close)
        self.data = b"12345678"

    def test_discovery_is_unambiguous_and_preserves_assigned_sides(self):
        self.devices.append(SimpleNamespace(device="c", vid=0x303A, pid=0x1001))
        self.assertEqual(self.pair.available(), [False, False])
        self.assertRaises(OSError, self.pair.transmit, "A", [self.data])
        self.assertEqual(self.entered, [])
        self.devices.pop()
        self.assertEqual(self.pair.available(), [True, True])
        self.assertEqual(self.pair.paths, ["a", "b"])
        self.devices.pop()
        self.assertEqual(self.pair.available(), [False, True])

    def test_limits_and_busy_reject_before_opening_a_port(self):
        for side, frames in (("C", [self.data]), ("A", []), ("B", [self.data] * 56), ("A", [b"x"])):
            self.assertRaises(ValueError, self.pair.transmit, side, frames)
        with self.pair.lock:
            self.assertRaises(m.RadioBusy, self.pair.transmit, "B", [self.data])
        self.assertEqual(self.entered, [])
        self.timers.assert_not_called()

    def test_retry_direction_reuse_progress_and_idle_expiry(self):
        progress = Mock()
        self.radio.receive.side_effect = [None, b"mismatch", self.data, self.data]
        self.assertEqual(self.pair.transmit("B", [self.data], progress), [self.data])
        self.assertEqual(self.radio.mock_calls, [
            call.listen("a", 378, False), call.send("b", self.data, 32, False), call.receive("a", 378),
            call.listen("a", 442, False), call.send("b", self.data, 48, False), call.receive("a", 442),
            call.listen("a", 442, False), call.send("b", self.data, 48, False), call.receive("a", 442)])
        progress.assert_called_once_with(1)
        first_timer = self.pair.timer
        self.pair.transmit("A", [self.data])
        self.radio.send.assert_called_with("a", self.data, 32, False)
        first_timer.cancel.assert_called_once()
        self.assertEqual(self.entered, ["a", "b"])
        delay, expire = self.timers.call_args.args
        self.assertEqual(delay, 3)
        expire()
        self.assertEqual(self.closed, [])
        self.clock.return_value += delay
        expire()
        self.assertEqual(self.closed, ["b", "a"])

    def test_failed_transfer_closes_ports_and_releases_lock(self):
        self.radio.receive.return_value = None
        self.assertRaises(RuntimeError, self.pair.transmit, "A", [self.data])
        self.assertEqual(self.radio.send.call_count, 3)
        self.assertEqual(self.closed, ["b", "a"])
        self.assertFalse(self.pair.lock.locked())
        self.radio.listen.side_effect = OSError("disconnected")
        self.assertRaises(OSError, self.pair.transmit, "B", [self.data])
        self.assertEqual(self.closed, ["b", "a", "b", "a"])
        self.assertFalse(self.pair.lock.locked())


class MailboxTest(unittest.TestCase):
    def setUp(self):
        self.pair = Mock(lock=threading.Lock())
        self.pair.available.return_value = [True, True]
        self.box = m.Mailbox(self.pair)
        worker = patch.object(m.threading, "Thread")
        self.worker = worker.start()
        self.addCleanup(worker.stop)

    def finish(self):
        # Run only after post() has released its lock, without a real thread.
        job = self.worker.call_args.kwargs
        job["target"](*job["args"])

    def test_pending_delivery_progress_and_replay(self):
        def loopback(side, frames, progress):
            self.assertEqual(side, "B")
            for n in range(1, len(frames) + 1):
                progress(n)
                self.assertEqual(self.box.after(0)[0]["progress"], n)
            return frames

        self.pair.transmit.side_effect = loopback
        posted = self.box.post("B", envelope(267, version=2))
        self.assertEqual((posted["to"], posted["parts"], posted["status"]), ("A", 55, "sending"))
        self.assertTrue(self.box.status()["busy"])
        self.assertRaises(m.RadioBusy, self.box.post, "A", envelope())
        posted["status"] = "discard"
        self.assertEqual(self.box.after(0)[0]["status"], "sending")
        self.finish()
        self.assertFalse(self.box.status()["busy"])
        result, = self.box.after(0)
        self.assertEqual((result["status"], result["progress"]), ("delivered", 55))
        self.assertEqual(set(result), {"id", "from", "to", "box", "status", "createdAt", "parts", "progress"})
        self.assertRaises(ValueError, self.box.post, "A", envelope(267, version=2))
        self.assertEqual(self.worker.call_count, 1)

    def test_failed_confirmation_is_generic_and_releases_busy_state(self):
        for i, reply in enumerate(([], OSError("private port"), RuntimeError("private details"),
                                   ValueError("private message"))):
            self.pair.transmit.side_effect = [reply]
            posted = self.box.post("A", envelope(fill=i))
            self.finish()
            record, = self.box.after(posted["id"] - 1)
            self.assertEqual(record["status"], "failed")
            self.assertNotIn("private", record["error"])
            self.assertFalse(self.box.status()["busy"])

    def test_disconnected_or_occupied_pair_creates_no_record(self):
        self.pair.available.return_value = [True, False]
        self.assertFalse(self.box.status()["connected"])
        self.assertRaises(OSError, self.box.post, "A", envelope())
        self.pair.available.return_value = [True, True]
        with self.pair.lock:
            self.assertTrue(self.box.status()["busy"])
            self.assertRaises(m.RadioBusy, self.box.post, "A", envelope())
        self.assertEqual(self.box.after(0), [])
        self.worker.assert_not_called()

    def test_history_window_and_cursor(self):
        self.pair.transmit.side_effect = lambda side, frames, progress: frames
        for i in range(52):
            self.box.post("A", envelope(fill=i))
            self.finish()
        self.assertEqual([r["id"] for r in self.box.after(0)], list(range(3, 53)))
        last, = self.box.after(51)
        last["from"] = "B"
        self.assertEqual(self.box.after(51)[0]["from"], "A")
        self.assertEqual(self.box.after(52), [])


if __name__ == "__main__":
    unittest.main()
