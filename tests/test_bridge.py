"""Run the complete HTTP handler on byte buffers. No listener, LAN, boards or workers."""
import base64
from contextlib import redirect_stderr, redirect_stdout
from http.client import HTTPResponse
from io import BytesIO, StringIO
import json
from types import SimpleNamespace
import threading
import unittest
from unittest.mock import Mock, patch

from tools import bridge, messages


HOST = "127.0.0.1:8766"
TOKEN = "synthetic-bridge-token"
PRIVATE = "synthetic-private-text"
BOX = "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0e"
POST = json.dumps({"from": "A", "box": BOX}).encode()


class Buffer:
    """Only the socket methods used by BaseHTTPRequestHandler and HTTPResponse."""
    def __init__(self, data):
        self.source = BytesIO(data)
        self.sent = BytesIO()

    def settimeout(self, timeout):
        self.timeout = timeout

    def makefile(self, *args):
        return self.source

    def sendall(self, data):
        self.sent.write(data)


class HandlerTest(unittest.TestCase):
    def setUp(self):
        with patch.object(bridge, "ThreadingHTTPServer", return_value=SimpleNamespace(server_port=8766)):
            self.server = bridge.make_server(token=TOKEN)
        self.pair = Mock(lock=threading.Lock())
        self.pair.available.return_value = [True, True]
        self.server.mailbox.pair = self.pair
        background = patch.object(messages.threading, "Thread")
        self.worker = background.start()
        self.addCleanup(background.stop)

    def request(self, path, status, *, body=None, host=HOST, origin=None, authorization="Bearer " + TOKEN,
                content_type="application/json", length=None):
        method = "GET" if body is None else "POST"
        headers = {"Host": host, "Origin": origin, "Authorization": authorization}
        if body is not None:
            headers["Content-Length"] = len(body) if length is None else length
            headers["Content-Type"] = content_type
        request = f"{method} {path} HTTP/1.1\r\n"
        request += "".join(f"{k}: {v}\r\n" for k, v in headers.items() if v is not None)
        client = Buffer((request + "\r\n").encode() + (body or b""))
        logs = StringIO()
        with redirect_stdout(logs), redirect_stderr(logs):
            bridge.Handler(client, ("127.0.0.1", 12345), self.server)
        self.assertEqual(client.timeout, 6)
        self.assertEqual(logs.getvalue(), "")
        raw = client.sent.getvalue()
        for secret in (TOKEN, PRIVATE):
            self.assertNotIn(secret.encode(), raw)
        if status >= 400:
            self.assertNotIn(BOX.encode(), raw)
        response = HTTPResponse(Buffer(raw))
        response.begin()
        self.assertEqual(response.status, status)
        data = response.read()
        self.assertEqual(int(response.headers["Content-Length"]), len(data))
        self.assertEqual(response.headers["Cache-Control"], "no-store")
        self.assertEqual(response.headers["Referrer-Policy"], "no-referrer")
        self.assertEqual(response.headers["X-Content-Type-Options"], "nosniff")
        self.assertEqual(response.headers["X-Frame-Options"], "DENY")
        self.assertIn("frame-ancestors 'none'", response.headers["Content-Security-Policy"])
        if response.headers.get_content_type() == "application/json":
            return json.loads(data)
        return data

    def test_only_selected_host_and_matching_origin(self):
        state = self.request("/api/status", 200, origin="http://" + HOST)
        self.assertEqual(state, {"version": 1, "busy": False, "connected": True,
                                 "boards": [{"id": "A", "connected": True}, {"id": "B", "connected": True}]})
        self.request("/api/status", 200, host="localhost:8766")
        for host in (None, "localhost", "localhost:8888", "example.invalid:8766"):
            self.request("/", 403, host=host)
        for origin in ("null", "https://" + HOST, "http://localhost:8766", "http://example.invalid"):
            self.request("/api/messages", 403, body=POST, origin=origin)
        self.worker.assert_not_called()

    def test_api_requires_exact_bearer_token_in_header(self):
        for auth in (None, TOKEN, "Token " + TOKEN, "Bearer wrong", "Bearer " + TOKEN + "x"):
            self.request("/api/status", 403, authorization=auth)
            self.request("/api/messages", 403, authorization=auth, body=POST)
        self.request("/api/messages?token=" + TOKEN, 403, authorization=None)
        self.request("/api/messages?after=0", 403, authorization=None)
        self.pair.available.assert_not_called()
        self.worker.assert_not_called()

    def test_static_assets_and_unknown_paths(self):
        for asset in ("", "app.js", "wire.js", "icon-192.png", "manifest.webmanifest"):
            data = self.request("/" + asset, 200, authorization=None)
            self.assertEqual(data, (bridge.ROOT / (asset or "index.html")).read_bytes())
        for path in ("/README.md", "/package.json", "/firmware/SHA256SUMS",
                     "/tools/messages.py", "/tests/link.test.js", "/api/unknown"):
            self.request(path, 404)
        self.request("/app.js", 404, body=POST)
        self.request("/api/status", 404, body=POST)

    def test_only_short_json_envelopes_are_accepted(self):
        for body in (b"", b"{", b"[]", b"{}", b"null", POST.ljust(2049),
                     json.dumps({"from": "A", "text": PRIVATE}).encode(),
                     json.dumps({"from": "A", "box": BOX, "key": PRIVATE}).encode(),
                     json.dumps({"from": "A", "box": PRIVATE}).encode(),
                     json.dumps({"from": "C", "box": BOX}).encode()):
            self.request("/api/messages", 400, body=body)
        self.request("/api/messages", 400, body=POST, content_type="text/plain")
        for length in ("x", -1, 0, 2049):
            self.request("/api/messages", 400, body=POST, length=length)
        self.request("/api/messages?after=invalid", 400)
        self.assertEqual(self.server.mailbox.after(0), [])
        self.worker.assert_not_called()

    def test_queued_delivered_busy_and_duplicate_envelopes(self):
        self.pair.transmit.side_effect = lambda side, frames, progress: frames
        accepted = self.request("/api/messages", 202, body=POST.ljust(2048))["message"]
        self.assertEqual((accepted["id"], accepted["status"], accepted["box"]), (1, "sending", BOX))
        self.assertNotIn("text", accepted)
        self.assertTrue(self.request("/api/status", 200)["busy"])
        self.request("/api/messages", 409, body=POST)
        job = self.worker.call_args.kwargs
        job["target"](*job["args"])
        self.request("/api/messages", 400, body=POST)
        self.worker.assert_called_once()
        record, = self.request("/api/messages?after=0", 200)["messages"]
        self.assertEqual(record, {**accepted, "status": "delivered"})
        self.assertEqual(self.request("/api/messages?after=1", 200), {"messages": []})

    def test_v2_maximum_envelope_uses_the_existing_http_budget(self):
        box = base64.urlsafe_b64encode(bytes([2]) + bytes(266)).decode().rstrip("=")
        body = json.dumps({"from": "B", "box": box}).encode()
        self.assertEqual(len(box), 356)
        self.assertLess(len(body), 2048)
        message = self.request("/api/messages", 202, body=body)["message"]
        self.assertEqual((message["box"], message["parts"], message["to"]), (box, 55, "A"))
        self.assertNotIn("text", message)

    def test_board_failures_hide_exception_details(self):
        self.pair.available.return_value = [False, True]
        self.request("/api/messages", 503, body=POST)
        self.worker.assert_not_called()
        for failure in (RuntimeError(PRIVATE), OSError(PRIVATE)):
            self.pair.available.side_effect = failure
            error = self.request("/api/status", 503)
            self.assertEqual(set(error), {"error"})


class ServerTest(unittest.TestCase):
    @patch.object(bridge, "ThreadingHTTPServer")
    def test_binding_and_session_defaults_without_sockets(self, factory):
        for invalid in ("0.0.0.0", "224.0.0.1", "8.8.8.8", "::1", "localhost"):
            self.assertRaises(ValueError, bridge.make_server, invalid)
        factory.assert_not_called()
        factory.return_value = SimpleNamespace(server_port=8766)
        with patch.object(bridge.secrets, "token_urlsafe", return_value=TOKEN) as generate:
            server = bridge.make_server()
        generate.assert_called_once_with(24)
        self.assertEqual(server.token, TOKEN)
        factory.assert_called_once_with(("127.0.0.1", 8766), bridge.Handler)
        self.assertEqual(server.hosts, {HOST, "localhost:8766"})
        private = bridge.make_server("192.168.1.100", token=TOKEN)
        self.assertEqual(private.hosts, {"192.168.1.100:8766"})


if __name__ == "__main__":
    unittest.main()
