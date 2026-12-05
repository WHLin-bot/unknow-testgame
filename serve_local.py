"""Serve the existing offline game on IPv4 loopback and open it in a browser."""

import argparse
import errno
from functools import partial
from hashlib import sha256
from http.client import HTTPConnection, HTTPException
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import socket
import sys
from threading import Thread
import webbrowser


HOST = "127.0.0.1"
DEFAULT_PORT = 8765
GAME_ROOT = Path(__file__).resolve().parent / "ro-survivors-frontend-2026-12-02"
HEALTH_PATH = "/__offline__/health"
SERVER_ID = ("ro-survivors-offline-v1:" + sha256(str(GAME_ROOT).encode("utf-8")).hexdigest()).encode("ascii")
CSP = (
    "default-src 'self'; "
    "connect-src 'self'; "
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; "
    "style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data: blob:; "
    "font-src 'self' data:; "
    "media-src 'self' data: blob:; "
    "worker-src 'self' blob:; "
    "form-action 'self'; "
    "object-src 'none'; "
    "base-uri 'self'"
)


class OfflineServer(ThreadingHTTPServer):
    request_queue_size = 128

    def handle_error(self, request, client_address):
        # Browsers can cancel queued asset requests during a reload.
        if not isinstance(sys.exc_info()[1], (BrokenPipeError, ConnectionResetError)):
            super().handle_error(request, client_address)


class OfflineHandler(SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def setup(self):
        self.request.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        super().setup()

    def parse_request(self):
        if not super().parse_request():
            return False
        if self.headers.get("Host") != f"{HOST}:{self.server.server_port}":
            self.send_error(403)
            return False
        return True

    def end_headers(self):
        self.send_header("Content-Security-Policy", CSP)
        self.send_header("X-DNS-Prefetch-Control", "off")
        self.send_header("Referrer-Policy", "no-referrer")
        super().end_headers()

    def do_GET(self):
        if self.path != HEALTH_PATH:
            return super().do_GET()
        self.send_response(200)
        self.send_header("Content-Type", "text/plain")
        self.send_header("Content-Length", str(len(SERVER_ID)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(SERVER_ID)

    def log_request(self, code="-", size="-"):
        if str(code).startswith(("4", "5")):
            super().log_request(code, size)


def is_running_here(port):
    connection = HTTPConnection(HOST, port, timeout=1)
    try:
        connection.request("GET", HEALTH_PATH)
        with connection.getresponse() as response:
            return response.status == 200 and response.read(len(SERVER_ID) + 1) == SERVER_ID
    except (OSError, HTTPException):
        return False
    finally:
        connection.close()


def main():
    parser = argparse.ArgumentParser(description="啟動 RO Survivors 本機單機版")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help="本機連接埠，預設為 8765")
    parser.add_argument("--no-browser", action="store_true", help="只啟動伺服器")
    args = parser.parse_args()
    if not 0 <= args.port <= 65535:
        parser.error("連接埠必須介於 0 和 65535 之間")
    required = ("index.html", "assets/manifest.json", "status.json")
    if any(not (GAME_ROOT / path).is_file() for path in required):
        parser.exit(1, "遊戲檔案不完整，請確認此 Git 專案已完整下載。\n")

    handler = partial(OfflineHandler, directory=str(GAME_ROOT))
    try:
        server = OfflineServer((HOST, args.port), handler)
    except OSError as error:
        url = f"http://{HOST}:{args.port}/"
        if error.errno == errno.EADDRINUSE and is_running_here(args.port):
            print(f"單機版已在執行 {url}", flush=True)
            if not args.no_browser:
                webbrowser.open(url)
            return
        if error.errno == errno.EADDRINUSE:
            parser.exit(1, f"連接埠 {args.port} 已被占用。請用 --port 指定其他連接埠。\n")
        parser.exit(1, f"本機伺服器無法啟動（{error}）。\n")

    with server:
        url = f"http://{HOST}:{server.server_port}/"
        print(f"單機版已啟動 {url}", flush=True)
        print("按 Ctrl+C 停止伺服器。", flush=True)
        if not args.no_browser:
            Thread(target=webbrowser.open, args=(url,), daemon=True).start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
