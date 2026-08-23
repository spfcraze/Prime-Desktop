/* bots/profiles, attachments, mentions, group chat orchestration */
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
  return parseMentionsIn(text, state.profiles, state.view === "group");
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
  if (state.view === "bot") {
    await sendDmPrompt(text, images);
    return;
  }
  let mentions = parseMentions(text);
  if (state.view === "group") {
    if ((state.roundActive || state.parallelPending.size > 0) && mentions.length > 0) {
      showNotice("Bots are still working on the previous message — wait for them to finish or press Stop.", true);
      input.value = text; // give the text back
      autoresize();
      return;
    }
    if (mentions.length === 0) {
      mentions = activeProfiles().map((p) => p.id);
      if (mentions.length === 0) {
        showNotice("No bots available to reply. Create one with the + button in the Bots panel.", true);
        return;
      }
    }
  }
  if (state.view === "main" && mentions.length === 0) {
    lastMainPrompt = text;
    const wasStreaming = state.streaming;
    addUserBubble(text, images);
    const res = await api.invoke("prompt", text, images);
    if (!res.ok) { showNotice(res.error, true); return; }
    if (wasStreaming) addSystemNote("Message queued — will be delivered to the agent mid-run.");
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
    state.synthesisParticipants = new Set(mentions);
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
    renderProfileList();
    return;
  }
  state.roundQueue = [...mentions];
  renderProfileList();
  runRound(images);
}

/* ---------- bots / profiles ---------- */
async function refreshProfiles() {
  const res = await api.invoke("profiles:list");
  if (!res.ok) return;
  state.profiles = res.data ?? [];
  const pins = getPinnedBots();
  state.profiles.sort((a, b2) => (pins.has(b2.id) ? 1 : 0) - (pins.has(a.id) ? 1 : 0));
  renderProfileList();
  syncBotSchedules();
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
        <button data-act="dm" title="Open a private 1:1 chat with this bot">💬</button>
        <button data-act="clone" title="Clone this bot">⧉</button>
        ${p.worktree ? '<button data-act="merge" title="Merge worktree changes into the main working tree">⇩</button>' : ""}
        <button data-act="mute" title="${p.muted ? "Unmute bot (include in @all / parallel)" : "Mute bot (excluded from @all / parallel)"}">${p.muted ? "🔇" : "🔊"}</button>
        ${p.muted ? "" : '<button data-act="pin" title="' + (getPinnedBots().has(p.id) ? "Unpin" : "Pin to top") + '">📌</button>'}
        <button data-act="edit" title="Edit">✎</button>
        <button data-act="del" title="Delete">✕</button>
      </span>`;
    if (p.muted) b.style.opacity = "0.55";
    const working = state.roundQueue.includes(p.id) || state.parallelPending.has(p.id)
      || state.activeProfileId === p.id || dmActivePid === p.id;
    if (working) b.innerHTML += '<span class="bot-working" title="working now">⏳</span>';
    if (getPinnedBots().has(p.id)) b.classList.add("pinned-bot");
    const u = state.usageBySpeaker.get(p.id);
    if (u && (u.input || u.output)) {
      const meta = document.createElement("div");
      meta.className = "pf-usage";
      const last = p.lastReplyAt ? " · last reply " + relTime(p.lastReplyAt) : "";
      meta.title = `${u.requests} replies this session${last}`;
      meta.textContent = `↑${u.input >= 1000 ? (u.input / 1000).toFixed(1) + "k" : u.input} ↓${u.output >= 1000 ? (u.output / 1000).toFixed(1) + "k" : u.output} · $${u.cost.toFixed(4)}`;
      b.appendChild(meta);
    }
    if (p.scheduleMinutes) b.innerHTML += '<span class="bot-scheduled" title="scheduled every ' + p.scheduleMinutes + ' min">⏰</span>';
    if (dmUnread.has(p.id)) b.innerHTML += '<span class="dm-unread" title="New DM reply">●</span>';
    b.addEventListener("click", (e) => {
      const act = e.target?.dataset?.act;
      if (act === "edit") { openProfileModal(p); return; }
      if (act === "del") { deleteProfile(p); return; }
      if (act === "merge") { showWorktreeMenu(p, e); return; }
      if (act === "mute") { toggleMute(p); return; }
      if (act === "pin") { togglePinnedBot(p.id); return; }
      if (act === "dm") { openBotDm(p); return; }
      if (act === "clone") { cloneBot(p); return; }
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
  menu.setAttribute("data-dynamic", "1");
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

let synthesisResultPid = null; // bot producing the ✦ synthesis result

async function runSynthesis() {
  const replies = groupLog.slice(state.fanoutStartIdx ?? 0).filter((m) => m.role === "profile");
  const participantIds = replies.map((r) => r.profileId);
  const synth = state.profiles.find((p) => !p.muted && !participantIds.includes(p.id))
    ?? state.profiles.find((p) => !p.muted);
  if (!synth || !replies.length) { state.roundActive = false; setStreaming(false); return; }
  addSystemNote(`✦ @${synth.name} is synthesizing the fan-out results…`);
  synthesisResultPid = synth.id;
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

function getPinnedBots() {
  try { return new Set(JSON.parse(localStorage.getItem("pd_pinned_bots") ?? "[]")); } catch { return new Set(); }
}

function togglePinnedBot(id) {
  const set = getPinnedBots();
  if (set.has(id)) set.delete(id); else set.add(id);
  try { localStorage.setItem("pd_pinned_bots", JSON.stringify([...set])); } catch {}
  refreshProfiles();
}

async function cloneBot(p) {
  const res = await api.invoke("profiles:save", {
    ...p, id: crypto.randomUUID(), name: `${p.name} copy`,
    worktree: false, muted: false,
  });
  if (!res.ok) { showNotice(res.error, true); return; }
  showNotice(`Cloned to @${res.data.name}`);
  if (typeof recordActivity === "function") recordActivity({ pid: res.data.id, who: `${p.emoji ?? "🤖"} ${res.data.name}`, text: `cloned from @${p.name}` });
  setTimeout(hideNotice, 4000);
  refreshProfiles();
}

async function toggleMute(p) {
  const res = await api.invoke("profiles:save", { ...p, muted: !p.muted });
  if (!res.ok) { showNotice(res.error, true); return; }
  invalidateBotContext(p.id);
  refreshProfiles();
}

function showWorktreeMenu(p, anchorEvent) {
  const menu = document.createElement("div");
  menu.className = "mention-menu";
  menu.setAttribute("data-dynamic", "1");
  menu.style.left = "50%"; menu.style.transform = "translateX(-50%)";
  menu.style.top = "40%"; menu.style.bottom = "auto";
  const items = [
    ["🔍 Review diff", async () => {
      const res = await api.invoke("profile:worktree:diff", p.id);
      if (!res.ok) { showNotice(res.error, true); return; }
      toggleDock(true);
      document.querySelector('.dock-tab[data-tab="preview"]').click();
      $("preview-title").textContent = `@${p.name} worktree diff`;
      $("preview-content").innerHTML = "";
      const pre = document.createElement("pre");
      pre.textContent = res.data || "(no changes)";
      $("preview-content").appendChild(pre);
    }],
    ["⇩ Merge into main", () => mergeWorktree(p)],
    ["📊 Show changed files", async () => {
      const res = await api.invoke("profile:worktree:status", p.id);
      if (!res.ok) { showNotice(res.error, true); return; }
      const changes = res.data.changes ?? [];
      showNotice(changes.length ? `@${p.name} changed: ${changes.join(", ")}` : `@${p.name}: worktree is clean`);
      setTimeout(hideNotice, 8000);
    }],
    ["🗑 Remove worktree", async () => {
      if (!confirm(`Remove @${p.name}'s worktree and branch? Unmerged changes are lost.`)) return;
      const res = await api.invoke("profile:worktree:remove", p.id);
      if (!res.ok) { showNotice(res.error, true); return; }
      showNotice(`@${p.name}: worktree removed`);
    }],
  ];
  for (const [label, fn] of items) {
    const b = document.createElement("button");
    b.className = "mention-item";
    b.textContent = label;
    b.addEventListener("mousedown", (e) => { e.preventDefault(); menu.remove(); fn(); });
    menu.appendChild(b);
  }
  const cancel = document.createElement("button");
  cancel.className = "mention-item";
  cancel.textContent = "Cancel";
  cancel.addEventListener("mousedown", (e) => { e.preventDefault(); menu.remove(); });
  menu.appendChild(cancel);
  document.body.appendChild(menu);
  const dismiss = (e) => { if (!menu.contains(e.target)) { menu.remove(); document.removeEventListener("mousedown", dismiss); } };
  setTimeout(() => document.addEventListener("mousedown", dismiss), 0);
}

async function mergeWorktree(p) {
  if (!confirm(`Merge @${p.name}'s worktree changes into the main working tree?`)) return;
  const res = await api.invoke("profile:worktree:merge", p.id);
  if (!res.ok) { showNotice(`Merge failed: ${res.error}`, true); return; }
  showNotice(`@${p.name}: ${res.data.message}`);
  if (typeof recordActivity === "function") recordActivity({ pid: p.id, text: `merged worktree into main (${res.data.message})` });
  loadedDirs.clear();
  refreshDock();
  setTimeout(hideNotice, 6000);
}

async function deleteProfile(p) {
  stopBotTimer(p.id);
  let removeWt = false;
  if (p.worktree) {
    removeWt = confirm(`Delete bot "${p.name}"?\n\nIt has a git worktree (.pd-worktrees/${p.id}, branch pd/${p.id}).\nOK = delete bot AND remove its worktree/branch\nCancel = keep everything`);
    if (!removeWt && !confirm(`Delete bot "${p.name}" but KEEP its worktree?`)) return;
  } else if (!confirm(`Delete bot "${p.name}"? Its chat history in this window stays.`)) {
    return;
  }
  if (removeWt) {
    const wt = await api.invoke("profile:worktree:remove", p.id);
    if (!wt.ok) showNotice(`Worktree removal failed: ${wt.error}`, true);
  }
  const res = await api.invoke("profiles:delete", p.id);
  if (!res.ok) { showNotice(res.error, true); return; }
  invalidateBotContext(p.id);
  refreshProfiles();
}

/* ----- editor modal ----- */
let editingProfileId = null;

const BOT_TEMPLATES = {
  reviewer: { emoji: "🔍", name: "Reviewer", thinking: "high",
    persona: "You are Reviewer, a meticulous code-review bot. You read diffs carefully, point out bugs, edge cases, and style issues, and suggest concrete fixes. Be concise and specific." },
  tester: { emoji: "🧪", name: "Tester", thinking: "medium",
    persona: "You are Tester, a quality-assurance bot. You write and run tests, try to break things with edge cases, and report failures with exact reproduction steps." },
  docs: { emoji: "📝", name: "Docs", thinking: "low",
    persona: "You are Docs, a technical-writing bot. You write and improve README files, API references, and guides. Clear, accurate, well-structured prose." },
  security: { emoji: "🛡️", name: "Security", thinking: "high",
    persona: "You are Security, an application-security review bot. You hunt for injection, auth bypasses, secret leaks, and unsafe dependencies, and rank findings by severity." },
  pm: { emoji: "📋", name: "PM", thinking: "medium",
    persona: "You are PM, a project-manager bot. You track what the group has done, keep work unblocked, summarize status on request, and assign next steps to the right bot." },
  architect: { emoji: "🏗️", name: "Architect", thinking: "high",
    persona: "You are Architect, a senior software architect bot. You plan systems, break work into steps, and review designs. Be concise and concrete." },
  coder: { emoji: "💻", name: "Coder", thinking: "medium",
    persona: "You are Coder, a hands-on implementation bot. You write and edit code directly using your tools. Be concise and pragmatic." },
};

function applyBotTemplate(key) {
  const t = BOT_TEMPLATES[key];
  if (!t) return;
  $("pf-emoji").value = t.emoji;
  $("pf-name").value = t.name;
  $("pf-thinking").value = t.thinking;
  $("pf-persona").value = t.persona;
}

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
  $("pf-sched-min").value = p?.scheduleMinutes ?? "";
  $("pf-sched-prompt").value = p?.schedulePrompt ?? "";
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
    scheduleMinutes: parseFloat($("pf-sched-min").value) || null,
    schedulePrompt: $("pf-sched-prompt").value || null,
  };
  const res = await api.invoke("profiles:save", cfg);
  if (!res.ok) { showNotice(res.error, true); return; }
  invalidateBotContext(cfg.id);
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
  if (!menu) return;
  menu.innerHTML = "";
  mentionState.matches.forEach((p, idx) => {
    const b = document.createElement("button");
    b.className = "mention-item" + (idx === mentionState.sel ? " sel" : "");
    const personaShort = (p.persona ?? "").replace(/\s+/g, " ").slice(0, 70);
    b.innerHTML = `<span class="pf-dot" style="background:${p.color}"></span>
      <span>${esc((p.emoji ?? "") + " " + p.name)}</span>
      <span class="pf-model">${esc(p.modelLabel ?? "")}</span>` +
      (personaShort ? `<div class="find-snippet">${esc(personaShort)}</div>` : "");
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
  $("mention-menu")?.classList.add("hidden");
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

/* ---------- bot scheduled check-ins ---------- */
const botTimers = new Map(); // pid -> intervalId

function stopBotTimer(pid) {
  const t = botTimers.get(pid);
  if (t) { clearInterval(t); botTimers.delete(pid); }
}

function syncBotSchedules() {
  for (const pid of [...botTimers.keys()]) {
    const cfg = state.profiles.find((x) => x.id === pid);
    if (!cfg?.scheduleMinutes) stopBotTimer(pid);
  }
  for (const p of state.profiles) {
    if (!p.scheduleMinutes || botTimers.has(p.id)) continue;
    const mins = Math.max(1, p.scheduleMinutes);
    const prompt = p.schedulePrompt ||
      "Scheduled check-in: briefly report what you have done since your last message and anything blocking you.";
    const t = setInterval(async () => {
      // Scheduled check-ins must run even when the tab is hidden — that is
      // their whole purpose (autonomous monitoring while you're away).
      // Skip only when this bot is already busy with something else.
      if (state.streaming || dmActivePid === p.id
          || state.roundActive || state.parallelPending.size > 0) return;
      try {
        dmActivePid = p.id;
        setStreaming(true);
        renderProfileList();
        if (typeof recordActivity === "function") {
          recordActivity({ pid: p.id, text: `scheduled check-in fired (every ${mins} min)` });
        }
        await api.invoke("profile:prompt", p.id, prompt);
      } catch (err) {
        showNotice(`@${p.name} schedule: ${String(err?.message ?? err)}`, true);
        dmActivePid = null;
        setStreaming(false);
      }
    }, mins * 60_000);
    botTimers.set(p.id, t);
  }
}

/* ---------- direct 1:1 bot chats ---------- */
const dmLogs = new Map();   // pid -> [{role:'user'|'profile', text, images, ts}]
const dmUnread = new Set(); // pids with replies the user hasn't seen in the DM view
const dmCtxIdx = new Map(); // pid -> index into dm log already sent
let dmActivePid = null;     // bot currently processing a DM prompt

function dmKey(pid) { return `pd_dm_${pid}`; }
function loadDm(pid) {
  if (!dmLogs.has(pid)) {
    try { dmLogs.set(pid, JSON.parse(localStorage.getItem(dmKey(pid)) ?? "[]")); }
    catch { dmLogs.set(pid, []); }
  }
  return dmLogs.get(pid);
}
function saveDm(pid) {
  try {
    const log = dmLogs.get(pid) ?? [];
    localStorage.setItem(dmKey(pid), JSON.stringify(log.slice(-400)));
  } catch {}
}

const DM_RENDER_WINDOW = 200;
let dmRenderWindow = DM_RENDER_WINDOW;
let dmRenderPid = null;

async function openBotDm(p) {
  if ((state.roundActive || state.parallelPending.size > 0 || dmActivePid)
      && !confirm("Bots are still working. Open the DM anyway? (running replies will land in their original chat)")) return;
  if (state.activeBotId !== p.id) dmRenderWindow = DM_RENDER_WINDOW; // fresh view per bot switch
  dmUnread.delete(p.id);
  renderProfileList();
  loadDm(p.id);
  state.view = "bot";
  state.activeBotId = p.id;
  dmRenderPid = p.id;
  $("group-toggle").classList.remove("active");
  $("fanout-toggle").classList.add("hidden");
  $("synth-toggle").classList.add("hidden");
  $("new-chat").textContent = `Clear DM with ${p.name}`;
  let exportBtn = $("dm-export-btn");
  if (!exportBtn) {
    exportBtn = document.createElement("button");
    exportBtn.id = "dm-export-btn";
    exportBtn.className = "btn ghost";
    exportBtn.title = "Export this DM as markdown (Ctrl+S)";
    exportBtn.textContent = "⬇ Export DM";
    exportBtn.addEventListener("click", () => exportChat());
    $("new-chat").parentNode.insertBefore(exportBtn, $("new-chat").nextSibling);
  }
  exportBtn.style.display = "";
  tInner.innerHTML = "";
  state.liveAssistant = null;
  state.liveTools.clear();
  state.liveProfiles.clear();
  const log = loadDm(p.id);
  const hidden = Math.max(0, log.length - dmRenderWindow);
  const visible = hidden > 0 ? log.slice(hidden) : log;
  if (hidden > 0) {
    const more = document.createElement("button");
    more.className = "load-earlier";
    more.textContent = `↑ Load ${Math.min(hidden, DM_RENDER_WINDOW)} earlier messages (${hidden} hidden)`;
    more.addEventListener("click", () => {
      const keepTop = transcript.scrollTop;
      const oldHeight = transcript.scrollHeight;
      dmRenderWindow += DM_RENDER_WINDOW;
      tInner.innerHTML = "";
      renderDmEntries(p);
      transcript.scrollTop = transcript.scrollHeight - oldHeight + keepTop;
    });
    tInner.appendChild(more);
  }
  for (const m of visible) renderDmMessage(p, m);
  input.placeholder = `Private chat with ${(p.emoji ?? "")} ${p.name} — Enter to send`;
  const dmMeta = [
    p.modelLabel ? `model: ${p.modelLabel}` : null,
    `thinking: ${p.thinking ?? "medium"}`,
    p.scheduleMinutes ? `⏰ every ${p.scheduleMinutes} min` : null,
    (p.persona ?? "").replace(/\s+/g, " ").slice(0, 80) || null,
  ].filter(Boolean).join(" · ");
  addSystemNote(`💬 Private chat with @${p.name}${dmMeta ? " — " + dmMeta : ""}`);
  if (p.worktree) {
    const st = await api.invoke("profile:worktree:status", p.id).catch(() => null);
    const exists = st?.ok ? st.data.exists !== false : false;
    const changes = st?.ok ? (st.data.changes ?? []) : [];
    const state2 = !exists
      ? "will be created on first message"
      : (changes.length ? `unmerged changes: ${changes.join(", ")}` : "clean");
    const note = addSystemNote(`🌿 @${p.name} works in its own git worktree — ${state2}`);
    const browse = document.createElement("button");
    browse.className = "retry-btn";
    browse.style.marginLeft = "8px";
    browse.style.color = "#cfc8ff";
    browse.style.borderColor = "var(--accent)";
    browse.textContent = "browse worktree";
    browse.addEventListener("click", () => {
      toggleDock(true);
      document.querySelector('.dock-tab[data-tab="files"]').click();
      loadTreeDir(".pd-worktrees/" + p.id, $("file-tree"));
    });
    note.appendChild(browse);
  }
  updateWindowTitle();
  scrollBottom(true);
  input.focus();
}

function renderDmEntries(p) {
  const log = loadDm(p.id);
  const start = Math.max(0, log.length - dmRenderWindow);
  for (const m of log.slice(start)) renderDmMessage(p, m);
}

function renderDmMessage(p, m) {
  if (m.role === "user") addUserBubble(m.text, m.images);
  else {
    const live = ensureProfileAssistant(p);
    live.textEl.innerHTML = md(m.text);
    decorateCodeBlocks(live.bubble);
    state.liveProfiles.delete(p.id);
  }
}

// Scroll to and flash the DM message containing `term` (search jump).
function scrollToDmMatch(p, term) {
  const needle = (term ?? "").toLowerCase();
  if (!needle) return;
  const target = [...tInner.querySelectorAll(".msg")].find((el) =>
    (el.dataset.searchText ?? el.innerText).toLowerCase().includes(needle.slice(0, 30)));
  if (!target) return;
  target.scrollIntoView({ block: "center" });
  target.style.transition = "background 0.4s";
  target.style.background = "rgba(124,108,240,0.18)";
  setTimeout(() => { target.style.background = ""; }, 1200);
}

function dmContextFor(pid) {
  const log = loadDm(pid);
  const start = dmCtxIdx.get(pid) ?? Math.max(0, log.length - 20);
  const msgs = log.slice(start);
  dmCtxIdx.set(pid, log.length);
  if (!msgs.length) return "";
  let body = msgs.map((m) => m.role === "user" ? `[user]: ${m.text}` : `[you]: ${m.text}`).join("\n");
  if (body.length > 8000) body = "…[older context truncated]\n" + body.slice(-8000);
  return "Earlier private conversation for continuity:\n" + body;
}

async function sendDmPrompt(text, images) {
  const p = profileById(state.activeBotId);
  if (!p) { showNotice("This bot no longer exists.", true); return; }
  const log = loadDm(p.id);
  log.push({ role: "user", text, images, ts: Date.now() });
  saveDm(p.id);
  addUserBubble(text, images);
  dmActivePid = p.id;
  setStreaming(true);
  renderProfileList();
  const ctx = dmContextFor(p.id);
  const prompt = (ctx ? ctx + "\n\n" : "") +
    "Continue this private 1:1 conversation. You have full tools and share the working directory.";
  const res = await api.invoke("profile:prompt", p.id, prompt, images);
  if (!res.ok) {
    showNotice(`@${p.name}: ${res.error}`, true);
    dmActivePid = null;
    setStreaming(false);
  }
}

function invalidateBotContext(pid) {
  lastContextIdx[pid] = Math.max(0, groupLog.length - 12);
}

function contextForProfile(pid) {
  // Fresh sessions (app restart) get a longer memory window so bots keep
  // long-term continuity; within a run, incremental context suffices.
  const defaultStart = state.sessionFresh ? Math.max(0, groupLog.length - 30) : Math.max(0, groupLog.length - 12);
  const start = lastContextIdx[pid] ?? defaultStart;
  const msgs = groupLog.slice(start);
  lastContextIdx[pid] = groupLog.length;
  if (msgs.length >= 12) state.sessionFresh = false; // long seed delivered
  if (!msgs.length) return "";
  let body = msgs.map((m) => m.role === "user" ? `[user]: ${m.text}` : `[${m.name}]: ${m.text}`).join("\n");
  if (body.length > 8000) body = "…[older context truncated]\n" + body.slice(-8000);
  return "Conversation so far in the group chat:\n" + body +
    "\n(earlier turns you already know are omitted)"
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
  wrap.dataset.searchText = "";
  wrap.dataset.sender = p.name;
  const badge = document.createElement("div");
  badge.className = "pf-badge";
  const initial = (p.name ?? "?").charAt(0).toUpperCase();
  badge.innerHTML = `<span class="pf-avatar" style="background:${p.color}18;border:1.5px solid ${p.color}44;color:${p.color}">${esc(initial)}</span>` +
    `<span class="pf-status-dot" style="background:${p.color}"></span>${esc((p.emoji ?? "") + " " + p.name)}`;
  badge.dataset.pid = p.id;
  badge.title = badgeTitleFor(p);
  const handoff = document.createElement("button");
  handoff.className = "handoff-btn";
  handoff.title = "Hand this reply to another bot to continue the work";
  handoff.textContent = "➦ hand off";
  handoff.addEventListener("click", () => chooseHandoffTarget(p, live));
  badge.appendChild(handoff);
  if (state.view === "bot" && state.activeBotId === p.id) {
    const reset = document.createElement("button");
    reset.className = "handoff-btn";
    reset.title = "Reset this bot's session memory (history is kept; context replays from recent chat)";
    reset.textContent = "🧠 reset";
    reset.addEventListener("click", async () => {
      if (!confirm(`Reset @${p.name}'s session memory? The DM history stays; the bot starts with a fresh brain.`)) return;
      const res = await api.invoke("profile:reset", p.id);
      if (!res.ok) { showNotice(res.error, true); return; }
      invalidateBotContext(p.id);
      showNotice(`@${p.name}: session memory reset`);
      if (typeof recordActivity === "function") recordActivity({ pid: p.id, text: "session memory reset" });
      setTimeout(hideNotice, 5000);
    });
    badge.appendChild(reset);
    const cont = document.createElement("button");
    cont.className = "handoff-btn";
    cont.title = "Ask this bot to continue its previous task";
    cont.textContent = "↻ continue";
    cont.addEventListener("click", () => {
      if (dmActivePid) { showNotice(`@${p.name} is still working.`, true); return; }
      dmActivePid = p.id;
      setStreaming(true);
      renderProfileList();
      api.invoke("profile:prompt", p.id, "Continue your previous task from where you left off.")
        .then((res) => {
          if (!res.ok) { showNotice(`@${p.name}: ${res.error}`, true); dmActivePid = null; setStreaming(false); }
        });
    });
    badge.appendChild(cont);
  }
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

function applyLocalLifetime(pid, usage) {
  const p = profileById(pid);
  if (!p) return;
  const cur = normalizeLifetime(p.lifetimeUsage);
  cur.input += usage?.input ?? 0;
  cur.output += usage?.output ?? 0;
  cur.cost += usage?.cost?.total ?? 0;
  cur.requests += 1;
  p.lifetimeUsage = cur;
}

function safeUsageForLifetime(usage) {
  return {
    input: usage?.input ?? 0,
    output: usage?.output ?? 0,
    cost: { total: usage?.cost?.total ?? 0 },
    requests: 1,
  };
}

function finalizeProfileMessage(pid, message) {
  const p = profileById(pid);
  const live = state.liveProfiles.get(pid);
  state.liveProfiles.delete(pid);
  const parts = Array.isArray(message?.content) ? message.content : [];
  const text = parts.filter((c) => c.type === "text").map((c) => c.text).join("\n");
  if (message?.usage) applyLocalLifetime(pid, safeUsageForLifetime(message.usage));
  trackUsage(message?.usage, pid, p?.name);
  if (p) p.lastReplyAt = Date.now();
  if (message?.usage) {
    const life = safeUsageForLifetime(message.usage);
    applyLocalLifetime(pid, life);
    api.invoke("profile:record-usage", pid, {
      input: life.input, output: life.output,
      cost: life.cost, requests: life.requests,
    });
  }
  // Always record the reply in its conversation log, even if the user has
  // switched views and the live bubble no longer exists.
  if (p && text) {
    const isDm = dmActivePid === pid;
    if (isDm) {
      const log = loadDm(pid);
      log.push({ role: "profile", text, ts: Date.now() });
      saveDm(pid);
    } else {
      groupLog.push({ role: "profile", profileId: pid, name: p.name, text, ts: Date.now() });
      saveGroupLog();
    }
    // desktop notification when user isn't looking at this conversation
    if (!document.hasFocus()) {
      notifyDone(`@${p.name} replied`, text.slice(0, 100));
    }
  }
  if (state.view !== "bot" || state.activeBotId !== pid) {
    dmUnread.add(pid);
    renderProfileList();
  }
  if (p && text && typeof recordActivity === "function") {
    const isSynthRound = state.synthesisParticipants?.has(pid);
    const isSynthResult = synthesisResultPid === pid;
    const prefix = isSynthResult ? "✦ synthesis result: "
      : isSynthRound ? "✦ synthesis round: "
      : (dmActivePid === pid ? "DM reply: " : "group reply: ");
    recordActivity({ pid, text: prefix + text.replace(/\s+/g, " ").slice(0, 90) });
  }
  if (!live) return;
  live.textEl.innerHTML = text ? md(text) : "<em>(no text reply)</em>";
  decorateCodeBlocks(live.bubble);
  addCopyMessageButton(live.bubble, () => live.textEl.innerText);
  speakText(text);
  live.el.dataset.searchText = `${p?.name ?? ""} ${text}`;
  // visual distinction for orchestration phases
  if (state.synthesisParticipants?.has(pid)) {
    const tag = document.createElement("span");
    tag.className = "phase-tag";
    tag.textContent = "✦ parallel round";
    badge.prepend(tag);
  } else if (synthesisResultPid === pid) {
    const tag = document.createElement("span");
    tag.className = "phase-tag phase-result";
    tag.textContent = "✦ synthesis result";
    badge.prepend(tag);
  }
  if (!badge.title.includes("last reply")) badge.title += ` · last reply ${replyTs}`;
  if (state.view !== "bot" || state.activeBotId !== pid) {
    dmUnread.add(pid);
    renderProfileList();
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
      if (typeof recordActivity === "function") {
        recordActivity({ pid, text: `tool ${event.toolName}(${summarizeArgs(event.args)})` });
      }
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
          state.synthesisParticipants = null;
          setStreaming(false);
          renderProfileList();
        }
      } else if (state.activeProfileId === pid || dmActivePid === pid || synthesisResultPid === pid) {
        if (!document.hasFocus() && p2) notifyDone(`@${p2.name} finished`, `${p2.name} completed its reply.`);
        const wasSynth = synthesisResultPid === pid;
        const wasDm = dmActivePid === pid;
        state.roundActive = false;
        state.activeProfileId = null;
        dmActivePid = wasDm ? null : dmActivePid;
        if (wasSynth) synthesisResultPid = null;
        setStreaming(false);
        renderProfileList();
        if (!wasDm) runRound(); // next mentioned bot, or finishes the round
      }
      break;
    }
    case "host_error": {
      showNotice(`@${p?.name ?? pid}: ${event.message}`, true);
      if (state.parallelPending.has(pid)) {
        state.parallelPending.delete(pid);
        if (state.parallelPending.size === 0 && state.roundQueue.length === 0) { state.roundActive = false; setStreaming(false); }
      } else if (state.activeProfileId === pid || dmActivePid === pid) {
        state.roundActive = false; state.activeProfileId = null; dmActivePid = null;
        runRound();
      }
      break;
    }
  }
}

function badgeTitleFor(p) {
  const usage = state.usageBySpeaker.get(p.id);
  const life = normalizeLifetime(p.lifetimeUsage);
  const personaShort = (p.persona ?? "").replace(/\s+/g, " ").slice(0, 90);
  const kfmt = (n) => n >= 1000 ? (n / 1000).toFixed(1) + "k" : String(n);
  return [
    p.modelLabel ? `model: ${p.modelLabel}` : null,
    p.lastUsedModel && p.lastUsedModel !== p.modelId ? `⚠ actual model: ${p.lastUsedModel}` : null,
    `thinking: ${p.thinking ?? "medium"}`,
    p.worktree ? "own git worktree" : null,
    p.scheduleMinutes ? `scheduled every ${p.scheduleMinutes} min` : null,
    personaShort ? `persona: ${personaShort}` : null,
    usage ? `this session: ↑${kfmt(usage.input)} ↓${kfmt(usage.output)} · $${usage.cost.toFixed(4)} (${usage.requests} replies)` : null,
    life.requests ? `lifetime: ↑${kfmt(life.input)} ↓${kfmt(life.output)} · $${life.cost.toFixed(4)} (${life.requests} replies)` : null,
  ].filter(Boolean).join(" · ");
}

function normalizeLifetime(u) {
  const v = u && typeof u === "object" ? u : {};
  return {
    input: Number(v.input) || 0,
    output: Number(v.output) || 0,
    cost: Number(v.cost) || 0,
    requests: Number(v.requests) || 0,
  };
}

function refreshBadgeTitles() {
  document.querySelectorAll(".msg-profile .pf-badge[data-pid]").forEach((badge) => {
    const p = profileById(badge.dataset.pid);
    if (!p) return;
    const usage = state.usageBySpeaker.get(p.id);
    let title = badgeTitleFor(p);
    if (usage) title += ` · session: ${usage.requests} replies`;
    badge.title = title;
  });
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
    card = { el: d, bodyEl: d.querySelector(".tool-body"), statusEl: status, argEl: d.querySelector(".tool-arg"), toolName, output: "" };
    live.tools.set(toolCallId, card);
    scrollBottom(false);
  }
  mutate(card);
}

const GROUP_RENDER_WINDOW = 200;
let groupRenderWindow = GROUP_RENDER_WINDOW;

function renderGroupLog() {
  if (state.view !== "group") return;
  tInner.innerHTML = "";
  state.liveProfiles.clear();
  const hidden = Math.max(0, groupLog.length - groupRenderWindow);
  const visible = hidden > 0 ? groupLog.slice(hidden) : groupLog;
  if (hidden > 0) {
    const more = document.createElement("button");
    more.className = "load-earlier";
    more.textContent = `↑ Load ${Math.min(hidden, GROUP_RENDER_WINDOW)} earlier messages (${hidden} hidden)`;
    more.addEventListener("click", () => {
      const keepTop = transcript.scrollTop;
      const oldHeight = transcript.scrollHeight;
      groupRenderWindow += GROUP_RENDER_WINDOW;
      renderGroupLog();
      transcript.scrollTop = transcript.scrollHeight - oldHeight + keepTop;
    });
    tInner.appendChild(more);
  }
  renderGroupEntries(visible);
}

function renderGroupEntries(visible) {
  for (const m of visible) {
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
  if (state.view === "bot") {
    const p = profileById(state.activeBotId);
    const log = p ? loadDm(p.id) : [];
    if (log.length && !confirm(`Clear the DM with ${p.name}?`)) return;
    dmLogs.set(p.id, []);
    dmCtxIdx.set(p.id, 0);
    saveDm(p.id);
    tInner.innerHTML = "";
    state.liveProfiles.clear();
    return;
  }
  if (state.view !== "group" && !state.streaming
      && (state.mainMessages ?? []).length === 0) {
    showNotice("Already on a new chat.");
    return;
  }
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
  const prevCwd = state.cwd;
  const res = await api.invoke("cwd:set");
  if (res.ok && res.data) {
    const same = res.data.cwd === prevCwd;
    applyState(res.data);
    await loadMessages();
    if (!same) {
      for (const p of state.profiles) invalidateBotContext(p.id);
      loadedDirs.clear();
      refreshDock();
    }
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

