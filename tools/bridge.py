"""Serve LoRaPhone on one trusted interface. Only encrypted envelopes reach the bridge."""
import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from ipaddress import ip_address
import json
import mimetypes
from pathlib import Path
import secrets
import sys
from urllib.parse import urlsplit, parse_qs

from tools.messages import BoardPair, Mailbox, RadioBusy
from tools.peer import ports

ROOT = Path(__file__).resolve().parents[1] / "loraphone"
ASSETS = frozenset(("index.html style.css app.js link.js setup.js history.js qr.js room.js portable.js direct.js serial.js wire.js "
                    "devices.html devices.js devices.css device-crypto.js device-api.js "
                    "sw.js manifest.webmanifest icon-192.png icon-512.png mark.svg "
                    "flash.html flash.css flash-bundle.js firmware/esp_sdr.bin "
                    "firmware/partition-table.bin firmware/bootloader.bin").split())


class AccessError(Exception):
    pass


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass  # No access log, addresses, session tokens or message bodies.

    def setup(self):
        super().setup()
        self.connection.settimeout(6)

    def send(self, status, data, content="application/json; charset=utf-8"):
        if not isinstance(data, bytes):
            data = json.dumps(data, separators=(",", ":")).encode()
        self.send_response(status)
        self.send_header("Content-Type", content)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Content-Security-Policy", "default-src 'self'; connect-src 'self'; "
                         "img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'")
        self.end_headers()
        self.wfile.write(data)

    def file(self, root, path, allowed):
        if path not in allowed or not (root / path).is_file():
            return self.send(404, {"error": "No disponible"})
        mime = mimetypes.guess_type(path)[0] or "application/octet-stream"
        if path.endswith(".js"):
            mime = "text/javascript"
        return self.send(200, (root / path).read_bytes(), mime)

    def body(self, keys):
        size = int(self.headers.get("Content-Length", "0"))
        if self.headers.get_content_type() != "application/json" or not 1 <= size <= 2048:
            raise ValueError("Use a short JSON body")
        parsed = json.loads(self.rfile.read(size))
        if not isinstance(parsed, dict) or set(parsed) != set(keys):
            raise ValueError("Unexpected fields")
        return parsed

    def handle_request(self):
        if self.headers.get("Host") not in self.server.hosts:
            raise AccessError
        origin = self.headers.get("Origin")
        if origin is not None and origin != "http://" + self.headers["Host"]:
            raise AccessError
        url = urlsplit(self.path)
        path = url.path
        if path.startswith("/api/"):
            if not secrets.compare_digest(self.headers.get("Authorization", "").encode(),
                                          ("Bearer " + self.server.token).encode()):
                raise AccessError
        box = self.server.mailbox
        if self.command == "GET" and path == "/api/status":
            return self.send(200, box.status())
        if path == "/api/messages":
            if self.command == "GET":
                after = int(parse_qs(url.query).get("after", ["0"])[0])
                return self.send(200, {"messages": box.after(after)})
            data = self.body(("from", "box"))
            return self.send(202, {"message": box.post(data["from"], data["box"])})
        if self.server.extension and self.server.extension.route(self, path):
            return
        if self.command == "GET":
            return self.file(ROOT, path[1:] or "index.html", ASSETS)
        return self.send(404, {"error": "Ruta desconocida"})

    def do_GET(self):
        try:
            self.handle_request()
        except AccessError:
            self.send(403, {"error": "Abrí el enlace que muestra el puente."})
        except (ValueError, TypeError):
            self.send(400, {"error": "Solicitud inválida."})
        except RadioBusy:
            self.send(409, {"error": "La radio está ocupada."})
        except (BrokenPipeError, ConnectionResetError):
            pass
        except (RuntimeError, OSError):
            self.send(503, {"error": "Revisá las placas y los puertos."})

    do_POST = do_GET


def make_server(bind="127.0.0.1", port=8766, paths=None, extension=None, token=None):
    address = ip_address(bind)
    if address.version != 4 or address.is_unspecified or address.is_multicast or not address.is_private:
        raise ValueError("Choose a loopback address or a private network interface")
    server = ThreadingHTTPServer((bind, port), Handler)
    server.hosts = {f"{bind}:{server.server_port}"}
    if address.is_loopback:
        server.hosts.add(f"localhost:{server.server_port}")
    server.token = token or secrets.token_urlsafe(24)
    server.mailbox = Mailbox(BoardPair(paths))
    server.extension = extension
    return server


def main(argv=None, extension=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bind", default="127.0.0.1", help="private IPv4 address of this computer")
    parser.add_argument("--http-port", type=int, default=8766)
    parser.add_argument("--port", action="append", help="one USB path per board, repeat twice")
    args = parser.parse_args(argv)
    try:
        server = make_server(args.bind, args.http_port, ports(args.port, 2) if args.port else None, extension)
    except (OSError, ValueError) as error:
        parser.error(str(error))
    link = f"http://{args.bind}:{server.server_port}/"
    print("LoRaPhone", link + "#token=" + server.token, flush=True)
    if extension:
        print("Banco", link + "bench/#token=" + server.token, flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        server.mailbox.pair.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
