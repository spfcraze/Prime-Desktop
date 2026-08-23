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
  usageBySpeaker: new Map(),       // speakerId -> {input, output, cost, requests}
  usageBySpeakerLabels: new Map(), // speakerId -> display label
  tts: false,
  dockTab: "files",
  attachments: [],     // { name, dataUrl } pending composer images
  recentFiles: [],     // recently previewed paths for the palette
  fileActivity: new Set(), // paths touched by tools this session
  sessionFresh: true,      // true until each bot has received its post-restart context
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
  if (state.view === "group") {
    const label = document.createElement("div");
    label.className = "pf-badge";
    label.textContent = "You";
    wrap.appendChild(label);
  }
  const b = document.createElement("div");
  b.className = "bubble";
  b.title = timeStr();
  if (text) b.textContent = text;
  addCopyMessageButton(b, () => text ?? "");
  // edit & resend button (only when agent is idle)
  const editBtn = document.createElement("button");
  editBtn.className = "copy-msg-btn edit-msg-btn";
  editBtn.textContent = "✏️";
  editBtn.title = "Edit & resend";
  editBtn.style.right = "44px";
  editBtn.addEventListener("click", () => {
    if (state.streaming || state.roundActive || dmActivePid) {
      showNotice("Wait for the current task to finish before editing.", true);
      return;
    }
    input.value = text;
    autoresize();
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
    showNotice("Message loaded in composer — edit and press Enter to resend.");
    setTimeout(hideNotice, 6000);
  });
  b.appendChild(editBtn);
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

function trackUsage(usage, speakerId, speakerLabel) {
  if (!usage) return;
  state.usage.input += usage.input ?? 0;
  state.usage.output += usage.output ?? 0;
  state.usage.cost += usage.cost?.total ?? 0;
  state.usage.requests += 1;
  if (speakerId) {
    const s = state.usageBySpeaker.get(speakerId) ?? { input: 0, output: 0, cost: 0, requests: 0 };
    s.input += usage.input ?? 0;
    s.output += usage.output ?? 0;
    s.cost += usage.cost?.total ?? 0;
    s.requests += 1;
    state.usageBySpeaker.set(speakerId, s);
    if (speakerLabel) state.usageBySpeakerLabels.set(speakerId, speakerLabel);
  }
  renderUsage();
  if (typeof refreshBadgeTitles === "function") refreshBadgeTitles();
}

function renderUsage() {
  const u = state.usage;
  const fmt = (n) => n >= 1000 ? (n / 1000).toFixed(1) + "k" : String(n);
  $("usage-stat").textContent = `↑${fmt(u.input)} ↓${fmt(u.output)} · $${u.cost.toFixed(4)}`;
  $("usage-stat").title = `${u.requests} responses this session`;

  // visual context usage bar
  const wrap = $("context-bar-wrap");
  const fill = $("context-bar-fill");
  const label = $("context-bar-label");
  const compactBtn = $("context-compact-btn");
  if (!wrap || !fill || !label) return;

  const ctx = state.modelContext;
  if (!ctx || u.input === 0) {
    wrap.classList.add("hidden");
    return;
  }
  wrap.classList.remove("hidden");

  const pct = Math.min(u.input / ctx, 1);
  const pctStr = Math.round(pct * 100);
  fill.style.width = Math.max(pct * 100, 2) + "%";

  wrap.classList.remove("warning", "danger");
  compactBtn.style.display = "none";
  label.classList.remove("danger");

  if (pct > 0.9) {
    wrap.classList.add("danger");
    label.textContent = `Context ${pctStr}% full — ${fmt(ctx - u.input)} tokens remaining`;
    compactBtn.style.display = "";
  } else if (pct > 0.7) {
    wrap.classList.add("warning");
    label.textContent = `Context ${pctStr}% full — consider compacting soon`;
    compactBtn.style.display = "";
  } else {
    label.textContent = `Context ${pctStr}% of ${fmt(ctx)}`;
  }
}

// compact button click
$("context-compact-btn")?.addEventListener("click", () => {
  showNotice("Compacting context…");
  api.invoke("compact").then((res) => {
    if (res.ok) { showNotice("Context compacted ✓"); setTimeout(hideNotice, 4000); }
    else showNotice(res.error, true);
  });
});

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
  trackUsage(message?.usage, "assistant", "assistant");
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
  return upsertToolCardIn({ bubble: tInner, tools: state.liveTools }, toolCallId, toolName, mutate);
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
  return n;
}

/* ---------- full render (session load / open) ---------- */
const RENDER_WINDOW = 200;   // messages rendered initially; older load on demand
let renderWindow = RENDER_WINDOW;

function renderMessages(messages, windowSize) {
  if (windowSize) renderWindow = windowSize;
  const all = messages ?? [];
  const hidden = Math.max(0, all.length - renderWindow);
  const visible = hidden > 0 ? all.slice(hidden) : all;
  tInner.innerHTML = "";
  state.liveTools.clear();
  state.liveAssistant = null;
  if (hidden > 0) {
    const more = document.createElement("button");
    more.className = "load-earlier";
    more.textContent = `↑ Load ${Math.min(hidden, RENDER_WINDOW)} earlier messages (${hidden} hidden)`;
    more.addEventListener("click", () => {
      const keepTop = transcript.scrollTop;
      const oldHeight = transcript.scrollHeight;
      renderMessages(state.mainMessages ?? all, renderWindow + RENDER_WINDOW);
      transcript.scrollTop = transcript.scrollHeight - oldHeight + keepTop;
    });
    tInner.appendChild(more);
  }
  for (const m of visible) {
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
      finalizeAssistant({ content: parts, usage: m.usage });
      decorateCodeBlocks(tInner);
    }
  }
  scrollBottom(true);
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

function updateStatusLine() {
  const el = $("status-left");
  if (!el) return;
  const parts = [];
  const activeBot = profileById(state.activeProfileId ?? "") || profileById(state.activeBotId ?? "")
    || (dmActivePid ? profileById(dmActivePid) : null);
  if (activeBot && typeof activeBot === "object") parts.push(`@${activeBot.name} responding…`);
  if (state.roundQueue.length > 0) parts.push(`${state.roundQueue.length} queued`);
  el.textContent = parts.join(" · ");
}

function setStreaming(v) {
  state.streaming = v;
  updateStatusLine();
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
  $("sessions-count-label").textContent = `Sessions (${state.sessions.length})`;
  const list = $("session-list");
  list.innerHTML = "";
  let pinned = getPinned();
  const livePaths = new Set(state.sessions.map((s) => s.path));
  const stale = [...pinned].filter((p) => !livePaths.has(p));
  if (stale.length) {
    pinned = new Set([...pinned].filter((p) => livePaths.has(p)));
    try { localStorage.setItem("pd_pinned", JSON.stringify([...pinned])); } catch {}
  }
  const query = ($("session-filter")?.value ?? "").trim().toLowerCase();
  const sortBy = $("session-sort")?.value ?? "date-desc";
  const groupByProject = $("session-group-by-project")?.checked ?? false;

  const pool = state.sessions.filter((s) => {
    if (!query) return true;
    return (s.firstMessage ?? "").toLowerCase().includes(query)
      || (s.name ?? "").toLowerCase().includes(query)
      || (s.cwd ?? "").toLowerCase().includes(query)
      || (s.id ?? "").toLowerCase().includes(query);
  });

  let sorted = [...pool];
  if (sortBy === "date-asc") sorted.sort((a, b) => new Date(a.modified ?? 0) - new Date(b.modified ?? 0));
  else if (sortBy === "name") sorted.sort((a, b) => (a.name || a.firstMessage || "").localeCompare(b.name || b.firstMessage || ""));
  else if (sortBy === "project") sorted.sort((a, b) => baseFolderFor(a.cwd ?? "").localeCompare(baseFolderFor(b.cwd ?? "")) || new Date(b.modified ?? 0) - new Date(a.modified ?? 0));
  else sorted.sort((a, b) => new Date(b.modified ?? 0) - new Date(a.modified ?? 0));
  sorted.sort((a, b) => (pinned.has(b.path) ? 1 : 0) - (pinned.has(a.path) ? 1 : 0));

  // date group headers for chronological sorting
  const showDateGroups = !query && !groupByProject && (sortBy === "date-desc");
  if (showDateGroups && sorted.length > 3) {
    let lastDateLabel = "";
    for (const s of sorted) {
      const d = s.modified ? new Date(s.modified) : null;
      const label = d ? (d.toDateString() === new Date().toDateString() ? "Today"
        : d.toDateString() === new Date(Date.now() - 86400000).toDateString() ? "Yesterday"
        : d.toLocaleDateString([], { month: "short", day: "numeric" })) : "";
      if (label !== lastDateLabel) {
        lastDateLabel = label;
        const hdr = document.createElement("div");
        hdr.className = "date-group-header";
        hdr.textContent = label;
        list.appendChild(hdr);
      }
    }
  }

  if (groupByProject && !query) {
    // group by project folder
    const groups = {};
    for (const s of sorted) {
      const key = baseFolderFor(s.cwd ?? "") || "(unknown)";
      (groups[key] = groups[key] || []).push(s);
    }
    for (const [folder, sessions] of Object.entries(groups).sort((a, b2) => a[0].localeCompare(b2[0]))) {
      const header = document.createElement("div");
      header.className = "group-header";
      header.textContent = "📁 " + folder + " (" + sessions.length + ")";
      list.appendChild(header);
      for (const s of sessions) renderSessionItem(s, pinned, list);
    }
  } else {
    for (const s of sorted) renderSessionItem(s, pinned, list);
  }

  markActiveSession();
}

function baseFolderFor(fp) {
  if (!fp) return "";
  const parts = fp.replace(/\\/g, "/").split("/");
  return parts[parts.length - 1] || "";
}

function renderSessionItem(s, pinned, list) {
  const b = document.createElement("button");
  b.className = "session-item";
  b.dataset.path = s.path;
  const title = s.name || s.firstMessage || s.id?.slice(0, 8) || "(untitled)";
  const when = s.modified ? relTime(s.modified) : "";
  const projFolder = s.cwd ? s.cwd.replace(/\/+$/g, "/").split("/").pop() : "";
  const metaLine = [when, projFolder].filter(Boolean).join(" · ");
  const isPinned = pinned.has(s.path);
  if (isPinned) b.classList.add("pinned");
  const here = s.cwd && s.cwd === state.cwd ? '<span class="cwd-badge" title="Session in the current working directory">●</span>' : "";
  b.innerHTML = `<span class="s-title">${isPinned ? "\u{1F4CC} " : ""}${esc(title)}</span><span class="s-meta">${esc(metaLine)} ${here}</span>` +
    `<span class="pin-btn" title="${isPinned ? "Unpin" : "Pin to top"}">${isPinned ? "\u{1F4CD}" : "\u{1F4CC}"}</span>`;
  b.querySelector(".pin-btn").addEventListener("click", (e) => {
    e.stopPropagation();
    togglePin(s.path);
  });
  b.addEventListener("click", () => openSession(s.path));
// right-click context menu
    b.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      document.querySelectorAll(".session-ctx-menu").forEach((m) => m.remove());
      const menu = document.createElement("div");
      menu.className = "session-ctx-menu";
      const items = [
        ["\u{1F4C2} Open session", () => openSession(s.path)],
        ["\u{1F5A5} Open in CLI (fork)", async () => {
          toggleDock(true);
          document.querySelector('.dock-tab[data-tab="shell"]').click();
          const res = await api.invoke("cli:open", s.path);
          if (!res.ok) showNotice(res.error, true);
        }],
        ["\u{1F4C4} View transcript", async () => {
          const res = await api.invoke("session:transcript", s.path);
          if (!res.ok) { showNotice(res.error, true); return; }
          toggleDock(true);
          document.querySelector('.dock-tab[data-tab="preview"]').click();
          $("preview-title").textContent = "Transcript";
          $("preview-content").innerHTML = "";
          for (const msg of res.data.messages) {
            const div = document.createElement("div");
            div.style.marginBottom = "12px";
            const who = msg.role === "user" ? "\u{1F464} You" : "\u{1F916} Agent";
            div.innerHTML = "<b>" + who + "</b><br>" +
              DOMPurify.sanitize(msg.text.replace(/</g, "&lt;").replace(/\n/g, "<br>"));
            $("preview-content").appendChild(div);
          }
        }],
      ];
      menu.style.left = e.clientX + "px";
      menu.style.top = e.clientY + "px";
      for (const [label, fn] of items) {
        const btn = document.createElement("button");
        btn.className = "ctx-item";
        btn.textContent = label;
        btn.addEventListener("click", () => { menu.remove(); fn(); });
        menu.appendChild(btn);
      }
      document.body.appendChild(menu);
      const dismiss = (ev) => {
        if (!menu.contains(ev.target)) { menu.remove(); document.removeEventListener("mousedown", dismiss); }
      };
      setTimeout(() => document.addEventListener("mousedown", dismiss), 0);
    });
  b.addEventListener("dblclick", (e) => {
    e.stopPropagation();
    const titleEl = b.querySelector(".s-title");
    if (!titleEl || titleEl.querySelector("input")) return;
    const oldName = s.name || "";
    const inp = document.createElement("input");
    inp.className = "session-rename-input";
    inp.value = oldName;
    inp.placeholder = "Session name…";
    titleEl.textContent = "";
    titleEl.appendChild(inp);
    inp.focus();
    inp.select();
    const commit = async () => {
      const newName = inp.value.trim();
      titleEl.textContent = newName || oldName || s.id?.slice(0, 8) || "(untitled)";
      if (newName && newName !== oldName) {
        await api.invoke("session:rename", s.path, newName);
        refreshSessions();
      }
    };
    inp.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") { ev.preventDefault(); inp.blur(); }
      if (ev.key === "Escape") { inp.blur(); }
    });
    inp.addEventListener("blur", commit);
  });
  list.appendChild(b);
}

let sessionFilterTimer = null;
$("session-filter")?.addEventListener("input", (e) => {
  clearTimeout(sessionFilterTimer);
  sessionFilterTimer = setTimeout(() => refreshSessions(), 200);
  const cb = $("filter-clear");
  if (cb) cb.style.display = e.target.value ? "block" : "none";
});
  $("session-sort")?.addEventListener("change", () => refreshSessions());
  $("session-group-by-project")?.addEventListener("change", () => refreshSessions());
$("session-filter")?.addEventListener("keydown", async (e) => {
  if (e.key === "Escape") { e.target.value = ""; refreshSessions(); e.target.blur(); }
  const clearBtn = $("filter-clear");
  if (clearBtn) clearBtn.style.display = e.target.value ? "block" : "none";
  if (e.key === "Enter") {
    const first = document.querySelector("#session-list .session-item");
    if (first) { e.preventDefault(); first.click(); e.target.blur(); }
  }
});

function markActiveSession() {
  for (const el of $("session-list").children) {
    el.classList.toggle("active", !!state.sessionId && el.dataset.path === state.sessionFile);
  }
}

function renderSessionEmptyState(query, count) {
  if (count > 0) return;
  const empty = document.createElement("div");
  empty.className = "session-empty";
  empty.textContent = query ? "no matching sessions" : "no sessions yet";
  $("session-list").appendChild(empty);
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
    if (state.view === "main") renderMessages(state.mainMessages, RENDER_WINDOW);
  }
}

function setView(view) {
  state.view = view;
  $("group-toggle").classList.toggle("active", view === "group");
  $("fanout-toggle").classList.toggle("hidden", view !== "group");
  const dmExport = document.getElementById("dm-export-btn");
  if (dmExport) dmExport.style.display = view === "bot" ? "" : "none";
  $("new-chat").textContent = view === "group" ? "Clear group chat" : "+ New chat";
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
  if (p === state.sessionFile) return; // already active — no-op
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
input.addEventListener("click", () => hideMentionMenu());
document.addEventListener("click", (e) => {
  const mm = $("mention-menu");
  if (mm && !mm.contains(e.target) && e.target !== input) hideMentionMenu();
});

/* ----- modal + sidebar wiring ----- */
$("add-profile").addEventListener("click", () => openProfileModal());
$("pf-template")?.addEventListener("change", (e) => {
  const key = e.target.value;
  if (!key || !BOT_TEMPLATES[key]) return;
  if (!$("pf-name").value && !$("pf-persona").value || confirm("Apply template? This overwrites name/persona fields.")) {
    applyBotTemplate(key);
  } else {
    e.target.value = "";
  }
});
$("pf-save").addEventListener("click", () => saveProfileFromModal());
$("pf-cancel").addEventListener("click", () => closeProfileModal());
$("modal-backdrop").addEventListener("mousedown", (e) => {
  if (e.target === $("modal-backdrop")) closeProfileModal();
});

/* ---------- global error safety net ---------- */
window.__pdErrors = window.__pdErrors || [];
window.addEventListener("error", (e) => {
  console.error("[prime-desktop]", e.error ?? e.message);
  window.__pdErrors.push(String(e.message ?? "unknown"));
  if (window.__pdErrors.length > 50) window.__pdErrors.shift();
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

async function boot() {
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
}


window.addEventListener("DOMContentLoaded", () => {
  boot();
  restoreZoom();
  setTimeout(syncBotSchedules, 1500); // start schedules once profiles load
  // keep the sidebar fresh: sessions created via the CLI appear automatically
  setInterval(() => { if (!document.hidden) refreshSessions().catch(() => {}); }, 30000);
});


/* ================= settings ================= */
function applySettings(s) {
  if (s.fontSize) {
    document.documentElement.style.setProperty("--user-font-size", s.fontSize + "px");
    document.body.dataset.fontSize = s.fontSize;
    const val = $("font-size-val");
    if (val) val.textContent = s.fontSize + "px";
  }
  document.body.classList.toggle("compact", s.density === "compact");
}

function loadSettings() {
  try { return JSON.parse(localStorage.getItem("pd_settings") ?? "{}"); } catch { return {}; }
}

function saveSettings(patch) {
  try {
    const cur = loadSettings();
    localStorage.setItem("pd_settings", JSON.stringify({ ...cur, ...patch }));
  } catch {}
}

$("settings-btn")?.addEventListener("click", () => {
  $("settings-backdrop").classList.remove("hidden");
});
$("settings-close")?.addEventListener("click", () => {
  $("settings-backdrop").classList.add("hidden");
});
$("settings-backdrop")?.addEventListener("mousedown", (e) => {
  if (e.target === e.currentTarget) $("settings-backdrop").classList.add("hidden");
});

$("set-font-size")?.addEventListener("input", (e) => {
  const v = parseInt(e.target.value);
  applySettings({ fontSize: v });
  saveSettings({ fontSize: v });
});
$("set-density")?.addEventListener("change", (e) => {
  document.body.classList.toggle("compact", e.target.value === "compact");
  saveSettings({ density: e.target.value });
});
$("set-autoscroll")?.addEventListener("change", (e) => {
  state.autoScroll = e.target.checked;
  saveSettings({ autoScroll: e.target.checked });
});
$("set-sound")?.addEventListener("change", (e) => {
  saveSettings({ sound: e.target.checked });
});
$("set-timestamps")?.addEventListener("change", (e) => {
  saveSettings({ timestamps: e.target.checked });
});
$("set-reduce-motion")?.addEventListener("change", (e) => {
  document.body.classList.toggle("reduce-motion", e.target.checked);
  saveSettings({ reduceMotion: e.target.checked });
});

$("set-autoscroll")?.addEventListener("change", (e) => {
  state.autoScroll = e.target.checked;
  saveSettings({ autoScroll: e.target.checked });
});

// apply saved settings
const __saved = loadSettings();
if (__saved.fontSize) {
  document.documentElement.style.setProperty("--user-font-size", __saved.fontSize + "px");
  document.body.dataset.fontSize = __saved.fontSize;
}
if (__saved.density === "compact") document.body.classList.add("compact");

/* ================= session rename ================= */
// handled in refreshSessions via dblclick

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
        <tr><td>Ctrl+Shift+R</td><td>Reload interface</td></tr>
        <tr><td>Esc</td><td>Close overlays / stop agent</td></tr>
      </table>
      <div class="modal-actions"><button class="btn ghost" id="cs-close">Close</button></div></div>`;
    document.body.appendChild(el);
    el.addEventListener("mousedown", (e) => { if (e.target === el) el.remove(); });
    el.querySelector("#cs-close").addEventListener("click", () => el.remove());
  } else if (!show) el.remove();
}
