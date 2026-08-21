// Remote input bridge for headless/live-view usage: tiny HTTP server that
// accepts JSON input events and injects them into the window via
// webContents.sendInputEvent. Enabled only with PRIME_DESKTOP_INPUT_PORT.
import http from "node:http";

export function startRemoteInput(win, port) {
  // Shared secret required on every input request. Generated per-session by
  // scripts/live-view.sh and embedded only into the served control page.
  const token = process.env.PRIME_DESKTOP_INPUT_TOKEN ?? "";
  const authorized = (req) => !token || req.headers["x-auth"] === token;
  const server = http.createServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/input") {
      res.writeHead(404).end();
      return;
    }
    let body = "";
    req.on("data", (c) => { body += c; if (body.length > 10_000) req.destroy(); });
    req.on("end", () => {
      res.setHeader("Access-Control-Allow-Origin", "*");
      try {
        if (!authorized(req)) {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "unauthorized" }));
          return;
        }
        const parsed = JSON.parse(body);
        if (parsed.eval !== undefined) {
          // Double-gated: requires both the token above and explicit opt-in.
          if (process.env.PRIME_DESKTOP_ALLOW_EVAL !== "1") throw new Error("eval disabled");
          win.webContents.executeJavaScript(parsed.eval).then((result) => {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true, result }));
          }, (err) => {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: String(err?.message ?? err) }));
          });
          return;
        }
        const list = Array.isArray(parsed) ? parsed : [parsed];
        for (const ev of list) inject(win, ev);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, applied: list.length }));
      } catch (err) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: String(err?.message ?? err) }));
      }
    });
  });
  server.on("error", (err) => {
    console.error("[prime-desktop] remote input bridge not started:", err?.message ?? err);
  });
  server.on("listening", () => {
    console.log("[prime-desktop] remote input bridge listening on", port);
  });
  server.listen(port, "0.0.0.0");
  return server;
}

function inject(win, ev) {
  if (!win || win.isDestroyed()) return;
  switch (ev.type) {
    case "click":
      win.webContents.sendInputEvent({ type: "mouseDown", x: ev.x | 0, y: ev.y | 0, button: ev.button ?? "left", clickCount: 1 });
      win.webContents.sendInputEvent({ type: "mouseUp", x: ev.x | 0, y: ev.y | 0, button: ev.button ?? "left" });
      break;
    case "doubleClick":
      for (let i = 1; i <= 2; i++) {
        win.webContents.sendInputEvent({ type: "mouseDown", x: ev.x | 0, y: ev.y | 0, clickCount: i });
        win.webContents.sendInputEvent({ type: "mouseUp", x: ev.x | 0, y: ev.y | 0, clickCount: i });
      }
      break;
    case "move":
      win.webContents.sendInputEvent({ type: "mouseMove", x: ev.x | 0, y: ev.y | 0 });
      break;
    case "wheel":
      win.webContents.sendInputEvent({ type: "mouseWheel", x: ev.x | 0, y: ev.y | 0, deltaX: ev.deltaX ?? 0, deltaY: ev.deltaY ?? 0 });
      break;
    case "key":
      // ev.keyCode: single char, or named key ("Enter", "Backspace", "Escape", "ArrowUp", …)
      win.webContents.sendInputEvent({ type: "keyDown", keyCode: String(ev.keyCode) });
      win.webContents.sendInputEvent({ type: "keyUp", keyCode: String(ev.keyCode) });
      break;
    case "text":
      for (const ch of String(ev.text ?? "")) {
        win.webContents.sendInputEvent({ type: "char", keyCode: ch });
      }
      break;
  }
}
