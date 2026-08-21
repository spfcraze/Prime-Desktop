/* bot activity feed: live reverse-chronological feed of bot events across all bots.
   Loaded as a classic script after dock.js. Other modules append entries via the
   global recordActivity() (guard call sites with a typeof check for load order). */
"use strict";

const ACTIVITY_CAP = 200;
const ACTIVITY_STORE_KEY = "pd_activity_feed";
const activityFeed = (() => {
  // restore the last 100 entries from the previous session
  try {
    const saved = JSON.parse(localStorage.getItem(ACTIVITY_STORE_KEY) ?? "[]");
    if (Array.isArray(saved)) return saved.slice(-100);
  } catch {}
  return [];
})(); // oldest first; rendered newest first

function recordActivity(entry) {
  const p = entry?.pid && typeof profileById === "function" ? profileById(entry.pid) : null;
  const item = {
    ts: entry?.ts ?? Date.now(),
    who: entry?.who ?? (p ? `${p.emoji ?? "🤖"} ${p.name}` : "🤖 bot"),
    text: String(entry?.text ?? ""),
  };
  activityFeed.push(item);
  if (activityFeed.length > ACTIVITY_CAP) activityFeed.splice(0, activityFeed.length - ACTIVITY_CAP);
  try { localStorage.setItem(ACTIVITY_STORE_KEY, JSON.stringify(activityFeed.slice(-100))); } catch {}
  // throttle: tool events can arrive in bursts; re-render at most every 400ms
  if (state.dockTab === "activity" && !$("dock").classList.contains("hidden")) {
    if (!renderActivity._pending) {
      renderActivity._pending = setTimeout(() => { renderActivity._pending = null; renderActivity(); }, 400);
    }
  }
}

function activityTime(ts) {
  const d = new Date(ts);
  return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
}

function renderActivity() {
  const feed = $("activity-feed");
  if (!feed) return;
  feed.innerHTML = "";
  if (!activityFeed.length) {
    const empty = document.createElement("div");
    empty.className = "dock-hint";
    empty.textContent = "No bot activity yet this session.";
    feed.appendChild(empty);
    return;
  }
  for (let i = activityFeed.length - 1; i >= 0; i--) {
    const item = activityFeed[i];
    const row = document.createElement("div");
    row.className = "act-row";
    const time = document.createElement("span");
    time.className = "act-time";
    time.textContent = activityTime(item.ts);
    const who = document.createElement("span");
    who.className = "act-who";
    who.textContent = item.who;
    const text = document.createElement("span");
    text.className = "act-text";
    text.textContent = item.text;
    row.append(time, who, text);
    feed.appendChild(row);
  }
}

function activityFeedAsText() {
  return activityFeed
    .map((item) => `${activityTime(item.ts)}  ${item.who} — ${item.text}`)
    .join("\n");
}

async function copyActivityFeed() {
  const text = activityFeedAsText();
  try { await navigator.clipboard.writeText(text); } catch { /* clipboard unavailable */ }
  if (typeof showNotice === "function") {
    showNotice(`Copied ${activityFeed.length} activity ${activityFeed.length === 1 ? "entry" : "entries"}`);
    setTimeout(() => hideNotice(), 3000);
  }
}


$("activity-copy").addEventListener("click", () => copyActivityFeed());
