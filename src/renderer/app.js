/* prime-desktop renderer */
const $ = (id) => document.getElementById(id);
const transcript = $("transcript");
const tInner = document.createElement("div");
tInner.className = "t-inner";
transcript.appendChild(tInner);

const state = {
  ready: false,
  streaming: false,
  cwd: null,
  sessionId: null,
  sessions: [],
  models: [],
  liveAssistant: null,   // { el, textEl, thinkEl, text, think }
  liveTools: new Map(),  // toolCallId -> { el, bodyEl, statusEl }
  profiles: [],          // bot profiles
  liveProfiles: new Map(), // profileId -> live assistant block
  roundQueue: [],        // profile ids waiting to respond in a group round
  roundActive: false,
  activeProfileId: null,
  view: "main",          // "main" | "group"
  mainMessages: [],      // cached main-session messages for view switching
  fanout: "round",       // "round" | "parallel"
  synthesis: false,      // auto synthesis pass after parallel fan-out
  fanoutStartIdx: 0,     // groupLog index where the current fan-out began
  parallelPending: new Set(), // profile ids still working in parallel mode
  usage: { input: 0, output: 0, cost: 0, requests: 0 },
  usageBySpeaker: new Map(), // name -> {input, output, cost, requests}
  tts: false,
  dockTab: "files",
  attachments: [],     // { name, dataUrl } pending composer images
  recentFiles: [],     // recently previewed paths for the palette
  fileActivity: new Set(), // paths touched by tools this session
};

const api = window.primeDesktop;

/* ---------- markdown ---------- */
marked.setOptions({ breaks: true, gfm: true });
marked.use({
  renderer: {
    code(token) {
      const code = typeof token === "object" ? (token.text ?? "") : String(token ?? "");
      const lang = ((typeof token === "object" ? token.lang : "") || "").split(/\s+/)[0];
      let highlighted = "";
      try {
        highlighted = lang && window.hljs?.getLanguage?.(lang)
          ? window.hljs.highlight(code, { language: lang }).value
          : window.hljs?.highlightAuto(code).value;
      } catch { highlighted = esc(code); }
      const langLabel = lang ? `<span class="code-lang">${esc(lang)}</span>` : "";
      return `<div class="code-wrap">${langLabel}<pre><code class="hljs">${highlighted}</code></pre></div>`;
    },
  },
});
function md(text) {
  return DOMPurify.sanitize(marked.parse(text ?? ""), { ADD_ATTR: ["target"] });
}
const esc = (s) => {
  const d = document.createElement("div");
  d.textContent = s ?? "";
  return d.innerHTML;
};

/* ---------- transcript building ---------- */
function scrollBottom(force) {
  const near = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 160;
  if (near || force) transcript.scrollTop = transcript.scrollHeight;
  $("scroll-bottom").classList.toggle("hidden", near);
}

$("scroll-bottom").addEventListener("click", () => {
  transcript.scrollTop = transcript.scrollHeight;
  $("scroll-bottom").classList.add("hidden");
});

function relTime(ts) {
  const d = Date.now() - new Date(ts).getTime();
  const m = Math.floor(d / 60000);
  if (m < 1) return "just now";
  if (m < 60) return m + "m ago";
  const h = Math.floor(m / 60);
  if (h < 24) return h + "h ago";
  const days = Math.floor(h / 24);
  if (days < 7) return days + "d ago";
  return new Date(ts).toLocaleDateString([], { month: "short", day: "numeric" });
}

function timeStr() {
  return new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function addUserBubble(text, images) {
  const wrap = document.createElement("div");
  wrap.className = "msg msg-user";
  const b = document.createElement("div");
  b.className = "bubble";
  b.title = timeStr();
  b.textContent = text;
  wrap.appendChild(b);
  for (const img of images ?? []) {
    if (!img?.dataUrl) continue;
    const im = document.createElement("img");
    im.src = img.dataUrl;
    im.className = "user-image";
    im.alt = "attachment";
    wrap.appendChild(im);
  }
  tInner.appendChild(wrap);
  scrollBottom(true);
  return b;
}

function ensureLiveAssistant() {
  if (state.liveAssistant) return state.liveAssistant;
  const wrap = document.createElement("div");
  wrap.className = "msg msg-assistant";
  const b = document.createElement("div");
  b.className = "bubble";
  const think = document.createElement("details");
  think.className = "thinking";
  think.innerHTML = "<summary>Thinking…</summary><div class='t-body'></div>";
  const thinkBody = think.querySelector(".t-body");
  const textEl = document.createElement("div");
  b.append(think, textEl);
  wrap.appendChild(b);
  tInner.appendChild(wrap);
  state.liveAssistant = {
    el: wrap, bubble: b, think, thinkBody, textEl, text: "", thinkText: "", thinkOpen: false,
  };
  scrollBottom(true);
  return state.liveAssistant;
}

function renderLiveText(la) {
  la.textEl.innerHTML = la.text ? md(la.text) : "";
  if (la.thinkText) {
    la.thinkBody.textContent = la.thinkText;
    if (!la.thinkOpen) { la.think.open = true; la.thinkOpen = true; }
    la.think.querySelector("summary").textContent = "Thinking";
  }
  scrollBottom(false);
}

function trackUsage(usage, speaker) {
  if (!usage) return;
  state.usage.input += usage.input ?? 0;
  state.usage.output += usage.output ?? 0;
  state.usage.cost += usage.cost?.total ?? 0;
  state.usage.requests += 1;
  if (speaker) {
    const s = state.usageBySpeaker.get(speaker) ?? { input: 0, output: 0, cost: 0, requests: 0 };
    s.input += usage.input ?? 0;
    s.output += usage.output ?? 0;
    s.cost += usage.cost?.total ?? 0;
    s.requests += 1;
    state.usageBySpeaker.set(speaker, s);
  }
  renderUsage();
}

function renderUsage() {
  const u = state.usage;
  const fmt = (n) => n >= 1000 ? (n / 1000).toFixed(1) + "k" : String(n);
  $("usage-stat").textContent = `↑${fmt(u.input)} ↓${fmt(u.output)} · $${u.cost.toFixed(4)}`;
  $("usage-stat").title = `${u.requests} responses this session`;
  // context-window pressure warning
  const ctx = state.modelContext;
  const el = $("usage-stat");
  el.classList.remove("warn", "danger");
  if (ctx && u.input > 0) {
    const pct = u.input / ctx;
    if (pct > 0.9) {
      el.classList.add("danger");
      el.title += ` — context nearly full (${Math.round(pct * 100)}% of ${fmt(ctx)}); run Compact (Ctrl+K)`;
      if (!state.ctxWarned) { state.ctxWarned = true; showNotice("Context window nearly full — consider Compact (Ctrl+K → Compact context)."); }
    } else if (pct > 0.7) {
      el.classList.add("warn");
      el.title += ` — ${Math.round(pct * 100)}% of the ${fmt(ctx)} context window used`;
      state.ctxWarned = false;
    } else {
      state.ctxWarned = false;
    }
  }
}

let ttsQueue = [];
function speakText(text) {
  if (!state.tts || !text?.trim() || !("speechSynthesis" in window)) return;
  try {
    const u = new SpeechSynthesisUtterance(text.replace(/[`*_#>\[\]()]/g, " ").slice(0, 1200));
    u.rate = 1.05;
    speechSynthesis.speak(u);
  } catch { /* TTS unavailable */ }
}

function stopSpeaking() {
  try { speechSynthesis?.cancel(); } catch {}
}

function addCopyMessageButton(bubble, getText) {
  if (bubble.querySelector(".copy-msg-btn")) return;
  const btn = document.createElement("button");
  btn.className = "copy-msg-btn";
  btn.textContent = "copy";
  btn.title = "Copy this message";
  btn.addEventListener("click", async (e) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(getText());
      btn.textContent = "copied!";
      setTimeout(() => { btn.textContent = "copy"; }, 1200);
    } catch {}
  });
  bubble.appendChild(btn);
}

function decorateCodeBlocks(root) {
  for (const pre of root.querySelectorAll("pre")) {
    let wrap = pre.parentElement;
    if (!wrap?.classList.contains("code-wrap")) {
      wrap = document.createElement("div");
      wrap.className = "code-wrap";
      pre.replaceWith(wrap);
      wrap.appendChild(pre);
    }
    if (wrap.querySelector(".copy-btn")) continue;
    const btn = document.createElement("button");
    btn.className = "copy-btn";
    btn.textContent = "copy";
    btn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(pre.textContent ?? "");
        btn.textContent = "copied!";
        setTimeout(() => { btn.textContent = "copy"; }, 1200);
      } catch {}
    });
    wrap.appendChild(btn);
  }
}

function finalizeAssistant(message) {
  const la = state.liveAssistant;
  state.liveAssistant = null;
  if (!la) return;
  trackUsage(message?.usage, "assistant");
  // Re-render authoritatively from the finalized message.
  const parts = Array.isArray(message?.content) ? message.content : [];
  const thinkParts = parts.filter((p) => p.type === "thinking");
  const textParts = parts.filter((p) => p.type === "text");
  const toolParts = parts.filter((p) => p.type === "toolCall" || p.type === "tool_call" || p.type === "tool-use");
  la.bubble.innerHTML = "";
  if (thinkParts.length) {
    const d = document.createElement("details");
    d.className = "thinking";
    d.innerHTML = `<summary>Thinking</summary><div class='t-body'>${esc(thinkParts.map((p) => p.thinking ?? p.text ?? "").join("\n"))}</div>`;
    la.bubble.appendChild(d);
  }
  const textHtml = textParts.map((p) => md(p.text)).join("");
  if (textHtml) {
    const t = document.createElement("div");
    t.innerHTML = textHtml;
    la.bubble.appendChild(t);
  }
  if (!textHtml && !thinkParts.length && !toolParts.length) {
    la.el.remove();
  }
  decorateCodeBlocks(la.bubble);
  addCopyMessageButton(la.bubble, () => la.bubble.innerText.replace(/^copy\s*/, ""));
  const u = message?.usage;
  if (u) {
    la.bubble.title = `↑${u.input ?? 0} ↓${u.output ?? 0} tokens · $${(u.cost?.total ?? 0).toFixed(4)}`;
  }
  speakText(textParts.map((p) => p.text).join("\n"));
  scrollBottom(false);
}

const DIFF_TOOLS = new Set(["edit", "write", "writefile", "patch", "replace", "create_file", "edit_file"]);
const FILE_TOOLS = new Set([...DIFF_TOOLS, "read", "readfile", "ls", "glob", "grep", "bash"]);

// Extract plausible file paths from tool args.
function extractPaths(args) {
  const out = new Set();
  const walk = (v) => {
    if (typeof v === "string") {
      if (v.includes("/") || /\.[a-z0-9]{1,6}$/i.test(v)) {
        for (const m of v.matchAll(/[\w.\-/@+]{2,200}/g)) {
          if (/\.[a-z0-9]{1,6}$/i.test(m[0]) && !m[0].startsWith("http")) out.add(m[0]);
        }
      }
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(args);
  return [...out].slice(0, 5);
}

function trackFileActivity(toolName, args) {
  if (!FILE_TOOLS.has((toolName ?? "").toLowerCase())) return;
  for (const p of extractPaths(args)) {
    state.fileActivity.delete(p);
    state.fileActivity.add(p); // keep insertion order, dedupe
  }
  if (state.fileActivity.size > 100) {
    const first = state.fileActivity.values().next().value;
    state.fileActivity.delete(first);
  }
}
function renderToolResult(card, text, isError) {
  const isDiffLike = DIFF_TOOLS.has((card.toolName ?? "").toLowerCase()) ||
    /^\s*(---|\+\+\+|@@)/m.test((text ?? "").slice(0, 400));
  if (!isDiffLike || !text || text.length > 20000) {
    card.bodyEl.textContent = text;
    return;
  }
  card.bodyEl.innerHTML = "";
  for (const line of text.split("\n").slice(-400)) {
    const div = document.createElement("div");
    if (/^\+[^+]/.test(line) || /^\+\+\+/.test(line)) div.className = "diff-add";
    else if (/^-[^-]/.test(line) || /^---/.test(line)) div.className = "diff-del";
    else if (/^@@/.test(line)) div.className = "diff-hunk";
    div.textContent = line;
    card.bodyEl.appendChild(div);
  }
}

function upsertToolCard(toolCallId, toolName, mutate) {
  let card = state.liveTools.get(toolCallId);
  if (!card || !card.el.isConnected) {
    const d = document.createElement("details");
    d.className = "tool-card";
    const status = document.createElement("span");
    status.className = "tool-status running";
    status.textContent = "running…";
    d.innerHTML = `<summary><span class="tool-name">${esc(toolName)}</span><span class="tool-arg"></span></summary><div class="tool-body"></div>`;
    d.querySelector("summary").appendChild(status);
    tInner.appendChild(d);
    card = { el: d, bodyEl: d.querySelector(".tool-body"), statusEl: status, argEl: d.querySelector(".tool-arg"), output: "", toolName };
    state.liveTools.set(toolCallId, card);
    scrollBottom(false);
  }
  mutate(card);
  return card;
}

function toolResultPreview(result) {
  try {
    if (result == null) return "";
    if (typeof result === "string") return result;
    if (Array.isArray(result?.content)) {
      return result.content.map((c) => c?.text ?? JSON.stringify(c)).join("\n");
    }
    return JSON.stringify(result, null, 2);
  } catch { return String(result); }
}

let lastMainPrompt = null;

function addSystemNote(text, isError = false) {
  const n = document.createElement("div");
  n.className = isError ? "error-note" : "system-note";
  n.textContent = text;
  if (isError && lastMainPrompt) {
    const retry = document.createElement("button");
    retry.className = "retry-btn";
    retry.textContent = "↻ Retry";
    retry.title = "Re-send your last message";
    retry.addEventListener("click", async () => {
      retry.disabled = true;
      retry.textContent = "retrying…";
      addUserBubble(lastMainPrompt);
      const res = await api.invoke("prompt", lastMainPrompt);
      if (!res.ok) { showNotice(res.error, true); return; }
      setStreaming(true);
    });
    n.appendChild(retry);
  }
  tInner.appendChild(n);
  scrollBottom(false);
}

/* ---------- full render (session load / open) ---------- */
function renderMessages(messages) {
  tInner.innerHTML = "";
  state.liveTools.clear();
  state.liveAssistant = null;
  for (const m of messages ?? []) {
    if (m.role === "user") {
      const text = Array.isArray(m.content)
        ? m.content.filter((c) => c.type === "text").map((c) => c.text).join("\n")
        : (typeof m.content === "string" ? m.content : "");
      const imgs = Array.isArray(m.content)
        ? m.content.filter((c) => c.type === "image").map((c) => ({ dataUrl: `data:${c.mimeType};base64,${c.data}` }))
        : [];
      if (text || imgs.length) addUserBubble(text, imgs);
    } else if (m.role === "assistant") {
      const parts = Array.isArray(m.content) ? m.content : [];
      const think = parts.filter((p) => p.type === "thinking").map((p) => p.thinking ?? "").join("\n");
      const text = parts.filter((p) => p.type === "text").map((p) => p.text).join("\n");
      const calls = parts.filter((p) => p.type === "toolCall" || p.type === "tool_call" || p.type === "tool-use");
      if (!text && !think && !calls.length) continue;
      const la = ensureLiveAssistant();
      la.thinkText = think; la.text = text; la.thinkOpen = false;
      renderLiveText(la);
      la.think.open = false;
      finalizeAssistant({ content: parts });
      decorateCodeBlocks(tInner);
      for (const c of calls) {
        upsertToolCard(c.id ?? Math.random().toString(36).slice(2), c.name ?? "tool", (card) => {
          card.argEl.textContent = summarizeArgs(c.arguments ?? c.args);
          card.bodyEl.textContent = "(result not shown)";
          card.statusEl.textContent = "done";
          card.statusEl.className = "tool-status done";
        });
      }
    }
  }
}

function summarizeArgs(args) {
  try {
    const s = typeof args === "string" ? args : JSON.stringify(args);
    return s && s.length > 90 ? s.slice(0, 90) + "…" : s ?? "";
  } catch { return ""; }
}

/* ---------- event handling ---------- */
function handleEvent(payload) {
  const { event } = payload ?? {};
  if (!event) return;
  if (payload.profileId) { handleProfileEvent(payload.profileId, event); return; }
  switch (event.type) {
    case "message_start": {
      if (event.message?.role === "user") {
        const text = Array.isArray(event.message.content)
          ? event.message.content.filter((c) => c.type === "text").map((c) => c.text).join("\n")
          : "";
        if (text) addUserBubble(text);
      }
      break;
    }
    case "message_update": {
      const ev = event.assistantMessageEvent;
      if (!ev) break;
      const la = ensureLiveAssistant();
      if (ev.type === "text_delta") { la.text += ev.delta ?? ""; renderLiveText(la); }
      else if (ev.type === "thinking_delta") { la.thinkText += ev.delta ?? ""; renderLiveText(la); }
      else if (ev.type === "text_end" || ev.type === "thinking_end") { renderLiveText(la); }
      break;
    }
    case "message_end": {
      if (event.message?.role === "assistant") finalizeAssistant(event.message);
      break;
    }
    case "tool_execution_start": {
      trackFileActivity(event.toolName, event.args);
      upsertToolCard(event.toolCallId, event.toolName, (card) => {
        card.argEl.textContent = summarizeArgs(event.args);
        card.bodyEl.textContent = "";
        card.statusEl.textContent = "running…";
        card.statusEl.className = "tool-status running";
      });
      break;
    }
    case "tool_execution_update": {
      upsertToolCard(event.toolCallId, event.toolName, (card) => {
        card.bodyEl.textContent = toolResultPreview(event.partialResult).slice(-4000);
      });
      break;
    }
    case "tool_execution_end": {
      upsertToolCard(event.toolCallId, event.toolName, (card) => {
        renderToolResult(card, toolResultPreview(event.result).slice(-8000) || "(no output)", event.isError);
        card.statusEl.textContent = event.isError ? "error" : "done";
        card.statusEl.className = "tool-status " + (event.isError ? "error" : "done");
      });
      break;
    }
    case "bash_start": {
      const id = event.runId ?? "bash";
      upsertToolCard(id, "bash", (card) => {
        card.bodyEl.textContent = `$ ${event.command}`;
        card.statusEl.textContent = "running…";
        card.statusEl.className = "tool-status running";
      });
      break;
    }
    case "bash_output": {
      upsertToolCard("bash", "bash", (card) => {
        card.output += event.chunk ?? "";
        card.bodyEl.textContent = card.output.slice(-8000);
      });
      break;
    }
    case "bash_end": {
      upsertToolCard(event.runId ?? "bash", "bash", (card) => {
        card.statusEl.textContent = event.cancelled ? "cancelled" : `exit ${event.exitCode ?? "?"}`;
        card.statusEl.className = "tool-status " + (event.exitCode ? "error" : "done");
      });
      break;
    }
    case "agent_start": {
      setStreaming(true);
      break;
    }
    case "agent_end": {
      setStreaming(false);
      refreshSessions();
      if (!document.hasFocus()) notifyDone("prime-agent finished", "Your agent completed the task.");
      break;
    }
    case "auto_retry_start": {
      showNotice(`Provider error, retrying (${event.attempt}/${event.maxAttempts}): ${event.errorMessage ?? ""}`);
      break;
    }
    case "auto_retry_end": {
      if (event.success) hideNotice();
      else showNotice(`All ${event.attempt} retries failed.`, true);
      break;
    }
    case "compaction_start": {
      showNotice("Compacting context…");
      break;
    }
    case "compaction_end": {
      hideNotice();
      addSystemNote(event.aborted ? "Compaction aborted" : "Context compacted");
      break;
    }
    case "thinking_level_changed": {
      $("thinking-select").value = event.level ?? "medium";
      break;
    }
    case "session_info_changed": {
      refreshSessions();
      break;
    }
    case "host_error": {
      if (payload.profileId) { handleProfileEvent(payload.profileId, event); return; }
      showNotice(event.message ?? "Unknown host error", true);
      setStreaming(false);
      break;
    }
  }
}

/* ---------- state / chrome ---------- */
function updateWindowTitle() {
  try {
    const base = "prime-agent";
    const sess = state.sessionName || (state.mainMessages?.[0] ? String(state.mainMessages[0].content?.filter?.((c) => c.type === "text").map((c) => c.text).join(" ") || "").slice(0, 40) : "");
    document.title = (state.streaming ? "● " : "") + base + (sess ? ` — ${sess}` : "");
  } catch {}
}

function setStreaming(v) {
  state.streaming = v;
  updateWindowTitle();
  $("stop-btn").classList.toggle("hidden", !v);
  $("send-btn").classList.toggle("hidden", v);
  updateStatusDot();
  if (!v) { const i = $("input"); i.focus(); }
}

function updateStatusDot() {
  const d = $("conn-status");
  d.className = "status-dot " + (!state.ready ? "starting" : state.streaming ? "busy" : "ready");
  d.title = !state.ready ? "connecting" : state.streaming ? "working" : "idle";
}

function showNotice(text, isError = false) {
  const n = $("notice");
  n.textContent = text;
  n.classList.remove("hidden");
  n.classList.toggle("error", isError);
}
function hideNotice() { $("notice").classList.add("hidden"); }

function applyState(s) {
  if (!s?.ok) return;
  if (s.sessionId && s.sessionId !== state.sessionId) {
    state.usage = { input: 0, output: 0, cost: 0, requests: 0 };
    state.usageBySpeaker = new Map();
    state.fileActivity = new Set();
    state.ctxWarned = false;
    renderUsage();
  }
  state.cwd = s.cwd;
  state.sessionId = s.sessionId;
  state.sessionFile = s.sessionFile;
  state.sessionName = s.sessionName ?? null;
  updateWindowTitle();
  $("cwd-label").textContent = s.cwd ?? "";
  $("cwd-chip").textContent = s.cwd ?? "~";
  $("cwd-chip").title = s.cwd ?? "";
  if (s.model) {
    const sel = $("model-select");
    const val = `${s.model.provider}::${s.model.id}`;
    if ([...sel.options].some((o) => o.value === val)) sel.value = val;
  }
  if (s.thinkingLevel) $("thinking-select").value = s.thinkingLevel;
  state.modelContext = s.model?.contextWindow ?? null;
  state.streaming = !!s.isStreaming;
  setStreaming(state.streaming);
  markActiveSession();
}

/* ---------- data loading ---------- */
async function refreshState() {
  const res = await api.invoke("state:get");
  if (res.ok) applyState(res.data);
}

function getPinned() {
  try { return new Set(JSON.parse(localStorage.getItem("pd_pinned") ?? "[]")); } catch { return new Set(); }
}

function togglePin(path) {
  const pinned = getPinned();
  if (pinned.has(path)) pinned.delete(path); else pinned.add(path);
  try { localStorage.setItem("pd_pinned", JSON.stringify([...pinned])); } catch {}
  refreshSessions();
}

async function refreshSessions() {
  const res = await api.invoke("sessions:list");
  if (!res.ok) return;
  state.sessions = res.data ?? [];
  const list = $("session-list");
  list.innerHTML = "";
  const pinned = getPinned();
  const sorted = [...state.sessions].sort((a, b) =>
    (pinned.has(b.path) ? 1 : 0) - (pinned.has(a.path) ? 1 : 0));
  for (const s of sorted) {
    const b = document.createElement("button");
    b.className = "session-item";
    b.dataset.path = s.path;
    const title = s.name || s.firstMessage || s.id?.slice(0, 8) || "(untitled)";
    const when = s.modified ? relTime(s.modified) : "";
    const isPinned = pinned.has(s.path);
    if (isPinned) b.classList.add("pinned");
    b.innerHTML = `<span class="s-title">${isPinned ? "📌 " : ""}${esc(title)}</span><span class="s-meta">${esc(when)}</span>` +
      `<span class="pin-btn" title="${isPinned ? "Unpin" : "Pin to top"}">${isPinned ? "📍" : "📌"}</span>`;
    b.querySelector(".pin-btn").addEventListener("click", (e) => {
      e.stopPropagation();
      togglePin(s.path);
    });
    b.addEventListener("click", () => openSession(s.path));
    list.appendChild(b);
  }
  markActiveSession();
}

function markActiveSession() {
  for (const el of $("session-list").children) {
    el.classList.toggle("active", !!state.sessionId && el.dataset.path === state.sessionFile);
  }
}

async function refreshModels() {
  const res = await api.invoke("models:list");
  if (!res.ok) return;
  state.models = res.data ?? [];
  const sel = $("model-select");
  sel.innerHTML = "";
  for (const m of state.models) {
    const o = document.createElement("option");
    o.value = `${m.provider}::${m.id}`;
    o.textContent = `${m.name}`;
    sel.appendChild(o);
  }
}

async function loadMessages() {
  const res = await api.invoke("messages:get");
  if (res.ok) {
    state.mainMessages = res.data ?? [];
    if (state.view === "main") renderMessages(state.mainMessages);
  }
}

function setView(view) {
  state.view = view;
  $("group-toggle").classList.toggle("active", view === "group");
  $("fanout-toggle").classList.toggle("hidden", view !== "group");
  $("synth-toggle").classList.toggle("hidden", view !== "group" || state.fanout !== "parallel");
  if (view === "group") {
    tInner.innerHTML = "";
    state.liveAssistant = null;
    state.liveTools.clear();
    renderGroupLog();
  } else {
    tInner.innerHTML = "";
    state.liveProfiles.clear();
    renderMessages(state.mainMessages);
  }
  input.placeholder = view === "group"
    ? "Message the bots…  (@Name to address specific bots, none = all bots reply)"
    : "Message prime-agent…  (Enter to send, Shift+Enter for newline)";
}

async function openSession(p) {
  if (state.streaming && !confirm("Agent is working. Switch session anyway?")) return;
  if (state.view !== "main") setView("main");
  const res = await api.invoke("session:open", p);
  if (!res.ok) { showNotice(res.error, true); return; }
  state.sessionFile = p;
  applyState(res.data);
  hideNotice();
  await loadMessages();
  refreshSessions();
}

/* ---------- composer ---------- */
const input = $("input");
function autoresize() {
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, 180) + "px";
}
input.addEventListener("input", () => { autoresize(); onInputChange(); });
input.addEventListener("keydown", (e) => {
  if (mentionState.open) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const n = mentionState.matches.length;
      mentionState.sel = (mentionState.sel + (e.key === "ArrowDown" ? 1 : n - 1)) % n;
      showMentionMenu();
      return;
    }
    if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      completeMention(mentionState.matches[mentionState.sel]);
      return;
    }
    if (e.key === "Escape") { hideMentionMenu(); return; }
  }
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    sendPrompt();
  }
});
input.addEventListener("click", hideMentionMenu);
document.addEventListener("click", (e) => {
  if (!$("mention-menu").contains(e.target) && e.target !== input) hideMentionMenu();
});

/* ----- modal + sidebar wiring ----- */
$("add-profile").addEventListener("click", () => openProfileModal());
$("pf-save").addEventListener("click", saveProfileFromModal);
$("pf-cancel").addEventListener("click", closeProfileModal);
$("modal-backdrop").addEventListener("mousedown", (e) => {
  if (e.target === $("modal-backdrop")) closeProfileModal();
});

/* ---------- image attachments ---------- */
const MAX_ATTACHMENTS = 6;

function addAttachment(name, dataUrl) {
  if (state.attachments.length >= MAX_ATTACHMENTS) { showNotice(`Max ${MAX_ATTACHMENTS} images per message`, true); return; }
  state.attachments.push({ name: name || "image", dataUrl });
  renderAttachments();
}

function renderAttachments() {
  const row = $("attachment-row");
  row.innerHTML = "";
  row.classList.toggle("hidden", state.attachments.length === 0);
  state.attachments.forEach((a, i) => {
    const chip = document.createElement("div");
    chip.className = "attach-chip";
    chip.innerHTML = `<img src="${a.dataUrl}" alt="${esc(a.name)}" /><span>${esc(a.name)}</span>` +
      `<button class="rm" title="Remove">✕</button>`;
    chip.querySelector(".rm").addEventListener("click", () => {
      state.attachments.splice(i, 1);
      renderAttachments();
    });
    row.appendChild(chip);
  });
}

function fileToAttachment(file) {
  if (!file.type.startsWith("image/")) return;
  const reader = new FileReader();
  reader.onload = () => addAttachment(file.name, reader.result);
  reader.readAsDataURL(file);
}

function attachmentsToImageContent() {
  return state.attachments.map((a) => {
    const m = a.dataUrl.match(/^data:([^;]+);base64,(.*)$/);
    return m ? { data: m[2], mimeType: m[1] } : null;
  }).filter(Boolean);
}

$("attach-btn").addEventListener("click", () => {
  const inp = document.createElement("input");
  inp.type = "file";
  inp.accept = "image/*";
  inp.multiple = true;
  inp.addEventListener("change", () => {
    for (const f of inp.files ?? []) fileToAttachment(f);
  });
  inp.click();
});
// drag & drop images onto the window
for (const target of [document.body]) {
  target.addEventListener("dragover", (e) => { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; });
  target.addEventListener("drop", (e) => {
    e.preventDefault();
    for (const f of e.dataTransfer?.files ?? []) fileToAttachment(f);
  });
}

input.addEventListener("paste", (e) => {
  for (const item of e.clipboardData?.items ?? []) {
    if (item.type.startsWith("image/")) {
      const f = item.getAsFile();
      if (f) { e.preventDefault(); fileToAttachment(f); }
    }
  }
});

function activeProfiles() {
  return state.profiles.filter((p) => !p.muted);
}

function parseMentions(text) {
  if (/@\ball\b/i.test(text) && state.profiles.length) {
    return (state.view === "group" ? activeProfiles() : state.profiles).map((p) => p.id);
  }
  const found = [];
  const names = [...state.profiles].sort((a, b) => b.name.length - a.name.length);
  let rest = text;
  for (const p of names) {
    const re = new RegExp("@" + p.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
    if (re.test(rest)) {
      found.push(p.id);
      rest = rest.replace(re, "");
    }
  }
  return found;
}

async function sendPrompt() {
  const text = input.value.trim();
  if (!text || !state.ready) return;
  input.value = "";
  autoresize();
  hideNotice();
  hideMentionMenu();

  const images = attachmentsToImageContent();
  state.attachments = [];
  renderAttachments();
  let mentions = parseMentions(text);
  if (state.view === "group" && mentions.length === 0) {
    mentions = activeProfiles().map((p) => p.id);
  }
  if (state.view === "main" && mentions.length === 0) {
    lastMainPrompt = text;
    addUserBubble(text, images);
    const res = await api.invoke("prompt", text, images);
    if (!res.ok) { showNotice(res.error, true); return; }
    setStreaming(true);
    return;
  }
  // Group chat: mentioned bots respond in order, each seeing the conversation.
  addUserBubble(text, images);
  groupLog.push({ role: "user", text, images, ts: Date.now() });
  saveGroupLog();
  state.roundQueue = [];
  state.parallelPending.clear();
  if (state.view === "group" && state.fanout === "parallel") {
    // Orca-style fan-out: every mentioned bot works simultaneously.
    state.fanoutStartIdx = groupLog.length; // replies after this are this round's
    state.parallelPending = new Set(mentions);
    state.roundActive = true;
    setStreaming(true);
    for (const pid of mentions) {
      const ctx = contextForProfile(pid);
      const p = profileById(pid);
      if (!p) continue;
      const prompt = (ctx ? ctx + "\n\n" : "") +
        `You are "${p.name}" in a group chat. Work independently and in parallel with the other bots on the request above. You have full tools and share the working directory. Do your part without waiting for the others.`;
      const res = await api.invoke("profile:prompt", pid, prompt);
      if (!res.ok) {
        showNotice(`@${p.name}: ${res.error}`, true);
        state.parallelPending.delete(pid);
      }
    }
    if (state.parallelPending.size === 0) { state.roundActive = false; setStreaming(false); }
    return;
  }
  state.roundQueue = [...mentions];
  runRound(images);
}

/* ---------- bots / profiles ---------- */
async function refreshProfiles() {
  const res = await api.invoke("profiles:list");
  if (!res.ok) return;
  state.profiles = res.data ?? [];
  renderProfileList();
}

function renderProfileList() {
  const list = $("profile-list");
  list.innerHTML = "";
  for (const p of state.profiles) {
    const b = document.createElement("button");
    b.className = "profile-item";
    b.title = `@${p.name} — ${p.modelLabel || "default model"} (click to mention)`;
    b.innerHTML = `<span class="pf-dot" style="background:${p.color}"></span>
      <span class="pf-name">${esc((p.emoji ?? "") + " " + p.name)}${p.worktree ? ' <span title="Works in its own git worktree">🌿</span>' : ""}</span>
      <span class="pf-model">${esc(p.modelLabel ?? "")}</span>
      <span class="pf-actions">
        ${p.worktree ? '<button data-act="merge" title="Merge worktree changes into the main working tree">⇩</button>' : ""}
        <button data-act="mute" title="${p.muted ? "Unmute bot (include in @all / parallel)" : "Mute bot (excluded from @all / parallel)"}">${p.muted ? "🔇" : "🔊"}</button>
        <button data-act="edit" title="Edit">✎</button>
        <button data-act="del" title="Delete">✕</button>
      </span>`;
    if (p.muted) b.style.opacity = "0.55";
    b.addEventListener("click", (e) => {
      const act = e.target?.dataset?.act;
      if (act === "edit") { openProfileModal(p); return; }
      if (act === "del") { deleteProfile(p); return; }
      if (act === "merge") { mergeWorktree(p); return; }
      if (act === "mute") { toggleMute(p); return; }
      mentionProfile(p);
    });
    list.appendChild(b);
  }
}

function mentionProfile(p) {
  const i = input.selectionStart ?? input.value.length;
  const before = input.value.slice(0, i);
  const after = input.value.slice(i);
  const ins = "@" + p.name + " ";
  input.value = before.replace(/@\w*$/, "") + ins + after;
  input.focus();
  const pos = (before.replace(/@\w*$/, "") + ins).length;
  input.setSelectionRange(pos, pos);
  hideMentionMenu();
  autoresize();
}

function chooseHandoffTarget(source, live) {
  const others = state.profiles.filter((x) => x.id !== source.id);
  if (!others.length) { showNotice("No other bots to hand off to", true); return; }
  const text = live?.textEl?.innerText?.trim();
  if (!text) { showNotice("Nothing to hand off yet", true); return; }
  const menu = document.createElement("div");
  menu.className = "mention-menu";
  menu.style.left = "50%";
  menu.style.transform = "translateX(-50%)";
  menu.style.top = "40%";
  menu.style.bottom = "auto";
  for (const target of others) {
    const b = document.createElement("button");
    b.className = "mention-item";
    b.innerHTML = `<span class="pf-dot" style="background:${target.color}"></span><span>Hand off to ${(target.emoji ?? "") + " " + target.name}</span>`;
    b.addEventListener("mousedown", (e) => {
      e.preventDefault();
      menu.remove();
      input.value = `@${target.name} Please review and continue the work from @${source.name}'s last reply:\n\n${text.slice(0, 4000)}`;
      sendPrompt();
    });
    menu.appendChild(b);
  }
  const close = document.createElement("button");
  close.className = "mention-item";
  close.textContent = "Cancel";
  close.addEventListener("mousedown", (e) => { e.preventDefault(); menu.remove(); });
  menu.appendChild(close);
  document.body.appendChild(menu);
  const dismiss = (e) => { if (!menu.contains(e.target)) { menu.remove(); document.removeEventListener("mousedown", dismiss); } };
  setTimeout(() => document.addEventListener("mousedown", dismiss), 0);
}

async function runSynthesis() {
  const replies = groupLog.slice(state.fanoutStartIdx ?? 0).filter((m) => m.role === "profile");
  const participantIds = replies.map((r) => r.profileId);
  const synth = state.profiles.find((p) => !p.muted && !participantIds.includes(p.id))
    ?? state.profiles.find((p) => !p.muted);
  if (!synth || !replies.length) { state.roundActive = false; setStreaming(false); return; }
  addSystemNote(`✦ @${synth.name} is synthesizing the fan-out results…`);
  state.activeProfileId = synth.id;
  state.roundActive = true;
  setStreaming(true);
  const body = replies.map((r) => `[${r.name}] replied:\n${r.text}`).join("\n\n");
  const prompt = `Several bots just worked IN PARALLEL on the user's request. Their independent results follow.\n\n${body}\n\nYou are "${synth.name}". Compare the results: note agreements, conflicts, and mistakes, then give one merged, actionable recommendation. Be concise.`;
  const res = await api.invoke("profile:prompt", synth.id, prompt);
  if (!res.ok) {
    showNotice(`@${synth.name}: ${res.error}`, true);
    state.roundActive = false;
    state.activeProfileId = null;
    setStreaming(false);
  }
}

async function toggleMute(p) {
  const res = await api.invoke("profiles:save", { ...p, muted: !p.muted });
  if (!res.ok) { showNotice(res.error, true); return; }
  refreshProfiles();
}

async function mergeWorktree(p) {
  if (!confirm(`Merge @${p.name}'s worktree changes into the main working tree?`)) return;
  const res = await api.invoke("profile:worktree:merge", p.id);
  if (!res.ok) { showNotice(`Merge failed: ${res.error}`, true); return; }
  showNotice(`@${p.name}: ${res.data.message}`);
  loadedDirs.clear();
  refreshDock();
  setTimeout(hideNotice, 6000);
}

async function deleteProfile(p) {
  if (!confirm(`Delete bot "${p.name}"? Its chat history in this window stays.`)) return;
  const res = await api.invoke("profiles:delete", p.id);
  if (!res.ok) { showNotice(res.error, true); return; }
  refreshProfiles();
}

/* ----- editor modal ----- */
let editingProfileId = null;

function openProfileModal(p = null) {
  editingProfileId = p?.id ?? null;
  $("profile-modal-title").textContent = p ? `Edit bot — ${p.name}` : "New bot";
  $("pf-emoji").value = p?.emoji ?? "🤖";
  $("pf-name").value = p?.name ?? "";
  $("pf-color").value = p?.color ?? "#7c6cf0";
  $("pf-thinking").value = p?.thinking ?? "medium";
  $("pf-persona").value = p?.persona ?? "";
  $("pf-worktree").checked = !!p?.worktree;
  $("pf-cwd").value = p?.cwd ?? "";
  const sel = $("pf-model");
  sel.innerHTML = '<option value="">(default model)</option>';
  for (const m of state.models) {
    const o = document.createElement("option");
    o.value = `${m.provider}::${m.id}`;
    o.textContent = m.name;
    if (p && p.provider === m.provider && p.modelId === m.id) o.selected = true;
    sel.appendChild(o);
  }
  $("modal-backdrop").classList.remove("hidden");
  $("pf-name").focus();
}

function closeProfileModal() {
  $("modal-backdrop").classList.add("hidden");
  editingProfileId = null;
}

async function saveProfileFromModal() {
  const name = $("pf-name").value.trim();
  if (!name) { $("pf-name").focus(); return; }
  const [provider, modelId] = $("pf-model").value.split("::");
  const modelLabel = $("pf-model").selectedOptions[0]?.textContent ?? null;
  const cfg = {
    id: editingProfileId ?? crypto.randomUUID(),
    name,
    emoji: $("pf-emoji").value.trim() || "🤖",
    color: $("pf-color").value,
    provider: provider || null,
    modelId: modelId || null,
    modelLabel,
    thinking: $("pf-thinking").value,
    persona: $("pf-persona").value,
    worktree: $("pf-worktree").checked,
    cwd: $("pf-cwd").value.trim() || null,
  };
  const res = await api.invoke("profiles:save", cfg);
  if (!res.ok) { showNotice(res.error, true); return; }
  closeProfileModal();
  refreshProfiles();
}

/* ----- mention autocomplete ----- */
let mentionState = { open: false, start: -1, query: "", sel: 0, matches: [] };

function onInputChange() {
  const pos = input.selectionStart ?? 0;
  const before = input.value.slice(0, pos);
  const m = before.match(/(^|\s)@([\w-]*)$/);
  if (!m || state.profiles.length === 0) { hideMentionMenu(); return; }
  const query = m[2].toLowerCase();
  const matches = state.profiles.filter((p) => p.name.toLowerCase().startsWith(query));
  if (!matches.length) { hideMentionMenu(); return; }
  mentionState = { open: true, query, sel: 0, matches };
  showMentionMenu();
}

function showMentionMenu() {
  const menu = $("mention-menu");
  menu.innerHTML = "";
  mentionState.matches.forEach((p, idx) => {
    const b = document.createElement("button");
    b.className = "mention-item" + (idx === mentionState.sel ? " sel" : "");
    b.innerHTML = `<span class="pf-dot" style="background:${p.color}"></span>
      <span>${esc((p.emoji ?? "") + " " + p.name)}</span>
      <span class="pf-model">${esc(p.modelLabel ?? "")}</span>`;
    b.addEventListener("mousedown", (e) => {
      e.preventDefault();
      completeMention(p);
    });
    menu.appendChild(b);
  });
  const rect = input.getBoundingClientRect();
  menu.style.left = rect.left + "px";
  menu.style.bottom = (window.innerHeight - rect.top + 6) + "px";
  menu.classList.remove("hidden");
}

function hideMentionMenu() {
  mentionState.open = false;
  $("mention-menu").classList.add("hidden");
}

function completeMention(p) {
  const pos = input.selectionStart ?? input.value.length;
  const before = input.value.slice(0, pos).replace(/@[\w-]*$/, "@" + p.name + " ");
  input.value = before + input.value.slice(pos);
  input.setSelectionRange(before.length, before.length);
  hideMentionMenu();
  input.focus();
}

/* ----- group chat orchestration ----- */
const GROUP_LOG_KEY = "pd_group_log_v1";
let groupLog = [];
try { groupLog = JSON.parse(localStorage.getItem(GROUP_LOG_KEY) ?? "[]"); } catch { groupLog = []; }
const lastContextIdx = {}; // profileId -> index into groupLog already sent

function saveGroupLog() {
  try {
    localStorage.setItem(GROUP_LOG_KEY, JSON.stringify(groupLog.slice(-400)));
  } catch {}
}

function profileById(id) { return state.profiles.find((p) => p.id === id); }

function contextForProfile(pid) {
  const start = lastContextIdx[pid] ?? Math.max(0, groupLog.length - 12);
  const msgs = groupLog.slice(start);
  lastContextIdx[pid] = groupLog.length;
  if (!msgs.length) return "";
  return "Conversation so far in the group chat:\n" +
    msgs.map((m) => m.role === "user" ? `[user]: ${m.text}` : `[${m.name}]: ${m.text}`).join("\n") +
    "\n(earlier turns you already know are omitted)";
}

async function runRound(images) {
  const pid = state.roundQueue?.shift();
  if (!pid) { state.roundActive = false; setStreaming(state.streaming); return; }
  const p = profileById(pid);
  if (!p) { runRound(images); return; }
  state.roundActive = true;
  state.activeProfileId = pid;
  setStreaming(true);
  const ctx = contextForProfile(pid);
  const prompt = ctx
    ? `${ctx}\n\nYou are "${p.name}", one of several bots in this group chat. Respond to the latest message naturally. You have full tools and share the working directory with the other bots, so you can read and edit project files directly.`
    : `You are "${p.name}" in a group chat with the user. You have full tools and share the working directory with the other bots. Respond to the message.`;
  const res = await api.invoke("profile:prompt", pid, prompt, images);
  if (!res.ok) {
    showNotice(`@${p.name}: ${res.error}`, true);
    state.roundActive = false;
    runRound(images);
  }
}

function ensureProfileAssistant(p) {
  let live = state.liveProfiles.get(p.id);
  if (live && live.el.isConnected) return live;
  const wrap = document.createElement("div");
  wrap.className = "msg msg-assistant msg-profile";
  const badge = document.createElement("div");
  badge.className = "pf-badge";
  badge.innerHTML = `<span class="pf-dot" style="background:${p.color}"></span>${esc((p.emoji ?? "") + " " + p.name)}`;
  const handoff = document.createElement("button");
  handoff.className = "handoff-btn";
  handoff.title = "Hand this reply to another bot to continue the work";
  handoff.textContent = "➦ hand off";
  handoff.addEventListener("click", () => chooseHandoffTarget(p, live));
  badge.appendChild(handoff);
  const b = document.createElement("div");
  b.className = "bubble";
  const textEl = document.createElement("div");
  b.appendChild(textEl);
  wrap.append(badge, b);
  tInner.appendChild(wrap);
  live = { el: wrap, bubble: b, textEl, text: "", tools: new Map() };
  state.liveProfiles.set(p.id, live);
  scrollBottom(true);
  return live;
}

function finalizeProfileMessage(pid, message) {
  const p = profileById(pid);
  const live = state.liveProfiles.get(pid);
  state.liveProfiles.delete(pid);
  if (!live) return;
  const parts = Array.isArray(message?.content) ? message.content : [];
  const text = parts.filter((c) => c.type === "text").map((c) => c.text).join("\n");
  trackUsage(message?.usage, p?.name ?? pid);
  live.textEl.innerHTML = text ? md(text) : "<em>(no text reply)</em>";
  decorateCodeBlocks(live.bubble);
  addCopyMessageButton(live.bubble, () => live.textEl.innerText);
  speakText(text);
  if (p && text) {
    groupLog.push({ role: "profile", profileId: pid, name: p.name, text, ts: Date.now() });
    saveGroupLog();
  }
  scrollBottom(false);
}

function handleProfileEvent(pid, event) {
  const p = profileById(pid);
  switch (event.type) {
    case "message_update": {
      const ev = event.assistantMessageEvent;
      if (!ev || !p) break;
      const live = ensureProfileAssistant(p);
      if (ev.type === "text_delta") { live.text += ev.delta ?? ""; live.textEl.innerHTML = md(live.text); scrollBottom(false); }
      break;
    }
    case "message_end": {
      if (event.message?.role === "assistant") finalizeProfileMessage(pid, event.message);
      break;
    }
    case "tool_execution_start": {
      if (!p) break;
      trackFileActivity(event.toolName, event.args);
      const live = ensureProfileAssistant(p);
      upsertToolCardIn(live, event.toolCallId, event.toolName, (card) => {
        card.argEl.textContent = summarizeArgs(event.args);
        card.statusEl.textContent = "running…";
        card.statusEl.className = "tool-status running";
      });
      break;
    }
    case "tool_execution_end": {
      if (!p) break;
      const live = ensureProfileAssistant(p);
      upsertToolCardIn(live, event.toolCallId, event.toolName, (card) => {
        renderToolResult(card, toolResultPreview(event.result).slice(-8000) || "(no output)", event.isError);
        card.statusEl.textContent = event.isError ? "error" : "done";
        card.statusEl.className = "tool-status " + (event.isError ? "error" : "done");
      });
      break;
    }
    case "agent_end": {
      const p2 = profileById(pid);
      if (state.parallelPending.has(pid)) {
        state.parallelPending.delete(pid);
        if (!document.hasFocus() && p2) notifyDone(`@${p2.name} finished`, `${p2.name} completed its part of the fan-out.`);
        if (state.parallelPending.size === 0 && state.roundQueue.length === 0) {
          if (state.synthesis) { runSynthesis(); return; }
          state.roundActive = false;
          setStreaming(false);
        }
      } else if (state.activeProfileId === pid) {
        if (!document.hasFocus() && p2) notifyDone(`@${p2.name} finished`, `${p2.name} completed its reply.`);
        state.roundActive = false;
        state.activeProfileId = null;
        runRound(); // next mentioned bot, or finishes the round
      }
      break;
    }
    case "host_error": {
      showNotice(`@${p?.name ?? pid}: ${event.message}`, true);
      if (state.parallelPending.has(pid)) {
        state.parallelPending.delete(pid);
        if (state.parallelPending.size === 0 && state.roundQueue.length === 0) { state.roundActive = false; setStreaming(false); }
      } else if (state.activeProfileId === pid) { state.roundActive = false; state.activeProfileId = null; runRound(); }
      break;
    }
  }
}

function upsertToolCardIn(live, toolCallId, toolName, mutate) {
  let card = live.tools.get(toolCallId);
  if (!card || !card.el.isConnected) {
    const d = document.createElement("details");
    d.className = "tool-card";
    const status = document.createElement("span");
    status.className = "tool-status running";
    status.textContent = "running…";
    d.innerHTML = `<summary><span class="tool-name">${esc(toolName)}</span><span class="tool-arg"></span></summary><div class="tool-body"></div>`;
    d.querySelector("summary").appendChild(status);
    live.bubble.appendChild(d);
    card = { el: d, bodyEl: d.querySelector(".tool-body"), statusEl: status, argEl: d.querySelector(".tool-arg"), toolName };
    live.tools.set(toolCallId, card);
    scrollBottom(false);
  }
  mutate(card);
}

function renderGroupLog() {
  if (state.view !== "group") return;
  for (const m of groupLog) {
    if (m.role === "user") addUserBubble(m.text);
    else {
      const p = profileById(m.profileId) ?? { id: m.profileId, name: m.name, color: "#7c6cf0", emoji: "🤖" };
      const live = ensureProfileAssistant(p);
      live.textEl.innerHTML = md(m.text);
      decorateCodeBlocks(live.bubble);
      state.liveProfiles.delete(p.id);
    }
  }
  decorateCodeBlocks(tInner);
  scrollBottom(true);
}

$("new-chat").addEventListener("click", async () => {
  if (state.view === "group") {
    if (groupLog.length && !confirm("Clear the group chat history?")) return;
    groupLog = [];
    for (const k of Object.keys(lastContextIdx)) delete lastContextIdx[k];
    saveGroupLog();
    tInner.innerHTML = "";
    state.liveProfiles.clear();
    return;
  }
  if (state.streaming && !confirm("Agent is working. Start a new chat anyway?")) return;
  const res = await api.invoke("session:new");
  if (!res.ok) { showNotice(res.error, true); return; }
  applyState(res.data);
  renderMessages([]);
  refreshSessions();
});
$("group-toggle").addEventListener("click", () => setView(state.view === "group" ? "main" : "group"));

$("send-btn").addEventListener("click", sendPrompt);
$("stop-btn").addEventListener("click", async () => {
  await api.invoke("abort");
  for (const pid of state.parallelPending) await api.invoke("profile:abort", pid);
  if (state.activeProfileId) await api.invoke("profile:abort", state.activeProfileId);
  state.roundQueue = [];
  state.parallelPending.clear();
  state.roundActive = false;
  state.activeProfileId = null;
});
$("cwd-chip").addEventListener("click", async () => {
  const res = await api.invoke("cwd:set");
  if (res.ok && res.data) {
    applyState(res.data);
    await loadMessages();
    loadedDirs.clear();
    refreshDock();
  }
});
$("compact-btn").addEventListener("click", async () => {
  showNotice("Compacting context…");
  const res = await api.invoke("compact");
  if (!res.ok) showNotice(res.error, true);
  else { hideNotice(); addSystemNote("Context compacted"); }
});
$("thinking-select").addEventListener("change", async (e) => {
  const res = await api.invoke("thinking:set", e.target.value);
  if (!res.ok) showNotice(res.error, true);
});
$("model-select").addEventListener("change", async (e) => {
  const [provider, id] = e.target.value.split("::");
  const res = await api.invoke("model:set", provider, id);
  if (!res.ok) showNotice(res.error, true);
});

/* ---------- global error safety net ---------- */
window.addEventListener("error", (e) => {
  console.error("[prime-desktop]", e.error ?? e.message);
  showNotice(`Renderer error: ${String(e.message ?? "unknown").slice(0, 160)}`, true);
});
window.addEventListener("unhandledrejection", (e) => {
  console.error("[prime-desktop] unhandled rejection:", e.reason);
  showNotice(`Unexpected failure: ${String(e.reason?.message ?? e.reason ?? "unknown").slice(0, 160)}`, true);
});

/* ---------- boot ---------- */
api.onEvent((payload) => {
  if (!payload) return;
  if (payload.event) { handleEvent(payload); return; }
  if (payload.cwd !== undefined) {
    // host:ready — full state snapshot from the main process
    state.ready = true;
    updateStatusDot();
    applyState(payload);
    hideNotice();
    loadMessages();
    return;
  }
  if (payload.message) {
    // host:error
    state.ready = false;
    updateStatusDot();
    showNotice(payload.message, true);
  }
});

(async function boot() {
  updateStatusDot();
  await Promise.all([refreshModels(), refreshSessions(), refreshProfiles()]);
  renderUsage();
  renderGroupLog();
  refreshDock();
  setTimeout(maybeShowWelcome, 1200);
  const res = await api.invoke("state:get");
  if (res.ok && res.data?.cwd) {
    state.ready = true;
    applyState(res.data);
    await loadMessages();
    renderGroupLog();
  }
  // host:ready may arrive after boot if startup was slow; handled via onEvent.
  input.focus();
})();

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
    if (state.dockTab === "files") refreshDock();
    if (state.dockTab === "shell") {
      initXterm().then((ok) => { if (!ok) $("shell-input").focus(); });
    }
  });
}
$("dock-toggle").addEventListener("click", () => toggleDock());
$("dock-close").addEventListener("click", () => toggleDock(false));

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
  { title: "Compact context", kw: "compact summarize", run: () => $("compact-btn").click() },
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

$("palette-input").addEventListener("input", (e) => { paletteSel = 0; renderPalette(e.target.value.trim()); });
$("palette-input").addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown") { e.preventDefault(); paletteSel = Math.min(paletteSel + 1, paletteFiltered.length - 1); renderPalette($("palette-input").value.trim()); }
  else if (e.key === "ArrowUp") { e.preventDefault(); paletteSel = Math.max(paletteSel - 1, 0); renderPalette($("palette-input").value.trim()); }
  else if (e.key === "Enter") { e.preventDefault(); const a = paletteFiltered[paletteSel]; if (a) { closePalette(); a.run(); } }
  else if (e.key === "Escape") closePalette();
});
$("palette-backdrop").addEventListener("mousedown", (e) => {
  if (e.target === $("palette-backdrop")) closePalette();
});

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
        <tr><td>Esc</td><td>Stop agent / close overlays</td></tr>
        <tr><td>@</td><td>Mention a bot (autocomplete)</td></tr>
      </table>
      <div class="modal-actions"><button class="btn ghost" id="cs-close">Close</button></div></div>`;
    document.body.appendChild(el);
    el.addEventListener("mousedown", (e) => { if (e.target === el) el.remove(); });
    el.querySelector("#cs-close").addEventListener("click", () => el.remove());
  } else if (!show) el.remove();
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
      if (state.streaming) $("stop-btn").click();
    }
    if (e.key === "?" && !e.ctrlKey && !e.metaKey && document.activeElement !== input) {
      e.preventDefault();
      toggleCheatSheet();
    }
    return;
  }
  const k = e.key.toLowerCase();
  if (k === "s") { e.preventDefault(); exportChat(); }
  else if (k === "=" || k === "+") { e.preventDefault(); api.setZoom(0.5); }
  else if (k === "-") { e.preventDefault(); api.setZoom(-0.5); }
  else if (k === "0") { e.preventDefault(); api.setZoom(0); }
  else if (k === "k") { e.preventDefault(); openPalette(); }
  else if (k === "f" && !$("search-bar").classList.contains("hidden")) { e.preventDefault(); $("search-input").focus(); }
  else if (k === "f") { e.preventDefault(); toggleSearch(true); }
  else if (k === "n") { e.preventDefault(); $("new-chat").click(); }
  else if (k === "g") { e.preventDefault(); $("group-toggle").click(); }
  else if (k === "b") { e.preventDefault(); toggleDock(); }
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
    for (const [name, s] of state.usageBySpeaker) {
      lines.push(`| ${name} | ${fmt(s.input)} | ${fmt(s.output)} | $${s.cost.toFixed(4)} | ${s.requests} |`);
    }
    lines.push(``);
  }
  if (state.view === "group") {
    lines.push(`## Group chat`, ``);
    for (const m of groupLog) {
      lines.push(m.role === "user" ? `**You:**` : `**${m.name}:**`);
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
    filename: `prime-desktop-${state.view}-chat.md`,
    markdown: transcriptToMarkdown(),
  });
  if (res.ok && res.data) showNotice(`Exported to ${res.data.saved}`);
  else if (!res.ok) showNotice(res.error, true);
}
