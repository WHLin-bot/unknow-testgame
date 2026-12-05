"""Serve the existing offline game on IPv4 loopback and open it in a browser."""

import argparse
import errno
from functools import partial
from hashlib import sha256
from http.client import HTTPConnection, HTTPException
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import socket
import sys
import tempfile
from threading import Lock, Thread
import time
import webbrowser


HOST = "127.0.0.1"
DEFAULT_PORT = 8765
GAME_ROOT = Path(__file__).resolve().parent / "ro-survivors-frontend-2026-12-02"
HEALTH_PATH = "/__offline__/health"
SAVE_BALANCE_PATH = "/__offline__/save-balance"
RESET_BALANCE_PATH = "/__offline__/reset-balance"
MAIN_BUNDLE_PATH = GAME_ROOT / "build" / "soul_linker-JI7_ZzFw.js"
SW_PATH = GAME_ROOT / "sw.js"
BALANCE_BLOCK_RE = re.compile(r"/\*RO_BALANCE_START\*/.*?/\*RO_BALANCE_END\*/", re.DOTALL)
SW_SHELL_RE = re.compile(r"(const\s+SHELL\s*=\s*['\"])([^'\"]+)(['\"])")
KEY_RE = re.compile(r"^[a-z0-9_]{1,64}$")
WRITE_LOCK = Lock()
DEFAULT_BALANCE_CFG = {
    "global": {
        "dmgMult": 1,
        "cdMult": 1,
        "areaMult": 1,
        "castMult": 1,
        "durMult": 1,
        "hpMult": 1,
        "speedMult": 1,
    },
    "jobs": {},
    "skills": {},
}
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


def _clamp_float(val, lo, hi, default):
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        return default
    if val != val:  # NaN check
        return default
    return round(max(lo, min(hi, float(val))), 4)


def _sanitize_balance_cfg(raw):
    if not isinstance(raw, dict):
        raise ValueError("Payload must be a JSON object")

    g_in = raw.get("global") if isinstance(raw.get("global"), dict) else {}
    g_out = {
        "dmgMult": _clamp_float(g_in.get("dmgMult", 1), 0.05, 100.0, 1),
        "cdMult": _clamp_float(g_in.get("cdMult", 1), 0.05, 20.0, 1),
        "areaMult": _clamp_float(g_in.get("areaMult", 1), 0.1, 20.0, 1),
        "castMult": _clamp_float(g_in.get("castMult", 1), 0.0, 20.0, 1),
        "durMult": _clamp_float(g_in.get("durMult", 1), 0.1, 20.0, 1),
        "hpMult": _clamp_float(g_in.get("hpMult", 1), 0.05, 100.0, 1),
        "speedMult": _clamp_float(g_in.get("speedMult", 1), 0.1, 10.0, 1),
    }

    j_in = raw.get("jobs") if isinstance(raw.get("jobs"), dict) else {}
    j_out = {}
    for k, v in j_in.items():
        if not isinstance(k, str) or not KEY_RE.match(k) or not isinstance(v, dict):
            continue
        item = {}
        if "hp" in v and not isinstance(v["hp"], bool) and isinstance(v["hp"], (int, float)):
            item["hp"] = int(round(max(1.0, min(999999.0, float(v["hp"])))))
        if "speed" in v and not isinstance(v["speed"], bool) and isinstance(v["speed"], (int, float)):
            item["speed"] = int(round(max(10.0, min(2000.0, float(v["speed"])))))
        if "armor" in v and not isinstance(v["armor"], bool) and isinstance(v["armor"], (int, float)):
            item["armor"] = round(max(-999.0, min(9999.0, float(v["armor"]))), 2)
        if item:
            j_out[k] = item

    s_in = raw.get("skills") if isinstance(raw.get("skills"), dict) else {}
    s_out = {}
    for k, v in s_in.items():
        if not isinstance(k, str) or not KEY_RE.match(k) or not isinstance(v, dict):
            continue
        item = {}
        for field, lo, hi in (
            ("dmgMult", 0.05, 100.0),
            ("cdMult", 0.05, 20.0),
            ("areaMult", 0.1, 20.0),
            ("castMult", 0.0, 20.0),
            ("durMult", 0.1, 20.0),
        ):
            if field in v:
                val = _clamp_float(v[field], lo, hi, 1.0)
                if abs(val - 1.0) > 1e-4:
                    item[field] = val
        if "countAdd" in v and not isinstance(v["countAdd"], bool) and isinstance(v["countAdd"], (int, float)):
            cnt = int(round(max(-10.0, min(50.0, float(v["countAdd"])))))
            if cnt != 0:
                item["countAdd"] = cnt
        if item:
            s_out[k] = item

    return {"global": g_out, "jobs": j_out, "skills": s_out}


def _atomic_write_text(path: Path, text: str):
    fd, tmp_name = tempfile.mkstemp(prefix=".tmp_", suffix=path.suffix, dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)
        os.replace(tmp_name, path)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def save_balance_to_files(raw_cfg):
    cfg = _sanitize_balance_cfg(raw_cfg)
    cfg_json = json.dumps(cfg, ensure_ascii=False, separators=(",", ":"))
    replacement = f"/*RO_BALANCE_START*/const RO_BALANCE_CFG={cfg_json};/*RO_BALANCE_END*/"

    with WRITE_LOCK:
        bundle_text = MAIN_BUNDLE_PATH.read_text(encoding="utf-8")
        matches = BALANCE_BLOCK_RE.findall(bundle_text)
        if len(matches) != 1:
            raise RuntimeError(f"Expected 1 RO_BALANCE block in {MAIN_BUNDLE_PATH.name}, found {len(matches)}")
        new_bundle_text = BALANCE_BLOCK_RE.sub(lambda _m: replacement, bundle_text, count=1)
        _atomic_write_text(MAIN_BUNDLE_PATH, new_bundle_text)

        new_shell = None
        if SW_PATH.exists():
            sw_text = SW_PATH.read_text(encoding="utf-8")
            ts_tag = f"ro-shell-a92db158671c-bal{int(time.time())}"
            new_sw_text, count = SW_SHELL_RE.subn(rf"\g<1>{ts_tag}\g<3>", sw_text, count=1)
            if count == 1:
                _atomic_write_text(SW_PATH, new_sw_text)
                new_shell = ts_tag

    return cfg, new_shell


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
        req_path = self.path.split("?", 1)[0]
        if req_path != HEALTH_PATH and (req_path == "/" or req_path.endswith((".html", ".js"))):
            self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _send_json(self, status_code, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path != HEALTH_PATH:
            return super().do_GET()
        self.send_response(200)
        self.send_header("Content-Type", "text/plain")
        self.send_header("Content-Length", str(len(SERVER_ID)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(SERVER_ID)

    def do_POST(self):
        req_path = self.path.split("?", 1)[0]
        if req_path not in (SAVE_BALANCE_PATH, RESET_BALANCE_PATH):
            self._send_json(404, {"ok": False, "error": "Unknown endpoint"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self._send_json(400, {"ok": False, "error": "Invalid Content-Length"})
            return
        if length < 0 or length > 512 * 1024:
            self._send_json(413, {"ok": False, "error": "Payload too large"})
            return
        raw_bytes = self.rfile.read(length) if length > 0 else b"{}"
        try:
            payload = DEFAULT_BALANCE_CFG if req_path == RESET_BALANCE_PATH else json.loads(raw_bytes.decode("utf-8"))
            cfg, new_shell = save_balance_to_files(payload)
            self._send_json(200, {"ok": True, "cfg": cfg, "shell": new_shell, "savedAt": int(time.time())})
        except Exception as exc:
            self._send_json(400, {"ok": False, "error": str(exc)})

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
