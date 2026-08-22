#!/usr/bin/env bash
# Live-view + remote control for prime-desktop on headless machines.
# Usage: scripts/live-view.sh [port]   (default port: 8090, control: 8091)
# Open the printed URL in any browser: click, scroll, and type into the app.
set -e
PORT="${1:-8090}"

# kill stale instances (old apps hold ports 8090/8091 with expired tokens)
pkill -9 -f "dist/electron ." 2>/dev/null || true
pkill -9 -f pd-live-server 2>/dev/null || true
pkill -9 -f pd-frame-bridge 2>/dev/null || true
sleep 1
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TEMPLATE="$ROOT/scripts/live-view.html"
FRAME_PNG=/tmp/prime-desktop-live.png
FRAME_JPG=/tmp/prime-desktop-live.jpg
INPUT_PORT=$((PORT + 1))
TOKEN=$(python3 -c "import secrets; print(secrets.token_hex(16))")
# Set LIVE_VIEW_EVAL=1 to enable the remote eval probe (arbitrary JS in the
# renderer — dev/debug only, leave off for normal use).
EVAL_FLAG=""
if [ "${LIVE_VIEW_EVAL:-0}" = "1" ]; then EVAL_FLAG="PRIME_DESKTOP_ALLOW_EVAL=1"; fi

# 1. app with self-capture + token-gated remote input bridge
env PRIME_DESKTOP_LIVE_CAPTURE="$FRAME_PNG" PRIME_DESKTOP_INPUT_PORT="$INPUT_PORT" \
    PRIME_DESKTOP_INPUT_TOKEN="$TOKEN" $EVAL_FLAG \
    nohup npx electron . > /tmp/prime-desktop-live.log 2>&1 &
echo "app started"

# 2. PNG->JPG bridge
cat > /tmp/pd-frame-bridge.py <<'PY'
import time, subprocess, os
FRAME_PNG = "/tmp/prime-desktop-live.png"
while True:
    try:
        # self-cleanup: if the app stopped updating its frame, exit
        age = time.time() - os.path.getmtime(FRAME_PNG)
        if age > 60:
            print("bridge: frame stale, exiting", flush=True)
            break
        subprocess.run(["python3", "-c",
            "from PIL import Image; Image.open('/tmp/prime-desktop-live.png').convert('RGB')"
            ".save('/tmp/prime-desktop-live.jpg', quality=80)"], timeout=5)
    except FileNotFoundError:
        break
    except Exception:
        pass
    time.sleep(0.8)
PY
nohup python3 /tmp/pd-frame-bridge.py > /dev/null 2>&1 &

# 3. MJPEG + control page server
cat > /tmp/pd-live-server.py <<PY
import http.server, socketserver, threading, os
FRAME = "$FRAME_JPG"
PORT = $PORT
TOKEN = "$TOKEN"
HTML = open("$TEMPLATE", "rb").read().replace(b"__INPUT_TOKEN__", TOKEN.encode())
class H(http.server.BaseHTTPRequestHandler):
    def authorized(self):
        from urllib.parse import urlparse, parse_qs
        q = parse_qs(urlparse(self.path).query)
        return not TOKEN or q.get("t", [""])[0] == TOKEN
    def do_GET(self):
        if self.path.startswith("/frame") or self.path.startswith("/stream"):
            if not self.authorized():
                self.send_response(401); self.end_headers(); return
        if self.path == "/" or self.path.startswith("/?"):
            self.send_response(200); self.send_header("Content-Type", "text/html")
            self.send_header("Content-Length", str(len(HTML))); self.end_headers()
            self.wfile.write(HTML)
        elif self.path.startswith("/frame"):
            try:
                data = open(FRAME, "rb").read()
                self.send_response(200); self.send_header("Content-Type", "image/jpeg")
                self.send_header("Content-Length", str(len(data))); self.end_headers(); self.wfile.write(data)
            except Exception:
                self.send_response(500); self.end_headers()
        elif self.path.startswith("/stream"):
            self.send_response(200)
            self.send_header("Content-Type", "multipart/x-mixed-replace; boundary=frame")
            self.end_headers()
            try:
                while True:
                    if os.path.exists(FRAME):
                        data = open(FRAME, "rb").read()
                        self.wfile.write(b"--frame\r\nContent-Type: image/jpeg\r\nContent-Length: "
                                         + str(len(data)).encode() + b"\r\n\r\n" + data + b"\r\n")
                    threading.Event().wait(0.25)
            except (BrokenPipeError, ConnectionResetError):
                pass
        else:
            self.send_response(404); self.end_headers()
    def log_message(self, *a): pass
def watchdog():
    # self-cleanup: exit when the frame stops updating (app closed)
    import time as _t
    while True:
        _t.sleep(30)
        try:
            age = _t.time() - os.path.getmtime(FRAME)
            if age > 120:
                print("server: frame stale, exiting", flush=True)
                os._exit(0)
        except Exception:
            pass
threading.Thread(target=watchdog, daemon=True).start()
socketserver.ThreadingTCPServer.allow_reuse_address = True
with socketserver.ThreadingTCPServer(("0.0.0.0", PORT), H) as s:
    print(f"live view: http://0.0.0.0:{PORT}  (input bridge: $INPUT_PORT)", flush=True)
    s.serve_forever()
PY
nohup python3 /tmp/pd-live-server.py > /tmp/pd-live-server.log 2>&1 &
sleep 2
IP=$(hostname -I | awk '{print $1}')
echo "live view + control: http://$IP:$PORT  (LAN) — input is token-gated"
if [ "${LIVE_VIEW_EVAL:-0}" = "1" ]; then echo "WARNING: LIVE_VIEW_EVAL is ON (remote arbitrary JS enabled)"; fi
