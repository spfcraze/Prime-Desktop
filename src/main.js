import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promises as fsp } from "node:fs";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const nodeRequire = createRequire(import.meta.url);
import { AgentHost } from "./agent-host.js";
import { ProfileManager } from "./profile-manager.js";

const IMAGE_MIME = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml",
  ".ico": "image/x-icon", ".bmp": "image/bmp",
};

// Resolve target inside the agent cwd; throw otherwise.
function confine(cwd, target) {
  const resolved = path.resolve(cwd, target || ".");
  const root = path.resolve(cwd);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new Error("Path escapes the working directory");
  }
  return resolved;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CWD = process.env.PRIME_DESKTOP_CWD || app.getPath("home");

let win = null;
let host = null;
let profileManager = null;

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 600,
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
    handle("profiles:save", (cfg) => profileManager.save(cfg));
    handle("profiles:delete", (id) => profileManager.remove(id));
    handle("profile:prompt", (id, text, images) => profileManager.prompt(id, text, images));
    handle("profile:abort", (id) => profileManager.abort(id));
    handle("profile:worktree:status", (id) => profileManager.worktreeStatus(id));
    handle("profile:worktree:merge", (id) => profileManager.mergeWorktree(id));
    handle("profile:worktree:diff", (id) => profileManager.worktreeDiff(id));
    handle("profile:worktree:remove", (id) => { profileManager.removeWorktree(id); return { removed: true }; });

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

  // Debug hook: PRIME_DESKTOP_SHOT=<path> captures the window after startup, then quits.
  if (process.env.PRIME_DESKTOP_SHOT) {
    const shotPath = process.env.PRIME_DESKTOP_SHOT;
    setTimeout(async () => {
      try {
        const image = await win.webContents.capturePage();
        const { writeFile } = await import("node:fs/promises");
        await writeFile(shotPath, image.toPNG());
        console.log("[prime-desktop] screenshot saved:", shotPath);
        const dump = await win.webContents.executeJavaScript(`({
          cwd: document.getElementById("cwd-label").textContent,
          models: document.getElementById("model-select").options.length,
          sessions: document.getElementById("session-list").children.length,
          profiles: document.getElementById("profile-list").children.length,
          status: document.getElementById("conn-status").className,
          transcript: document.getElementById("transcript").innerText.slice(0, 600),
          groupLogLen: (localStorage.getItem("pd_group_log_v1") ?? "").length,
        })`);
        const groupDump = await win.webContents.executeJavaScript(`
          document.getElementById("group-toggle").click();
          new Promise((r) => setTimeout(() => r({
            viewActive: document.getElementById("group-toggle").className,
            transcript: document.getElementById("transcript").innerText.slice(0, 700),
          }), 300));
        `);
        console.log("[prime-desktop] group view dump:", JSON.stringify(groupDump, null, 1));
        console.log("[prime-desktop] dom dump:", JSON.stringify(dump, null, 1));
        // exercise the bot editor modal and the mention menu for visual verification
        await win.webContents.executeJavaScript(`
          document.getElementById("add-profile").click();
          document.getElementById("pf-name").value = "Architect";
          document.getElementById("pf-persona").value = "You plan systems.";
          "modal-opened"
        `);
        await new Promise((r) => setTimeout(r, 400));
        const shot2 = shotPath.replace(/\.png$/, ".modal.png");
        await writeFile(shot2, (await win.webContents.capturePage()).toPNG());
        console.log("[prime-desktop] modal screenshot saved:", shot2);
        await win.webContents.executeJavaScript(`
          document.getElementById("pf-cancel").click();
          "done"
        `);

        if (process.env.PRIME_DESKTOP_SET_LOG !== undefined) {
          await win.webContents.executeJavaScript(
            `localStorage.setItem("pd_group_log_v1", ${JSON.stringify(process.env.PRIME_DESKTOP_SET_LOG)}); "log-set"`
          );
          console.log("[prime-desktop] group log overwritten");
        }

        // Verify diff rendering in a tool card.
        const diffDump = await win.webContents.executeJavaScript(`
          (async () => {
            try {
            const card = { bodyEl: document.createElement("div"), toolName: "edit" };
            renderToolResult(card, "--- a/f.js\\n+++ b/f.js\\n@@ -1,2 +1,2 @@\\n-old line\\n+new line\\n context", false);
            return {
              adds: card.bodyEl.querySelectorAll(".diff-add").length,
              dels: card.bodyEl.querySelectorAll(".diff-del").length,
              hunks: card.bodyEl.querySelectorAll(".diff-hunk").length,
            };
            } catch (e) { return { err: String(e && e.message || e) }; }
          })()
        `);
        console.log("[prime-desktop] diff dump:", JSON.stringify(diffDump));

        // Verify welcome overlay, pinning, export shortcut.
        const v6Dump = await win.webContents.executeJavaScript(`
          (async () => {
            localStorage.removeItem("pd_welcomed");
            state.sessions = state.sessions.slice(0, 1); // simulate fresh install
            maybeShowWelcome();
            const welcomeShown = !!document.getElementById("welcome-bot");
            document.getElementById("welcome-ok")?.click();
            const welcomed = localStorage.getItem("pd_welcomed") === "1";
            state.sessions = state.sessions; // restore not needed (refreshSessions reloads)
            await refreshSessions();
            const sessions = state.sessions;
            if (sessions.length) togglePin(sessions[0].path);
            await new Promise((r) => setTimeout(r, 400));
            const firstIsPinned = document.querySelector("#session-list .session-item")?.classList.contains("pinned");
            if (sessions.length) togglePin(sessions[0].path); // restore
            return { welcomeShown, welcomed, firstIsPinned };
          })()
        `);
        console.log("[prime-desktop] v6 dump:", JSON.stringify(v6Dump));

        // Verify file-activity tracking.
        const faDump = await win.webContents.executeJavaScript(`
          (async () => {
            trackFileActivity("edit", { path: "src/renderer/app.js" });
            trackFileActivity("bash", { command: "cat README.md" });
            toggleDock(true);
            document.querySelector('.dock-tab[data-tab="files"]').click();
            await new Promise((r) => setTimeout(r, 700));
            const headText = document.querySelector(".fa-head .side-label")?.textContent ?? "";
            const rows = document.querySelectorAll(".fa-list .tree-row").length;
            return { headText, rows, total: state.fileActivity.size };
          })()
        `);
        console.log("[prime-desktop] fa dump:", JSON.stringify(faDump));

        // Verify real terminal (xterm + node-pty).
        const termDump = await win.webContents.executeJavaScript(`
          (async () => {
            toggleDock(true);
            document.querySelector('.dock-tab[data-tab="shell"]').click();
            await new Promise((r) => setTimeout(r, 2500));
            const ok = !!xterm;
            if (ok) xterm.write("echo PTY_WORKS_12345\\r");
            await new Promise((r) => setTimeout(r, 1500));
            const text = document.getElementById("xterm-host").innerText;
            return { xterm: ok, ptyEcho: text.includes("PTY_WORKS_12345"), rows: text.split("\\n").length };
          })()
        `);
        console.log("[prime-desktop] term dump:", JSON.stringify(termDump));

        // Verify zoom + title + export table.
        const v4Dump = await win.webContents.executeJavaScript(`
          (async () => {
            const z0 = api.setZoom(0.5);
            const zUp = api.setZoom(0);
            api.setZoom(0);
            state.usageBySpeaker.set("Architect", { input: 1200, output: 300, cost: 0.01, requests: 2 });
            const md = transcriptToMarkdown();
            const hasTable = md.includes("Token usage by participant") && md.includes("Architect");
            return { zoomWorks: z0 !== null && zUp !== null, hasTable,
                     title: document.title.includes("prime-agent") };
          })()
        `);
        console.log("[prime-desktop] v4 dump:", JSON.stringify(v4Dump));

        // Dump last group log entries.
        const logDump = await win.webContents.executeJavaScript(
          `JSON.parse(localStorage.getItem("pd_group_log_v1") ?? "[]").slice(-1).map((m) => ({ n: m.name ?? "user", t: (m.text ?? "").slice(0, 300) }))`
        );
        console.log("[prime-desktop] logtail:", JSON.stringify(logDump, null, 1));

        // Verify mute toggle.
        const muteDump = await win.webContents.executeJavaScript(`
          (async () => {
            const before = activeProfiles().length;
            const coder = state.profiles.find((p) => p.name === "Coder");
            await toggleMute(coder);
            await new Promise((r) => setTimeout(r, 500));
            const after = activeProfiles().length;
            const coder2 = state.profiles.find((p) => p.name === "Coder");
            const muted = !!coder2?.muted;
            await toggleMute(coder2); // restore
            await new Promise((r) => setTimeout(r, 500));
            return { before, after, muted };
          })()
        `);
        console.log("[prime-desktop] mute dump:", JSON.stringify(muteDump));

        // Verify @all parsing + recent files palette.
        const q4Dump = await win.webContents.executeJavaScript(`
          (async () => {
            const all = parseMentions("hey @all make a plan");
            const none = parseMentions("just the two of us @Architect");
            openPreview("package.json");
            await new Promise((r) => setTimeout(r, 500));
            openPreview("README.md");
            await new Promise((r) => setTimeout(r, 500));
            openPalette();
            const items = [...document.querySelectorAll("#palette-list .palette-item")].map((x) => x.textContent);
            closePalette();
            return { allCount: all.length, one: none.length === 1,
                     recentInPalette: items.filter((t) => t.startsWith("Preview file:")).length };
          })()
        `);
        console.log("[prime-desktop] q4 dump:", JSON.stringify(q4Dump));

        // Verify context window info.
        const ctxDump = await win.webContents.executeJavaScript(
          `({ ctx: state.modelContext, usageText: document.getElementById("usage-stat").textContent })`
        );
        console.log("[prime-desktop] ctx dump:", JSON.stringify(ctxDump));

        // Verify theme, handoff buttons, AAR action.
        const v3Dump = await win.webContents.executeJavaScript(`
          (async () => {
            document.getElementById("theme-toggle").click();
            const lightOn = document.body.classList.contains("light");
            const bg = getComputedStyle(document.body).getPropertyValue("--bg").trim();
            document.getElementById("theme-toggle").click();
            const darkBg = getComputedStyle(document.body).getPropertyValue("--bg").trim();
            setView("group");
            await new Promise((r) => setTimeout(r, 300));
            const handoffs = document.querySelectorAll(".handoff-btn").length;
            setView("main");
            openPalette();
            const items = [...document.querySelectorAll("#palette-list .palette-item")].map((x) => x.textContent);
            const hasAar = items.some((t) => t.includes("After-action review"));
            closePalette();
            return { lightOn, bgChanged: bg !== darkBg, handoffs, hasAar };
          })()
        `);
        console.log("[prime-desktop] v3 dump:", JSON.stringify(v3Dump));

        // Verify syntax highlighting.
        const hljsDump = await win.webContents.executeJavaScript(`
          (async () => {
            const F = String.fromCharCode(96).repeat(3);
            const mdSrc = "Test:\\n\\n" + F + "js\\nconst x = 1; // hi\\n" + F;
            const div = document.createElement("div");
            div.innerHTML = md(mdSrc);
            document.body.appendChild(div);
            await new Promise((r) => setTimeout(r, 100));
            const spans = div.querySelectorAll(".hljs-keyword,.hljs-comment,.hljs-title").length;
            const wrapped = !!div.querySelector(".code-wrap pre code.hljs");
            div.remove();
            return { spans, wrapped, hljsLoaded: !!window.hljs };
          })()
        `);
        console.log("[prime-desktop] hljs dump:", JSON.stringify(hljsDump));

        // Exercise attachment UI plumbing.
        const attachDump = await win.webContents.executeJavaScript(`
          (async () => {
            addAttachment("red.png", "data:image/png;base64,iVBORw0KGgo=");
            addAttachment("blue.png", "data:image/png;base64,iVBORw0KGgO=");
            const chips = document.querySelectorAll(".attach-chip").length;
            const imgs = attachmentsToImageContent();
            state.attachments = [];
            renderAttachments();
            return { chips, parsed: imgs.length, first: imgs[0]?.mimeType };
          })()
        `);
        console.log("[prime-desktop] attach dump:", JSON.stringify(attachDump));

        // Exercise the shell panel + export plumbing.
        const shellDump = await win.webContents.executeJavaScript(`
          (async () => {
            toggleDock(true);
            document.querySelector('.dock-tab[data-tab="shell"]').click();
            document.getElementById("shell-input").value = "echo hello-from-shell && ls src";
            runShellCommand();
            await new Promise((r) => setTimeout(r, 3000));
            const out = document.getElementById("shell-output").innerText;
            return { ran: out.includes("hello-from-shell"), sawSrc: out.includes("agent-host.js"), exitShown: out.includes("[exit 0]") };
          })()
        `);
        console.log("[prime-desktop] shell dump:", JSON.stringify(shellDump));

        // Exercise the upgrade UI: dock, preview, palette, search.
        const uiDump = await win.webContents.executeJavaScript(`
          (async () => {
            document.getElementById("dock-toggle").click();
            await new Promise((r) => setTimeout(r, 900));
            const treeRows = document.querySelectorAll("#file-tree .tree-row").length;
            const rows = [...document.querySelectorAll("#file-tree .tree-row")];
            const readme = rows.find((r) => r.dataset.path === "README.md");
            if (readme) readme.click();
            await new Promise((r) => setTimeout(r, 700));
            const preview = document.getElementById("preview-content").innerText.slice(0, 90);
            openPalette();
            await new Promise((r) => setTimeout(r, 200));
            const paletteItems = document.querySelectorAll("#palette-list .palette-item").length;
            document.getElementById("palette-input").value = "bot";
            renderPalette("bot");
            const botItems = document.querySelectorAll("#palette-list .palette-item").length;
            closePalette();
            document.getElementById("group-toggle").click(); // -> main view
            document.getElementById("group-toggle").click(); // -> group view (has content)
            await new Promise((r) => setTimeout(r, 300));
            toggleSearch(true);
            document.getElementById("search-input").value = "greeting";
            runSearch("greeting");
            await new Promise((r) => setTimeout(r, 500));
            const matches = document.querySelectorAll("mark.find").length;
            const countText = document.getElementById("search-count").textContent;
            nextMatch(1);
            const currentIdx = document.querySelector("mark.find.current")?.textContent ?? "";
            toggleSearch(false);
            return { treeRows, preview, paletteItems, botItems, matches, countText, currentIdx,
                     usage: document.getElementById("usage-stat").textContent,
                     fanoutVisible: !document.getElementById("fanout-toggle").classList.contains("hidden") };
          })()
        `);
        console.log("[prime-desktop] ui upgrade dump:", JSON.stringify(uiDump, null, 1));

        // Optional: exercise a real group-chat round (@bot mentions).
        if (process.env.PRIME_DESKTOP_GROUP_TEST) {
          const groupMsg = process.env.PRIME_DESKTOP_GROUP_MSG
            ?? "@Architect @Coder Introduce yourself in one short sentence.";
          const fanout = process.env.PRIME_DESKTOP_FANOUT === "parallel";
          const synth = process.env.PRIME_DESKTOP_SYNTH === "1";
          await win.webContents.executeJavaScript(`
            setView("group");
            ${fanout ? 'document.getElementById("fanout-toggle").click();' : ""}
            ${synth ? 'document.getElementById("synth-toggle").click();' : ""}
            document.getElementById("input").value = ${JSON.stringify(groupMsg)};
            sendPrompt();
            "group-started"
          `);
          const baseLen = await win.webContents.executeJavaScript(
            `JSON.parse(localStorage.getItem("pd_group_log_v1") ?? "[]").length`
          );
          console.log("[prime-desktop] group baseline log length:", baseLen);
          const deadline = Date.now() + 220000;
          let logLen = baseLen;
          while (Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 3000));
            logLen = await win.webContents.executeJavaScript(
              `JSON.parse(localStorage.getItem("pd_group_log_v1") ?? "[]").length`
            );
            const need = baseLen + (process.env.PRIME_DESKTOP_SYNTH === "1" ? 4 : 3);
            if (logLen >= need) break;
          }
          console.log("[prime-desktop] group log length after wait:", logLen);
          const log = await win.webContents.executeJavaScript(
            `localStorage.getItem("pd_group_log_v1")`
          );
          console.log("[prime-desktop] group log:", log);
          const shot3 = shotPath.replace(/\.png$/, ".group.png");
          await writeFile(shot3, (await win.webContents.capturePage()).toPNG());
          console.log("[prime-desktop] group screenshot saved:", shot3);
        }
      } catch (err) {
        console.error("[prime-desktop] screenshot failed:", err);
      }
      app.quit();
    }, 6000);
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
