"""LoRaPhone frames, a bounded two-port radio session and a volatile message log."""
import base64
import binascii
import re
from contextlib import ExitStack
from datetime import datetime, timezone
import secrets
import threading
import time

from serial.tools import list_ports
from tools import peer

# V1 contains raw UTF-8. V2 contains a two-field meshtastic.Data protobuf.
# This bridge handles opaque boxes only. It has no access to the room key.
MIN_BOX = 1 + 12 + 1 + 16
MAX_BOX = 1 + 12 + 5 + 233 + 16
MAX_PARTS = (MAX_BOX + 4 + 4) // 5
MAX_MESSAGES = 50
PORT_IDS = (0x303A, 0x1001)


def _valid_size(version, size):
    return (version == 1 and MIN_BOX <= size <= 189) or (version == 2 and 34 <= size <= MAX_BOX)


def box_bytes(box):
    """Version, IV and authenticated ciphertext. No room key reaches the bridge."""
    if not isinstance(box, str) or not re.fullmatch(r"[A-Za-z0-9_-]{40,356}", box):
        raise ValueError("Invalid encrypted envelope")
    data = base64.urlsafe_b64decode(box + "=" * (-len(box) % 4))
    if not _valid_size(data[0], len(data)) or base64.urlsafe_b64encode(data).decode().rstrip("=") != box:
        raise ValueError("Invalid encrypted envelope")
    return data


def encode(side, box, number):
    """Match wire.js exactly. A/B use 12 ID bits and 8 index bits, C/D use 10 of each."""
    if side not in ("A", "B") or type(number) is not int or not 0 <= number < 4096:
        raise ValueError("Invalid address")
    data = box_bytes(box)
    extended = len(data) > 255
    tag = (0xA if side == "A" else 0xB) + (2 if extended else 0)
    key = (tag << 20) | ((number & 1023) << 10 if extended else number << 8)
    crc = binascii.crc_hqx(data, 0xFFFF)
    blob = len(data).to_bytes(2 if extended else 1, "big") + crc.to_bytes(2, "big") + data
    return [(key | (i // 5)).to_bytes(3, "big") + blob[i:i + 5].ljust(5, b"\0")
            for i in range(0, len(blob), 5)]


def decode(frames):
    if not 1 <= len(frames) <= MAX_PARTS or any(len(p) != 8 for p in frames):
        raise ValueError("Bad packet size")
    tag = frames[0][0] >> 4
    if tag not in (0xA, 0xB, 0xC, 0xD):
        raise ValueError("Invalid address")
    extended = tag >= 0xC
    mask = 1023 if extended else 255
    key = int.from_bytes(frames[0][:3], "big") & ~mask
    if any(int.from_bytes(p[:3], "big") != (key | i) for i, p in enumerate(frames)):
        raise ValueError("Missing or out-of-order packet")
    data = b"".join(p[3:] for p in frames)
    offset = 4 if extended else 3
    size = int.from_bytes(data[:offset - 2], "big")
    if (extended != (size > 255) or not _valid_size(data[offset], size)
            or len(frames) != (size + offset + 4) // 5 or any(data[offset + size:])):
        raise ValueError("Bad version, length or padding")
    body = data[offset:offset + size]
    if binascii.crc_hqx(body, 0xFFFF) != int.from_bytes(data[offset - 2:offset], "big"):
        raise ValueError("Invalid message checksum")
    return base64.urlsafe_b64encode(body).decode().rstrip("=")


class RadioBusy(RuntimeError):
    pass


class BoardPair:
    """Keep a pair open for a burst, then let go of the USB ports."""
    def __init__(self, paths=None):
        self.paths = paths
        self.lock = threading.Lock()
        self.stack = None
        self.devices = None
        self.last_use = 0.0
        self.timer = None

    def available(self):
        present = sorted(p.device for p in list_ports.comports() if (p.vid, p.pid) == PORT_IDS)
        if self.paths is None and len(present) == 2:
            self.paths = present
        return [bool(self.paths and p in present) for p in (self.paths or [None, None])]

    def _close(self):
        self.devices = None
        if self.stack:
            try:
                self.stack.close()
            except OSError:
                pass
            finally:
                self.stack = None

    def _expire(self):
        with self.lock:
            if time.monotonic() - self.last_use > 2.5:
                self._close()

    def close(self):
        with self.lock:
            if self.timer:
                self.timer.cancel()
            self._close()

    def transmit(self, side, frames, progress=None):
        if side not in ("A", "B") or not 1 <= len(frames) <= MAX_PARTS or any(len(p) != 8 for p in frames):
            raise ValueError("Invalid radio frame")
        if not self.lock.acquire(blocking=False):
            raise RadioBusy("Radio busy")
        try:
            if not all(self.available()):
                raise OSError("Connect two C3 boards")
            if not self.devices or time.monotonic() - self.last_use > 2.5:
                self._close()
                self.stack = ExitStack()
                self.devices = [self.stack.enter_context(peer.board(p)) for p in peer.ports(self.paths, 2)]
            tx, rx = self.devices if side == "A" else self.devices[::-1]
            result = []
            for data in frames:
                for attempt in range(3):
                    copies = 32 if attempt == 0 else 48
                    ms = copies * 4 + 250
                    peer.listen(rx, ms, False)
                    peer.send(tx, data, copies, False)
                    received = peer.receive(rx, ms)
                    if received == data:
                        result.append(received)
                        if progress:
                            progress(len(result))
                        break
                    time.sleep(.08)
                else:
                    raise RuntimeError("Message not received by the other board")
            return result
        except Exception:
            self._close()
            raise
        finally:
            self.last_use = time.monotonic()
            if self.timer:
                self.timer.cancel()
            self.timer = threading.Timer(3, self._expire)
            self.timer.daemon = True
            self.timer.start()
            self.lock.release()


class Mailbox:
    def __init__(self, pair):
        self.pair = pair
        self.lock = threading.Lock()
        self.history = []
        self.next_id = 1
        self.sending = False

    def status(self):
        present = self.pair.available()
        with self.lock:
            return dict(version=1, connected=all(present), busy=self.sending or self.pair.lock.locked(),
                        boards=[dict(id=side, connected=ok) for side, ok in zip("AB", present)])

    def after(self, number):
        with self.lock:
            return [m.copy() for m in self.history if m["id"] > number]

    def post(self, side, box):
        frames = encode(side, box, secrets.randbelow(4096))
        if not all(self.pair.available()):
            raise OSError("Connect both C3 boards")
        with self.lock:
            if self.sending or self.pair.lock.locked():
                raise RadioBusy("Busy")
            if any(m["box"] == box for m in self.history):
                raise ValueError("Duplicate envelope")
            message = {"id": self.next_id, "from": side, "to": "B" if side == "A" else "A",
                       "box": box, "status": "sending", "createdAt": datetime.now(timezone.utc).isoformat(),
                       "parts": len(frames), "progress": 0}
            self.next_id += 1
            self.history.append(message)
            self.history = self.history[-MAX_MESSAGES:]
            self.sending = True
            threading.Thread(target=self._deliver, args=(message, frames), daemon=True).start()
            return message.copy()

    def _deliver(self, message, frames):
        def progress(n):
            with self.lock:
                message["progress"] = n
        verified = False
        try:
            received = self.pair.transmit(message["from"], frames, progress)
            verified = received == frames and decode(received) == message["box"]
        except (RuntimeError, OSError, ValueError):
            pass
        finally:
            with self.lock:
                message["status"] = "delivered" if verified else "failed"
                if not verified:
                    message["error"] = "No se pudo confirmar la recepción por radio."
                self.sending = False
