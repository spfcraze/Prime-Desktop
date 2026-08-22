/* search, command palette, tts/fan-out, welcome, cheat-sheet */
/* ================= conversation search ================= */
let searchMatches = [];
let searchIdx = -1;

function clearSearch() {
  for (const m of tInner.querySelectorAll("mark.find")) {
    const parent = m.parentNode;
    parent.replaceChild(document.createTextNode(m.textContent), m);
    parent.normalize();
  }
  searchMatches = [];
  searchIdx = -1;
  $("search-count").textContent = "";
}

function runSearch(query) {
  clearSearch();
  if (!query || query.length < 2) return;
  const walker = document.createTreeWalker(tInner, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => n.parentElement?.closest(".copy-btn") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  const q = query.toLowerCase();
  for (const node of nodes) {
    const text = node.nodeValue ?? "";
    const lower = text.toLowerCase();
    let pos = lower.indexOf(q);
    if (pos === -1) continue;
    const frag = document.createDocumentFragment();
    let last = 0;
    while (pos !== -1) {
      frag.appendChild(document.createTextNode(text.slice(last, pos)));
      const mark = document.createElement("mark");
      mark.className = "find";
      mark.textContent = text.slice(pos, pos + query.length);
      frag.appendChild(mark);
      searchMatches.push(mark);
      last = pos + query.length;
      pos = lower.indexOf(q, last);
    }
    frag.appendChild(document.createTextNode(text.slice(last)));
    node.replaceWith(frag);
  }
  $("search-count").textContent = searchMatches.length ? `${searchMatches.length} matches` : "no matches";
  searchIdx = -1;
  nextMatch(1);
}

function nextMatch(delta) {
  if (!searchMatches.length) return;
  searchMatches[searchIdx]?.classList.remove("current");
  searchIdx = (searchIdx + delta + searchMatches.length) % searchMatches.length;
  const el = searchMatches[searchIdx];
  el.classList.add("current");
  el.scrollIntoView({ block: "center" });
  $("search-count").textContent = `${searchIdx + 1}/${searchMatches.length} matches`;
}

function toggleSearch(show) {
  const bar = $("search-bar");
  const visible = show !== undefined ? show : bar.classList.contains("hidden");
  bar.classList.toggle("hidden", !visible);
  if (visible) { $("search-input").focus(); $("search-input").select(); }
  else clearSearch();
}

$("search-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); nextMatch(e.shiftKey ? -1 : 1); }
  if (e.key === "Escape") toggleSearch(false);
});
let searchTimer = null;
$("search-input").addEventListener("input", (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => runSearch(e.target.value.trim()), 250);
});
$("search-prev").addEventListener("click", () => nextMatch(-1));
$("search-next").addEventListener("click", () => nextMatch(1));
$("search-close").addEventListener("click", () => toggleSearch(false));

/* ================= command palette ================= */
const PALETTE_ACTIONS = [
  { title: "New chat", kw: "new chat session", key: "Ctrl+N", run: () => $("new-chat").click() },
  { title: "Toggle group chat view", kw: "group bots", key: "Ctrl+G", run: () => $("group-toggle").click() },
  { title: "Toggle workspace files panel", kw: "files dock preview", key: "Ctrl+B", run: () => toggleDock() },
  { title: "Search conversation", kw: "find", key: "Ctrl+F", run: () => toggleSearch(true) },
  { title: "Stop the agent", kw: "abort stop", run: () => $("stop-btn").click() },
  { title: "Compact context (main session)", kw: "compact summarize", run: () => {
      if (state.view !== "main") setView("main");
      $("compact-btn").click();
  } },
  ...((state.view === "bot" && state.activeBotId) ? [{
    title: "Compact this bot's context",
    kw: "compact bot dm",
    run: async () => {
      const res = await api.invoke("profile:compact", state.activeBotId);
      if (!res.ok) showNotice(res.error, true);
      else { addSystemNote("Bot context compacted"); setTimeout(hideNotice, 4000); }
    },
  }] : []),
  { title: "Change working directory", kw: "cwd folder project", run: () => $("cwd-chip").click() },
  { title: "New bot profile", kw: "bot profile create", run: () => openProfileModal() },
  { title: "Toggle voice readout (TTS)", kw: "tts voice speak sound", run: () => $("tts-btn").click() },
  { title: "Toggle fan-out mode", kw: "parallel round fanout", run: () => $("fanout-toggle").click() },
  { title: "Closing summary of the group work", kw: "closing summary wrap up review loop group", run: () => {
    if (state.view !== "group") setView("group");
    const bot = activeProfiles()[0];
    if (!bot) { showNotice("No bots available", true); return; }
    input.value = `@${bot.name} Post a short closing summary of the group's work so far: what was done, which decisions were made, what is still open. Address it to the user.`;
    sendPrompt();
  } },
  { title: "After-action review of this session", kw: "review retrospective aar summary what happened", run: () => {
    if (state.view !== "main") setView("main");
    input.value = "Produce a concise after-action review of the work in this session so far: (1) goal(s), (2) actions taken including files changed, (3) result and how it was verified, (4) risks and recommended next steps.";
    sendPrompt();
  } },
  { title: "Bot usage report (this session)", kw: "bots usage tokens cost report", run: () => {
      toggleDock(true);
      document.querySelector('.dock-tab[data-tab="preview"]').click();
      $("preview-title").textContent = "Bot usage — this session";
      const rows = [["bot", "input", "output", "cost", "replies"]];
      for (const [sid, s] of state.usageBySpeaker) {
        const label = sid === "assistant" ? "assistant" : (profileById(sid)?.name ?? sid);
        rows.push([label, String(s.input), String(s.output), "$" + s.cost.toFixed(4), String(s.requests)]);
      }
      $("preview-content").innerHTML = "";
      const pre = document.createElement("pre");
      pre.textContent = rows.map((r2) => r2.join("  |  ")).join("\n") || "(no usage yet)";
      $("preview-content").appendChild(pre);
  } },
  { title: "Export full backup (bots + chats)", kw: "backup export full archive bots chats", run: async () => {
      // collect DM histories from localStorage
      const dms = {};
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith("pd_dm_")) dms[k] = localStorage.getItem(k);
      }
      const res = await api.invoke("backup:export", { groupLog, dms });
      if (res.ok && res.data) showNotice(`Backup saved to ${res.data.saved}`);
      else if (!res.ok) showNotice(res.error, true);
  } },
  { title: "Restore full backup", kw: "backup restore import archive", run: async () => {
      if (!confirm("Restore a backup? Bots with matching IDs are overwritten and group history is replaced.")) return;
      const res = await api.invoke("backup:restore");
      if (!res.ok) { showNotice(res.error, true); return; }
      if (!res.data) return;
      showNotice(`Restored ${res.data.restoredBots} bots`);
      if (Array.isArray(res.data.groupLog)) {
        groupLog.length = 0; groupLog.push(...res.data.groupLog); saveGroupLog();
        for (const k of Object.keys(lastContextIdx)) delete lastContextIdx[k];
        if (state.view === "group") { tInner.innerHTML = ""; renderGroupEntries(groupLog.slice(-groupRenderWindow)); }
      }
      if (res.data.dms && typeof res.data.dms === "object") {
        for (const [k, v] of Object.entries(res.data.dms)) localStorage.setItem(k, v);
        dmLogs.clear(); // force reload from storage on next open
      }
      await refreshProfiles(); syncBotSchedules();
      setTimeout(hideNotice, 6000);
  } },
  { title: "Export all bots as JSON", kw: "bots export share json profiles", run: () => exportBots() },
  { title: "List scheduled bots", kw: "scheduled bots check-in interval timer list", run: () => {
      const scheduled = state.profiles.filter((x) => x.scheduleMinutes);
      if (!scheduled.length) { showNotice("No bots have scheduled check-ins."); setTimeout(hideNotice, 5000); return; }
      const info = scheduled.map((x) => `@${x.name}: every ${x.scheduleMinutes} min — "${(x.schedulePrompt ?? "status check-in").slice(0, 50)}"`).join("\n");
      toggleDock(true);
      document.querySelector('.dock-tab[data-tab="preview"]').click();
      $("preview-title").textContent = "Scheduled bots";
      $("preview-content").innerHTML = "";
      const pre = document.createElement("pre");
      pre.textContent = info;
      $("preview-content").appendChild(pre);
  } },
  { title: "Reset lifetime usage stats for a bot", kw: "bot reset lifetime usage stats clear counters", run: async () => {
      const name = prompt("Reset lifetime usage stats for which bot?", state.profiles[0]?.name ?? "");
      if (!name) return;
      const target = state.profiles.find((x) => x.name.toLowerCase() === name.trim().toLowerCase());
      if (!target) { showNotice(`No bot named "${name}"`, true); return; }
      await api.invoke("profile:record-usage", target.id, { __reset: true });
      showNotice(`@${target.name}: lifetime usage stats reset`);
      setTimeout(hideNotice, 5000);
  } },
  { title: "Reset a bot's session memory", kw: "bot reset memory fresh session clear brain", run: async () => {
      const p = state.profiles.find((x) => !x.muted) ?? state.profiles[0];
      if (!p) { showNotice("No bots exist.", true); return; }
      const name = prompt("Reset session memory for which bot? Enter name:", p.name);
      if (!name) return;
      const target = state.profiles.find((x) => x.name.toLowerCase() === name.trim().toLowerCase());
      if (!target) { showNotice(`No bot named "${name}"`, true); return; }
      const res = await api.invoke("profile:reset", target.id);
      if (!res.ok) { showNotice(res.error, true); return; }
      invalidateBotContext(target.id);
      showNotice(`@${target.name}: session memory reset. Context will replay from recent chat on the next message.`);
      setTimeout(hideNotice, 8000);
  } },
  { title: "Import bots from JSON", kw: "bots import json profiles", run: () => importBots() },
  { title: "Export chat as markdown", kw: "export save markdown download", run: () => exportChat() },
  { title: "Open shell panel", kw: "terminal shell command run", run: () => { toggleDock(true); document.querySelector('.dock-tab[data-tab="shell"]').click(); } },
  { title: "Show files touched this session", kw: "changed files activity edits session", run: () => {
    toggleDock(true);
    document.querySelector('.dock-tab[data-tab="files"]').click();
    if (!state.fileActivity.size) showNotice("No files touched yet this session.");
  } },
];

let paletteSel = 0;
let paletteFiltered = [];

function paletteActions() {
  const acts = [...PALETTE_ACTIONS];
  for (const p of state.profiles) {
    acts.push({ title: `Mention @${p.name}`, kw: "bot profile mention", run: () => mentionProfile(p) });
    if (p.worktree) {
      acts.push({ title: `Merge @${p.name} worktree into main`, kw: "worktree merge branch git", run: () => mergeWorktree(p) });
      acts.push({ title: `Show @${p.name} worktree diff`, kw: "worktree diff git patch preview", run: async () => {
        const res = await api.invoke("profile:worktree:diff", p.id);
        if (!res.ok) { showNotice(res.error, true); return; }
        toggleDock(true);
        document.querySelector('.dock-tab[data-tab="preview"]').click();
        $("preview-title").textContent = `@${p.name} worktree diff`;
        $("preview-content").innerHTML = "";
        const pre = document.createElement("pre");
        pre.textContent = res.data || "(no changes)";
        $("preview-content").appendChild(pre);
      } });
      acts.push({ title: `Show @${p.name} worktree changes`, kw: "worktree status git diff", run: async () => {
        const res = await api.invoke("profile:worktree:status", p.id);
        if (!res.ok) { showNotice(res.error, true); return; }
        const changes = res.data.changes ?? [];
        showNotice(changes.length ? `@${p.name} changed: ${changes.join(", ")}` : `@${p.name}: worktree is clean`);
        setTimeout(hideNotice, 8000);
      } });
    }
  }
  for (const s of state.sessions.slice(0, 12)) {
    acts.push({ title: `Open session: ${(s.firstMessage || s.id).slice(0, 60)}`, kw: "resume history", run: () => openSession(s.path) });
  }
  for (const f of state.recentFiles ?? []) {
    acts.push({ title: `Preview file: ${f}`, kw: "recent file open view", run: () => { toggleDock(true); openPreview(f); } });
  }
  return acts;
}

function openPalette() {
  $("palette-backdrop").classList.remove("hidden");
  $("palette-input").value = "";
  paletteSel = 0;
  renderPalette("");
  $("palette-input").focus();
}
function closePalette() { $("palette-backdrop").classList.add("hidden"); }

function renderPalette(query) {
  const q = query.toLowerCase();
  paletteFiltered = paletteActions().filter((a) =>
    !q || a.title.toLowerCase().includes(q) || a.kw.includes(q));
  paletteSel = Math.min(paletteSel, Math.max(0, paletteFiltered.length - 1));
  const list = $("palette-list");
  list.innerHTML = "";
  paletteFiltered.forEach((a, i) => {
    const b = document.createElement("button");
    b.className = "palette-item" + (i === paletteSel ? " sel" : "");
    b.innerHTML = `<span>${esc(a.title)}</span>${a.key ? `<span class="pk">${a.key}</span>` : ""}`;
    b.addEventListener("click", () => { closePalette(); a.run(); });
    list.appendChild(b);
  });
  if (!paletteFiltered.length) list.innerHTML = '<div class="palette-empty">No matching commands</div>';
}

let findTimer = null;
$("palette-input").addEventListener("input", (e) => {
  const val = e.target.value;
  if (val.toLowerCase().startsWith("find:")) {
    const term = val.slice(5).trim();
    clearTimeout(findTimer);
    findTimer = setTimeout(async () => {
      if (term.length < 2) { renderPalette(""); return; }
      const list = $("palette-list");
      list.innerHTML = '<div class="palette-empty">searching transcripts…</div>';
      const addResult = (icon, title, snippet, run) => {
        const b = document.createElement("button");
        b.className = "palette-item";
        b.innerHTML = `<span>${icon} ${esc(title)}</span>`;
        b.addEventListener("click", () => { closePalette(); run(); });
        const tip = document.createElement("div");
        tip.className = "find-snippet";
        if (String(snippet).startsWith("__HTML__")) {
          tip.innerHTML = DOMPurify.sanitize(String(snippet).slice(8), { ALLOWED_TAGS: ["mark"] });
        } else {
          tip.textContent = snippet;
        }
        b.appendChild(tip);
        list.appendChild(b);
        paletteFiltered.push({ title, run });
      };
      const hl = (s) => highlightSnippet(s, term);
      const res = await api.invoke("sessions:search", term);
      paletteFiltered = [];
      list.innerHTML = "";
      if (!res.ok) { list.innerHTML = `<div class="palette-empty">${esc(res.error)}</div>`; return; }
      for (const m of res.data.matches ?? []) {
        const when = m.modified ? new Date(m.modified).toLocaleDateString([], { month: "short", day: "numeric" }) : "";
        const folder = m.folder ? `  · ${m.folder}` : "";
        addResult("📄", `${m.title}${when ? "  (" + when + ")" : ""}`, `__HTML__${hl(m.snippet)}${folder ? "  · " + esc(folder) : ""}`, () => openSession(m.path));
      }
      // group chat history lives outside session files
      const needle = term.toLowerCase();
      for (const m of groupLog) {
        if (paletteFiltered.length >= 12) break;
        const hay = `${m.name ?? "user"}: ${m.text}`.toLowerCase();
        if (!hay.includes(needle)) continue;
        const idx2 = hay.indexOf(needle);
        const snippet = `${m.name ?? "user"}: ${m.text.slice(Math.max(0, idx2 - 40), idx2 + 100)}`;
        addResult("💬", `group chat — ${m.name ?? "user"}`, snippet, async () => {
          if (state.view !== "group") setView("group");
          await new Promise((r) => setTimeout(r, 250));
          const needle = (m.text ?? "").slice(0, 60);
          const target = [...tInner.querySelectorAll(".msg")].find((el) =>
            (el.dataset.searchText ?? el.innerText).includes(needle.slice(0, 30)));
          if (target) {
            target.scrollIntoView({ block: "center" });
            target.style.transition = "background 0.4s";
            target.style.background = "rgba(124,108,240,0.18)";
            setTimeout(() => { target.style.background = ""; }, 1200);
          }
        });
        if (paletteFiltered.length >= 6) break;
      }
      // bot name matches → quick mention actions
      for (const p of state.profiles) {
        if (paletteFiltered.length >= 12) break;
        if (!p.name.toLowerCase().includes(needle)) continue;
        addResult("🤖", `Mention @${p.name} — ${p.modelLabel ?? "default model"}`,
          (p.persona ?? "").replace(/\s+/g, " ").slice(0, 90),
          () => { if (state.view !== "main") setView("main"); mentionProfile(p); });
      }
      // DM histories also live outside session files
      if (typeof dmLogs !== "undefined") {
        for (const [pid, log] of dmLogs) {
          if (paletteFiltered.length >= 12) break;
          const p = profileById(pid);
          for (let i = log.length - 1; i >= 0; i--) {
            const m = log[i];
            const hay = m.text.toLowerCase();
            if (!hay.includes(needle)) continue;
            const idx2 = hay.indexOf(needle);
            const snippet = `${m.role === "user" ? "you" : p?.name ?? "bot"}: ${m.text.slice(Math.max(0, idx2 - 40), idx2 + 100)}`;
            addResult("💬", `DM with ${p?.name ?? pid}`, `__HTML__${hl(snippet)}`, async () => {
              await openBotDm(p);
              scrollToDmMatch(p, term);
            });
            break; // first match per DM
          }
        }
      }
      if (!paletteFiltered.length) list.innerHTML = '<div class="palette-empty">no transcript matches</div>';
    }, 300);
    return;
  }
  paletteSel = 0; renderPalette(val.trim());
});
$("palette-input").addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown") { e.preventDefault(); paletteSel = Math.min(paletteSel + 1, paletteFiltered.length - 1); renderPalette($("palette-input").value.trim()); }
  else if (e.key === "ArrowUp") { e.preventDefault(); paletteSel = Math.max(paletteSel - 1, 0); renderPalette($("palette-input").value.trim()); }
  else if (e.key === "Enter") { e.preventDefault(); const a = paletteFiltered[paletteSel]; if (a) { closePalette(); a.run(); } }
  else if (e.key === "Escape") closePalette();
});
$("palette-backdrop").addEventListener("mousedown", (e) => {
  if (e.target === $("palette-backdrop")) closePalette();
});

/* ================= bots import/export ================= */
async function exportBots() {
  const res = await api.invoke("bots:export");
  if (res.ok && res.data) showNotice(`Exported ${res.data.count} bots to ${res.data.saved}`);
  else if (!res.ok) showNotice(res.error, true);
}

async function importBots() {
  const res = await api.invoke("bots:import");
  if (res.ok && res.data) { showNotice(`Imported ${res.data.imported} bots`); refreshProfiles(); }
  else if (!res.ok) showNotice(res.error, true);
}

/* ================= TTS + fan-out buttons ================= */
$("tts-btn").addEventListener("click", () => {
  state.tts = !state.tts;
  $("tts-btn").classList.toggle("on", state.tts);
  $("tts-btn").textContent = state.tts ? "🔊 TTS" : "🔇 TTS";
  if (!state.tts) stopSpeaking();
  try { localStorage.setItem("pd_tts", state.tts ? "1" : "0"); } catch {}
});
try { if (localStorage.getItem("pd_tts") === "1") $("tts-btn").click(); } catch {}

/* theme toggle */
function setTheme(light) {
  document.body.classList.toggle("light", light);
  $("theme-toggle").textContent = light ? "🌙" : "☀️";
  try { localStorage.setItem("pd_theme", light ? "light" : "dark"); } catch {}
}
try { setTheme(localStorage.getItem("pd_theme") === "light"); } catch {}
$("theme-toggle").addEventListener("click", () => setTheme(!document.body.classList.contains("light")));

/* desktop notifications */
let notifyOn = true;
try { notifyOn = localStorage.getItem("pd_notify") !== "0"; } catch {}
function setNotify(on) {
  notifyOn = on;
  $("notify-btn").classList.toggle("on", on);
  $("notify-btn").textContent = on ? "🔔" : "🔕";
  try { localStorage.setItem("pd_notify", on ? "1" : "0"); } catch {}
}
setNotify(notifyOn);
$("notify-btn").addEventListener("click", () => setNotify(!notifyOn));

function notifyDone(title, body) {
  if (!notifyOn) return;
  api.invoke("notify", { title, body });
  // subtle completion chime (WebAudio, no assets needed)
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(1320, ctx.currentTime + 0.12);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.35);
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.35);
    setTimeout(() => ctx.close(), 500);
  } catch { /* audio unavailable */ }
}

$("fanout-toggle").addEventListener("click", () => {
  state.fanout = state.fanout === "round" ? "parallel" : "round";
  $("fanout-toggle").textContent = state.fanout === "parallel" ? "⇉ Parallel" : "↻ Round";
  $("fanout-toggle").classList.toggle("active", state.fanout === "parallel");
  $("synth-toggle").classList.toggle("hidden", !state.view || state.view !== "group" || state.fanout !== "parallel");
});

let synthOn = false;
try { synthOn = localStorage.getItem("pd_synth") === "1"; } catch {}
$("synth-toggle").classList.toggle("active", synthOn);
state.synthesis = synthOn;
$("synth-toggle").addEventListener("click", () => {
  synthOn = !synthOn;
  state.synthesis = synthOn;
  $("synth-toggle").classList.toggle("active", synthOn);
  try { localStorage.setItem("pd_synth", synthOn ? "1" : "0"); } catch {}
});

/* ================= welcome overlay ================= */
function maybeShowWelcome() {
  try {
    if (localStorage.getItem("pd_welcomed") === "1") return;
    if (state.sessions.length > 3) { localStorage.setItem("pd_welcomed", "1"); return; }
  } catch { return; }
  const el = document.createElement("div");
  el.className = "modal-backdrop";
  el.innerHTML = `<div class="modal welcome">
    <div class="modal-title">Welcome to prime-agent desktop 👋</div>
    <p class="welcome-p">A native GUI for your prime-agent CLI — same auth, models, and sessions.</p>
    <ul class="welcome-list">
      <li>💬 Chat with streaming replies, tools, and thinking</li>
      <li>🤖 Create <b>bots</b> (bottom-left) with their own model & persona — mention them with <b>@Name</b>, run them in parallel, or in git worktrees</li>
      <li>🗂 Browse and preview project files in the dock (Ctrl+B), with a real terminal</li>
      <li>⌨️ Ctrl+K for everything, ? for shortcuts</li>
    </ul>
    <div class="modal-actions">
      <button class="btn ghost" id="welcome-bot">Create a bot</button>
      <button class="btn primary" id="welcome-ok">Start chatting</button>
    </div></div>`;
  document.body.appendChild(el);
  const close = () => { el.remove(); try { localStorage.setItem("pd_welcomed", "1"); } catch {} };
  el.querySelector("#welcome-ok").addEventListener("click", close);
  el.querySelector("#welcome-bot").addEventListener("click", () => { close(); openProfileModal(); });
}

/* ================= shortcut cheat-sheet ================= */
function toggleCheatSheet(show) {
  let el = $("cheatsheet");
  if (!el) {
    el = document.createElement("div");
    el.id = "cheatsheet";
    el.className = "modal-backdrop";
    el.innerHTML = `<div class="modal"><div class="modal-title">Keyboard shortcuts</div>
      <table class="keys">
        <tr><td>Ctrl+K</td><td>Command palette</td></tr>
        <tr><td>Ctrl+F</td><td>Search conversation</td></tr>
        <tr><td>Ctrl+N</td><td>New chat</td></tr>
        <tr><td>Ctrl+G</td><td>Group chat view</td></tr>
        <tr><td>Ctrl+B</td><td>Workspace panel</td></tr>
        <tr><td>Ctrl+S</td><td>Export chat as markdown</td></tr>
        <tr><td>Ctrl+Shift+R</td><td>Reload the interface</td></tr>
        <tr><td>Esc</td><td>Close overlays (stops agent only outside the composer)</td></tr>
        <tr><td>@</td><td>Mention a bot (autocomplete)</td></tr>
      </table>
      <div class="modal-actions"><button class="btn ghost" id="cs-close">Close</button></div></div>`;
    document.body.appendChild(el);
    el.addEventListener("mousedown", (e) => { if (e.target === el) el.remove(); });
    el.querySelector("#cs-close").addEventListener("click", () => el.remove());
  } else if (!show) el.remove();
}


let lastZoomSave = 0;
function persistZoomSoon() {
  const now = Date.now();
  if (now - lastZoomSave < 400) return;
  lastZoomSave = now;
  setTimeout(() => {
    try { localStorage.setItem("pd_zoom", String(api.setZoom(0) === null ? "" : api.getZoom?.() ?? "")); } catch {}
  }, 500);
}
if (!api.getZoom) { /* older preload: skip persistence */ }

/* zoom persistence */
function saveZoomSoon() {
  clearTimeout(saveZoomSoon._t);
  saveZoomSoon._t = setTimeout(() => {
    try { localStorage.setItem("pd_zoom", String(api.getZoomLevel() ?? 0)); } catch {}
  }, 400);
}
function restoreZoom() {
  try {
    const z = parseFloat(localStorage.getItem("pd_zoom") ?? "0");
    if (z && Number.isFinite(z)) api.setZoom(z - (api.getZoomLevel() ?? 0));
  } catch {}
}

/* ================= keyboard shortcuts ================= */
window.addEventListener("keydown", (e) => {
  const mod = e.ctrlKey || e.metaKey;
  if (!mod) {
    if (e.key === "Escape") {
      const cs = $("cheatsheet");
      if (cs) { cs.remove(); return; }
      if (!$("palette-backdrop").classList.contains("hidden")) { closePalette(); return; }
      if (!$("modal-backdrop").classList.contains("hidden")) { closeProfileModal(); return; }
      if (!$("search-bar").classList.contains("hidden")) { toggleSearch(false); return; }
      if (state.streaming && document.activeElement !== input) $("stop-btn").click();
    }
    if (e.key === "?" && !e.ctrlKey && !e.metaKey && document.activeElement !== input) {
      e.preventDefault();
      toggleCheatSheet();
    }
    return;
  }
  const k = e.key.toLowerCase();
  if (k === "s") { e.preventDefault(); exportChat(); }
  else if (k === "r" && e.shiftKey) { e.preventDefault(); location.reload(); }
  else if (k === "=" || k === "+") { e.preventDefault(); api.setZoom(0.5); saveZoomSoon(); }
  else if (k === "-") { e.preventDefault(); api.setZoom(-0.5); saveZoomSoon(); }
  else if (k === "0") { e.preventDefault(); api.setZoom(0); saveZoomSoon(); }
  else if (k === "k") { e.preventDefault(); openPalette(); }
  else if (k === "f" && !$("search-bar").classList.contains("hidden")) { e.preventDefault(); $("search-input").focus(); }
  else if (k === "f") { e.preventDefault(); toggleSearch(true); }
  else if (k === "n") { e.preventDefault(); $("new-chat").click(); }
  else if (k === "g") { e.preventDefault(); $("group-toggle").click(); }
  else if (e.key === "Tab" && !e.shiftKey) {
    e.preventDefault();
    const idx = state.sessions.findIndex((s) => s.path === state.sessionFile);
    const next = state.sessions[(idx + 1) % state.sessions.length];
    if (next) openSession(next.path);
  }
  else if (e.key === "Tab" && e.shiftKey) {
    e.preventDefault();
    const idx = state.sessions.findIndex((s) => s.path === state.sessionFile);
    const prev = state.sessions[(idx - 1 + state.sessions.length) % state.sessions.length];
    if (prev) openSession(prev.path);
  }
  else if (k === "b") { e.preventDefault(); toggleDock(); }
});

