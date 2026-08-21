#!/usr/bin/env bash
# Live-view prime-desktop in a browser on headless machines.
# Usage: scripts/live-view.sh [port]   (default port: 8090)
# The app self-captures its framebuffer ~1x/sec; a tiny MJPEG server streams it.
set -e
PORT="${1:-8090}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
FRAME_PNG=/tmp/prime-desktop-live.png
FRAME_JPG=/tmp/prime-desktop-live.jpg

# 1. app with self-capture
PRIME_DESKTOP_LIVE_CAPTURE="$FRAME_PNG" nohup npx electron . > /tmp/prime-desktop-live.log 2>&1 &
echo "app started"

# 2. PNG->JPG bridge
cat > /tmp/pd-frame-bridge.py <<'PY'
import time, subprocess
while True:
    try:
        subprocess.run(["python3", "-c",
            "from PIL import Image; Image.open('/tmp/prime-desktop-live.png').convert('RGB')"
            ".save('/tmp/prime-desktop-live.jpg', quality=80)"], timeout=5)
    except Exception:
        pass
    time.sleep(0.8)
PY
nohup python3 /tmp/pd-frame-bridge.py > /dev/null 2>&1 &

# 3. MJPEG server (single-frame /frame + browser /stream)
cat > /tmp/pd-live-server.py <<PY
import http.server, socketserver, threading, os
FRAME = "$FRAME_JPG"
PORT = $PORT
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/":
            self.send_response(200); self.send_header("Content-Type", "text/html"); self.end_headers()
            self.wfile.write(b"<html><title>prime-desktop live</title><body style='margin:0;background:#000;text-align:center'>"
                             b"<h3 style='color:#ccc;font-family:sans-serif'>prime-desktop live view</h3>"
                             b'<img src="/stream" style="max-width:100vw;max-height:88vh"></body></html>')
        elif self.path == "/frame":
            try:
                data = open(FRAME, "rb").read()
                self.send_response(200); self.send_header("Content-Type", "image/jpeg")
                self.send_header("Content-Length", str(len(data))); self.end_headers(); self.wfile.write(data)
            except Exception:
                self.send_response(500); self.end_headers()
        elif self.path == "/stream":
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
socketserver.ThreadingTCPServer.allow_reuse_address = True
with socketserver.ThreadingTCPServer(("0.0.0.0", PORT), H) as s:
    print(f"live view: http://0.0.0.0:{PORT}", flush=True)
    s.serve_forever()
PY
nohup python3 /tmp/pd-live-server.py > /tmp/pd-live-server.log 2>&1 &
sleep 2
IP=$(hostname -I | awk '{print $1}')
echo "live view: http://$IP:$PORT  (LAN) — open in any browser"
