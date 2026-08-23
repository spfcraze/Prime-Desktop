/* workspace dock: file tree, preview, shell panel, xterm, export */
/* ================= workspace dock: file tree + preview ================= */
const loadedDirs = new Set(); // dir path -> children rendered

function fmtSize(n) {
  if (n >= 1e6) return (n / 1e6).toFixed(1) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(1) + "k";
  return n ? String(n) : "";
}

async function loadTreeDir(dir, container) {
  const res = await api.invoke("fs:list", dir);
  if (!res.ok) {
    container.innerHTML = `<div class="dock-hint">${esc(res.error)}</div>`;
    return;
  }
  container.innerHTML = "";
  for (const e of res.data.entries) {
    const row = document.createElement("div");
    row.className = "tree-row";
    row.dataset.path = res.data.abs === "." ? e.name : res.data.abs + "/" + e.name;
    row.innerHTML = `<span class="tw">${e.dir ? "▶" : ""}</span>` +
      `<span class="fname">${e.dir ? "📁" : "📄"} ${esc(e.name)}</span>` +
      `<span class="fsize">${e.dir ? "" : fmtSize(e.size)}</span>`;
    const kids = document.createElement("div");
    kids.className = "tree-children hidden";
    row.addEventListener("click", async () => {
      if (e.dir) {
        if (kids.classList.contains("hidden")) {
          if (!kids.dataset.loaded) { await loadTreeDir(row.dataset.path, kids); kids.dataset.loaded = "1"; }
          kids.classList.remove("hidden");
          row.querySelector(".tw").textContent = "▼";
        } else {
          kids.classList.add("hidden");
          row.querySelector(".tw").textContent = "▶";
        }
      } else {
        openPreview(row.dataset.path);
      }
    });
    container.appendChild(row);
    container.appendChild(kids);
  }
}

async function refreshDock() {
  if ($("dock").classList.contains("hidden")) return;
  if (state.dockTab === "files") {
    await loadTreeDir(".", $("file-tree"));
    renderFileActivity();
  }
  if (state.dockTab === "activity" && typeof renderActivity === "function") renderActivity();
}

function renderFileActivity() {
  const tree = $("file-tree");
  if (!tree || !state.fileActivity.size) return;
  const head = document.createElement("div");
  head.className = "fa-head";
  head.innerHTML = `<div class="side-label">Touched this session (${state.fileActivity.size})</div>`;
  tree.prepend(head);
  const list = document.createElement("div");
  list.className = "fa-list";
  for (const p of [...state.fileActivity].slice(-20).reverse()) {
    const row = document.createElement("div");
    row.className = "tree-row";
    row.innerHTML = `<span class="tw">✎</span><span class="fname">${esc(p)}</span>`;
    row.addEventListener("click", () => openPreview(p));
    list.appendChild(row);
  }
  head.after(list);
}

async function openPreview(relPath) {
  state.recentFiles = [relPath, ...(state.recentFiles ?? []).filter((f) => f !== relPath)].slice(0, 12);
  state.dockTab = "preview";
  for (const t of document.querySelectorAll(".dock-tab")) {
    t.classList.toggle("active", t.dataset.tab === "preview");
  }
  $("dock-files").classList.add("hidden");
  $("dock-preview").classList.remove("hidden");
  $("preview-title").textContent = relPath;
  const content = $("preview-content");
  content.innerHTML = "<div class='bin-note'>Loading…</div>";
  const res = await api.invoke("fs:read", relPath);
  if (!res.ok) { content.innerHTML = `<div class='bin-note'>${esc(res.error)}</div>`; return; }
  const d = res.data;
  if (d.tooLarge) { content.innerHTML = `<div class='bin-note'>File too large to preview (${fmtSize(d.size)}).</div>`; return; }
  if (d.binary) { content.innerHTML = `<div class='bin-note'>Binary file (${fmtSize(d.size)}).</div>`; return; }
  if (d.image) { content.innerHTML = `<img src="${d.dataUrl}" alt="${esc(relPath)}" />`; return; }
  const ext = relPath.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "md" || ext === "markdown") {
    content.innerHTML = md(d.text);
    decorateCodeBlocks(content);
  } else if (ext === "html" || ext === "htm") {
    content.innerHTML = DOMPurify.sanitize(d.text, { ADD_ATTR: ["target"] });
  } else {
    const wrap = document.createElement("div");
    wrap.className = "code-wrap";
    const pre = document.createElement("pre");
    const code = document.createElement("code");
    code.className = "hljs";
    const text = d.text.length > 200000 ? d.text.slice(0, 200000) + "\n…[truncated]" : d.text;
    try {
      const lang = relPath.split(".").pop()?.toLowerCase();
      code.innerHTML = lang && window.hljs?.getLanguage(lang)
        ? window.hljs.highlight(text, { language: lang }).value
        : window.hljs?.highlightAuto(text).value;
    } catch { code.textContent = text; }
    pre.appendChild(code);
    wrap.appendChild(pre);
    content.innerHTML = "";
    content.appendChild(wrap);
    decorateCodeBlocks(content);
  }
}

function toggleDock(force) {
  const dock = $("dock");
  const show = force !== undefined ? force : dock.classList.contains("hidden");
  dock.classList.toggle("hidden", !show);
  $("dock-toggle").classList.toggle("active", show);
  if (show) {
    refreshDock();
    if (state.dockTab === "shell") {
      setTimeout(async () => {
        const ok = await initXterm();
        if (ok && xtermFit) { try { xtermFit.fit(); } catch {} }
      }, 150);
    }
  }
}

for (const t of document.querySelectorAll(".dock-tab")) {
  t.addEventListener("click", () => {
    state.dockTab = t.dataset.tab;
    for (const x of document.querySelectorAll(".dock-tab")) x.classList.toggle("active", x === t);
    $("dock-files").classList.toggle("hidden", state.dockTab !== "files");
    $("dock-preview").classList.toggle("hidden", state.dockTab !== "preview");
    $("dock-shell").classList.toggle("hidden", state.dockTab !== "shell");
    $("dock-activity").classList.toggle("hidden", state.dockTab !== "activity");
    if (state.dockTab === "files") refreshDock();
    if (state.dockTab === "activity" && typeof renderActivity === "function") renderActivity();
    if (state.dockTab === "shell") {
      initXterm().then((ok) => { if (!ok) $("shell-input").focus(); });
    }
  });
}
$("dock-toggle").addEventListener("click", () => toggleDock());
$("dock-close").addEventListener("click", () => toggleDock(false));

/* ================= CLI session viewer ================= */
let cliBuffer = "";
api.onCliEvent?.((e) => {
  if (e.type === "started") {
    cliBuffer = "";
    // switch to shell tab and show output
    toggleDock(true);
    document.querySelector('.dock-tab[data-tab="shell"]').click();
  } else if (e.type === "data") {
    cliBuffer += e.data ?? "";
    const el = document.getElementById("shell-output");
    if (el) {
      el.textContent = cliBuffer.slice(-8000);
      el.scrollTop = el.scrollHeight;
    }
  } else if (e.type === "exit") {
    const end = document.getElementById("shell-output");
    if (end) { end.textContent += "\n[CLI exited " + (e.code ?? "?") + "]"; }
  }
});

/* ================= shell panel ================= */
const shellOut = $("shell-output");
let xterm = null;
let xtermFit = null;

async function initXterm() {
  if (xterm || !window.Terminal) return false;
  const res = await api.invoke("term:start");
  if (!res.ok || !res.data?.started) return false;
  try {
    $("line-shell").classList.add("hidden");
    const host = $("xterm-host");
    host.classList.remove("hidden");
    xterm = new Terminal({
      fontFamily: '"JetBrains Mono", "Cascadia Code", Consolas, monospace',
      fontSize: 12,
      theme: { background: "#101014", foreground: "#e6e6ea", cursor: "#7c6cf0", selectionBackground: "rgba(124,108,240,0.3)" },
      scrollback: 4000,
    });
    xtermFit = new FitAddon.FitAddon();
    xterm.loadAddon(xtermFit);
    xterm.open(host);
    xtermFit.fit();
    xterm.onData((d) => api.invoke("term:write", d));
    api.onTermEvent((e) => {
      if (e.type === "data") xterm?.write(e.data ?? "");
      else if (e.type === "exit") { xterm?.write("\r\n\x1b[31m[terminal exited]\x1b[0m\r\n"); }
    });
    api.invoke("term:resize", xterm.cols, xterm.rows);
    xterm.focus();
    return true;
  } catch {
    $("line-shell").classList.remove("hidden");
    $("xterm-host").classList.add("hidden");
    xterm = null;
    return false;
  }
}
let shellHistory = [];
let shellHistIdx = -1;
let shellRunning = false;

api.onCmdEvent((e) => {
  if (e.type === "start") {
    shellRunning = true;
    $("shell-stop").classList.remove("hidden");
    $("shell-run").textContent = "…";
    const line = document.createElement("div");
    line.className = "cmd-line";
    line.textContent = `$ ${e.command}`;
    shellOut.appendChild(line);
  } else if (e.type === "out") {
    shellOut.appendChild(document.createTextNode(e.chunk ?? ""));
  } else if (e.type === "end") {
    shellRunning = false;
    $("shell-stop").classList.add("hidden");
    $("shell-run").textContent = "▶";
    const end = document.createElement("div");
    if (e.error) { end.className = "cmd-err-end"; end.textContent = `error: ${e.error}`; }
    else end.textContent = `[exit ${e.code}]`;
    shellOut.appendChild(end);
    shellOut.scrollTop = shellOut.scrollHeight;
  }
  shellOut.scrollTop = shellOut.scrollHeight;
});

async function runShellCommand() {
  const command = $("shell-input").value.trim();
  if (!command || shellRunning) return;
  shellHistory.push(command);
  if (shellHistory.length > 100) shellHistory.shift();
  shellHistIdx = shellHistory.length;
  $("shell-input").value = "";
  const res = await api.invoke("cmd:run", command);
  if (!res.ok) {
    const err = document.createElement("div");
    err.className = "cmd-err-end";
    err.textContent = res.error;
    shellOut.appendChild(err);
    shellOut.scrollTop = shellOut.scrollHeight;
  }
}

$("shell-run").addEventListener("click", runShellCommand);
$("shell-stop").addEventListener("click", () => api.invoke("cmd:stop"));
$("shell-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); runShellCommand(); }
  else if (e.key === "ArrowUp") {
    e.preventDefault();
    if (shellHistIdx > 0) { shellHistIdx--; $("shell-input").value = shellHistory[shellHistIdx] ?? ""; }
  } else if (e.key === "ArrowDown") {
    e.preventDefault();
    if (shellHistIdx < shellHistory.length - 1) { shellHistIdx++; $("shell-input").value = shellHistory[shellHistIdx] ?? ""; }
    else { shellHistIdx = shellHistory.length; $("shell-input").value = ""; }
  }
});

/* ================= export chat ================= */
function transcriptToMarkdown() {
  const lines = [`# prime-desktop chat export`, ``, `- Date: ${new Date().toISOString()}`, `- Working directory: ${state.cwd ?? "?"}`, ``];
  if (state.usageBySpeaker.size) {
    lines.push(`## Token usage by participant`, ``, `| participant | input | output | cost | responses |`, `|---|---|---|---|---|`);
    const fmt = (n) => n >= 1000 ? (n / 1000).toFixed(1) + "k" : String(n);
    for (const [sid, s] of state.usageBySpeaker) {
      const label = sid === "assistant" ? "assistant" : (profileById(sid)?.name ?? sid);
      lines.push(`| ${label} | ${fmt(s.input)} | ${fmt(s.output)} | $${s.cost.toFixed(4)} | ${s.requests} |`);
    }
    lines.push(``);
  }
  if (state.view === "group") {
    lines.push(`## Group chat`, ``);
    for (const m of groupLog) {
      lines.push(m.role === "user" ? `**You:**` : `**${m.name}:**`);
      lines.push(``, m.text, ``);
    }
  } else if (state.view === "bot" && typeof loadDm === "function" && state.activeBotId) {
    const p = profileById(state.activeBotId);
    lines.push(`## DM with ${p?.name ?? state.activeBotId}`, ``);
    for (const m of loadDm(state.activeBotId)) {
      const when = m.ts ? new Date(m.ts).toLocaleString() : "";
      const who = m.role === "user" ? "You" : p?.name ?? "bot";
      lines.push(`**${who}**${when ? ` _(${when})_` : ""}:`);
      lines.push(``, m.text, ``);
    }
  } else {
    lines.push(`## Session`, ``);
    for (const m of state.mainMessages ?? []) {
      if (m.role === "user") {
        const text = Array.isArray(m.content) ? m.content.filter((c) => c.type === "text").map((c) => c.text).join("\n") : String(m.content ?? "");
        lines.push(`**You:**`, ``, text, ``);
      } else if (m.role === "assistant") {
        const text = Array.isArray(m.content) ? m.content.filter((c) => c.type === "text").map((c) => c.text).join("\n") : "";
        if (text) lines.push(`**Assistant:**`, ``, text, ``);
      }
    }
  }
  return lines.join("\n");
}

async function exportChat() {
  const res = await api.invoke("chat:export", {
    filename: `prime-desktop-${state.view}-chat-${new Date().toISOString().slice(0, 10)}.md`,
    markdown: transcriptToMarkdown(),
  });
  if (res.ok && res.data) showNotice(`Exported to ${res.data.saved}`);
  else if (!res.ok) showNotice(res.error, true);
}
