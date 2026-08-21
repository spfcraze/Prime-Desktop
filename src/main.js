import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promises as fsp } from "node:fs";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const nodeRequire = createRequire(import.meta.url);
import { AgentHost } from "./agent-host.js";
import { ProfileManager } from "./profile-manager.js";
import { confine } from "./path-util.js";
import { runDebugHooks } from "./debug-hooks.js";
import { startRemoteInput } from "./remote-input.js";

const IMAGE_MIME = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml",
  ".ico": "image/x-icon", ".bmp": "image/bmp",
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CWD = process.env.PRIME_DESKTOP_CWD || app.getPath("home");

let win = null;
let host = null;
let profileManager = null;

function loadWindowBounds() {
  try {
    const { screen } = nodeRequire("electron");
    const file = path.join(app.getPath("userData"), "window-bounds.json");
    const b = JSON.parse(nodeRequire("node:fs").readFileSync(file, "utf8"));
    // safety: only restore if the saved bounds intersect a currently attached display
    const visible = screen.getAllDisplays().some((d) => {
      const { x, y, width, height } = d.workArea;
      return b.x < x + width && b.x + b.width > x && b.y < y + height && b.y + b.height > y;
    });
    return visible ? b : null;
  } catch {
    return null;
  }
}

function saveWindowBounds() {
  if (!win || win.isDestroyed()) return;
  try {
    const b = { ...win.getBounds(), maximized: win.isMaximized() };
    nodeRequire("node:fs").writeFileSync(
      path.join(app.getPath("userData"), "window-bounds.json"),
      JSON.stringify(b, null, 2)
    );
  } catch { /* best effort */ }
}

function createWindow() {
  const saved = loadWindowBounds();
  win = new BrowserWindow({
    width: saved?.width ?? 1440,
    height: saved?.height ?? 900,
    x: saved?.x ?? 60,
    y: saved?.y ?? 40,
    minWidth: 900,
    minHeight: 600,
    icon: path.join(__dirname, "..", "build", "icon.png"),
    backgroundColor: "#101014",
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  Menu.setApplicationMenu(null);
  win.loadFile(path.join(__dirname, "renderer", "index.html"));
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  win.on("closed", () => { win = null; });
  win.on("resized", saveWindowBounds);
  win.on("moved", saveWindowBounds);
  win.on("maximize", saveWindowBounds);
  win.on("unmaximize", saveWindowBounds);
  if (saved?.maximized) {
    win.maximize();
  }
  saveWindowBounds();
  win.on("close", saveWindowBounds);
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function handle(channel, fn) {
  ipcMain.handle(channel, async (_event, ...args) => {
    try {
      return { ok: true, data: await fn(...args) };
    } catch (err) {
      return { ok: false, error: String(err?.message ?? err) };
    }
  });
}

app.whenReady().then(async () => {
  host = new AgentHost(send);

  handle("state:get", () => host.getState());
  handle("sessions:list", () => host.listSessions());
  handle("models:list", () => host.listModels());
  handle("messages:get", () => host.getMessages());
  handle("session:new", () => host.newSession());
  handle("session:open", (p) => host.openSession(p));
  handle("session:continue", (cwd) => host.continueRecent(cwd));
  handle("prompt", (text, images) => host.prompt(text, images));
  handle("abort", () => host.abort());
  handle("thinking:set", (level) => host.setThinkingLevel(level));
  handle("model:set", (provider, id) => host.setModel(provider, id));
  handle("compact", (instructions) => host.compact(instructions));

  handle("cwd:set", async () => {
    const result = await dialog.showOpenDialog(win, {
      title: "Choose working directory",
      properties: ["openDirectory"],
      defaultPath: host.getState().cwd || DEFAULT_CWD,
    });
    if (result.canceled || !result.filePaths[0]) return null;
    const state = await host.setCwd(result.filePaths[0]);
    profileManager?.disposeAll(); // bots rebuild against the new project cwd
    return state;
  });

  createWindow();

  try {
    await host.start(DEFAULT_CWD);
    profileManager = new ProfileManager({
      sdk: host.sdk,
      host,
      send,
      storePath: path.join(app.getPath("userData"), "profiles.json"),
    });

    handle("profiles:list", () => profileManager.list());
    handle("bots:export", async () => {
      const result = await dialog.showSaveDialog(win, {
        title: "Export bots as JSON",
        defaultPath: path.join(app.getPath("documents"), "prime-desktop-bots.json"),
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (result.canceled || !result.filePath) return null;
      await fsp.writeFile(result.filePath, JSON.stringify({ profiles: profileManager.list() }, null, 2), "utf8");
      return { saved: result.filePath, count: profileManager.list().length };
    });
    handle("bots:import", async () => {
      const result = await dialog.showOpenDialog(win, {
        title: "Import bots from JSON",
        filters: [{ name: "JSON", extensions: ["json"] }],
        properties: ["openFile"],
      });
      if (result.canceled || !result.filePaths[0]) return null;
      const raw = JSON.parse(await fsp.readFile(result.filePaths[0], "utf8"));
      const list = Array.isArray(raw) ? raw : raw.profiles;
      if (!Array.isArray(list)) throw new Error("File does not contain a profiles array");
      let imported = 0;
      for (const cfg of list) {
        if (!cfg?.id || !cfg?.name) continue;
        profileManager.save({
          id: String(cfg.id), name: String(cfg.name),
          emoji: cfg.emoji, color: cfg.color, provider: cfg.provider,
          modelId: cfg.modelId, modelLabel: cfg.modelLabel, thinking: cfg.thinking,
          persona: cfg.persona, worktree: !!cfg.worktree, cwd: cfg.cwd ?? null,
          muted: !!cfg.muted,
        });
        imported++;
      }
      return { imported };
    });
    handle("profiles:save", (cfg) => profileManager.save(cfg));
    handle("profiles:delete", (id) => profileManager.remove(id));
    handle("profile:prompt", (id, text, images) => profileManager.prompt(id, text, images));
    handle("profile:abort", (id) => profileManager.abort(id));
    handle("profile:reset", (id) => { profileManager.disposeSession(id); return { reset: true }; });
    handle("profile:worktree:status", (id) => profileManager.worktreeStatus(id));
    handle("profile:worktree:merge", (id) => profileManager.mergeWorktree(id));
    handle("profile:worktree:diff", (id) => profileManager.worktreeDiff(id));
    handle("profile:worktree:remove", (id) => { profileManager.removeWorktree(id); return { removed: true }; });

    // Full-text search across saved session transcripts (capped scan)
    handle("sessions:search", async (query) => {
      const term = String(query ?? "").trim().toLowerCase();
      if (term.length < 2) return { matches: [] };
      const infos = await host.listSessions(); // newest-first metadata
      const matches = [];
      let scanned = 0;
      for (const info of infos) {
        if (matches.length >= 12 || scanned >= 60) break;
        try {
          // Paths come from SessionManager.listAll() metadata (not user input),
          // so they span all projects — confine() would wrongly skip other-cwd
          // sessions. Sanity-check the extension instead.
          if (!info.path.endsWith(".jsonl")) continue;
          const abs = path.resolve(info.path);
          const st = await fsp.stat(abs);
          const len = Math.min(st.size, 400_000);
          const buf = Buffer.alloc(len);
          const fh = await fsp.open(abs, "r");
          await fh.read(buf, 0, len, Math.max(0, st.size - len));
          await fh.close();
          const text = buf.toString("utf8").toLowerCase();
          scanned++;
          const idx = text.indexOf(term);
          if (idx === -1) continue;
          const raw = buf.toString("utf8");
          const lower = raw.toLowerCase();
          // Prefer a human-readable snippet: parse the matching JSONL line and
          // pull its text fields; fall back to a raw slice.
          let snippet = "";
          const lines = raw.split("\n");
          let acc = 0;
          for (const line of lines) {
            const lineStart = acc;
            acc += line.length + 1;
            if (lineStart <= idx && idx < lineStart + line.length) {
              try {
                const obj = JSON.parse(line);
                const texts = [];
                const walk = (v) => {
                  if (typeof v === "string" && v.length > 20) texts.push(v);
                  else if (Array.isArray(v)) v.forEach(walk);
                  else if (v && typeof v === "object") Object.values(v).forEach(walk);
                };
                walk(obj);
                const joined = texts.join(" ").toLowerCase();
                const tidx = joined.indexOf(term);
                if (tidx !== -1) {
                  const hit = texts.join(" ").slice(Math.max(0, tidx - 60), tidx + 140);
                  snippet = hit.replace(/\s+/g, " ");
                }
              } catch { /* not JSON on this line */ }
              break;
            }
          }
          if (!snippet) {
            const ridx = lower.indexOf(term);
            snippet = raw.slice(Math.max(0, ridx - 80), ridx + 120).replace(/\s+/g, " ");
          }
          matches.push({ path: info.path, title: info.firstMessage?.slice(0, 70) ?? info.id, snippet });
        } catch { /* unreadable session: skip */ }
      }
      return { matches, scanned };
    });

    handle("fs:list", async (dir) => {
      const cwd = host.getState().cwd;
      const abs = confine(cwd, dir || ".");
      const entries = await fsp.readdir(abs, { withFileTypes: true });
      const out = [];
      for (const e of entries) {
        if (e.name.startsWith(".")) continue;
        let size = 0, mtime = 0, isDir = e.isDirectory();
        try {
          const st = await fsp.stat(path.join(abs, e.name));
          size = st.size; mtime = st.mtimeMs; isDir = st.isDirectory();
        } catch { /* unreadable entry: skip stats */ }
        out.push({ name: e.name, dir: isDir, size, mtime });
      }
      out.sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name));
      return { abs: path.relative(cwd, abs) || ".", entries: out.slice(0, 800) };
    });

    // Shell command runner (dock "Shell" tab)
    let cmdProc = null;
    // Real terminal (node-pty + xterm) with graceful fallback to the shell tab
    let ptyTerm = null;
    handle("term:start", () => {
      const cwd = host.getState().cwd;
      if (ptyTerm) return { started: true, reused: true };
      try {
        const pty = nodeRequire("node-pty");
        ptyTerm = pty.spawn(process.platform === "win32" ? "cmd.exe" : "bash", [], {
          name: "xterm-256color", cwd, env: process.env,
        });
        ptyTerm.onData((d) => send("term:event", { type: "data", data: d }));
        ptyTerm.onExit(({ exitCode }) => {
          send("term:event", { type: "exit", exitCode });
          ptyTerm = null;
        });
        return { started: true };
      } catch (err) {
        return { started: false, error: String(err?.message ?? err) };
      }
    });
    handle("term:write", (data) => { try { ptyTerm?.write(data); } catch {} return { ok: true }; });
    handle("term:resize", (cols, rows) => { try { ptyTerm?.resize(cols, rows); } catch {} return { ok: true }; });
    handle("term:stop", () => { try { ptyTerm?.kill(); } catch {} ptyTerm = null; return { ok: true }; });

    handle("cmd:run", (command) => {
      if (!command?.trim()) throw new Error("Empty command");
      if (cmdProc) throw new Error("A command is already running — stop it first");
      const cwd = host.getState().cwd;
      const isWin = process.platform === "win32";
      cmdProc = spawn(isWin ? "cmd.exe" : "bash", isWin ? ["/c", command] : ["-c", command], { cwd });
      send("cmd:event", { type: "start", command, cwd });
      let out = "";
      cmdProc.stdout?.on("data", (d) => { out += d.toString(); send("cmd:event", { type: "out", chunk: d.toString() }); });
      cmdProc.stderr?.on("data", (d) => { out += d.toString(); send("cmd:event", { type: "out", chunk: d.toString() }); });
      cmdProc.on("error", (err) => { send("cmd:event", { type: "end", code: -1, error: String(err.message) }); cmdProc = null; });
      cmdProc.on("close", (code) => { send("cmd:event", { type: "end", code }); cmdProc = null; });
      return { started: true };
    });
    handle("cmd:stop", () => {
      if (cmdProc) { try { cmdProc.kill("SIGKILL"); } catch {} cmdProc = null; }
      return { stopped: true };
    });

    // Export the current chat as markdown
    handle("notify", async ({ title, body }) => {
      try {
        const { Notification } = await import("electron");
        if (!Notification.isSupported()) return { supported: false };
        const n = new Notification({ title: String(title ?? "prime-agent").slice(0, 80), body: String(body ?? "").slice(0, 200), silent: true });
        n.on("click", () => { win?.show(); win?.focus(); });
        n.show();
        return { shown: true };
      } catch (err) {
        return { shown: false, error: String(err?.message ?? err) };
      }
    });

    handle("chat:export", async ({ filename, markdown }) => {
      const result = await dialog.showSaveDialog(win, {
        title: "Export chat as markdown",
        defaultPath: path.join(app.getPath("documents"), filename || "prime-desktop-chat.md"),
        filters: [{ name: "Markdown", extensions: ["md"] }],
      });
      if (result.canceled || !result.filePath) return null;
      await fsp.writeFile(result.filePath, markdown, "utf8");
      return { saved: result.filePath };
    });

    handle("fs:read", async (rel) => {
      const cwd = host.getState().cwd;
      const abs = confine(cwd, rel);
      const st = await fsp.stat(abs);
      if (st.isDirectory()) throw new Error("Cannot preview a directory");
      if (st.size > 2_000_000) return { tooLarge: true, size: st.size };
      const buf = await fsp.readFile(abs);
      if (buf.subarray(0, 8000).includes(0)) {
        const ext = path.extname(abs).toLowerCase();
        const mime = IMAGE_MIME[ext];
        if (mime) return { image: true, dataUrl: `data:${mime};base64,${buf.toString("base64")}` };
        return { binary: true, size: st.size };
      }
      return { text: buf.toString("utf8"), size: st.size };
    });

    send("host:ready", host.getState());
  } catch (err) {
    send("host:error", { message: String(err?.message ?? err) });
  }

  // Remote input bridge for headless live view (off unless port is set).
  if (process.env.PRIME_DESKTOP_INPUT_PORT) {
    startRemoteInput(win, Number(process.env.PRIME_DESKTOP_INPUT_PORT));
  }

  // Debug/verification hooks (no-op unless PRIME_DESKTOP_SHOT is set).
  runDebugHooks(win).catch((err) => console.error("[prime-desktop] debug hooks failed:", err));

  // Live framebuffer capture for browser-based viewing on headless machines:
  // PRIME_DESKTOP_LIVE_CAPTURE=<path> writes a PNG of the window ~1x/sec.
  if (process.env.PRIME_DESKTOP_LIVE_CAPTURE) {
    const livePath = process.env.PRIME_DESKTOP_LIVE_CAPTURE;
    const tick = async () => {
      try {
        if (win && !win.isDestroyed()) {
          const img = await win.capturePage();
          const { writeFile } = await import("node:fs/promises");
          await writeFile(livePath, img.toPNG());
        }
      } catch { /* window mid-destroy */ }
    };
    setInterval(tick, 1000);
    tick();
  }

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  app.quit();
});

app.on("before-quit", async () => {
  try { profileManager?.disposeAll(); } catch {}
  try { await host?.dispose(); } catch {}
});
