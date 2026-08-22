// Pure renderer helpers. Loaded as a classic script (globals) in the app;
// also CommonJS-exported so node tests can exercise the same code.
"use strict";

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

/** Escape text then wrap case-insensitive occurrences of term in <mark>. */
function highlightSnippet(text, term) {
  if (!term || !text) return escLike(text);
  const lower = text.toLowerCase();
  const needle = term.toLowerCase();
  let out = "";
  let pos = 0;
  while (true) {
    const idx = lower.indexOf(needle, pos);
    if (idx === -1) { out += escLike(text.slice(pos)); break; }
    out += escLike(text.slice(pos, idx)) + "<mark>" + escLike(text.slice(idx, idx + needle.length)) + "</mark>";
    pos = idx + needle.length;
  }
  return out;
}

function escLike(s) {
  const d = { textContent: s, innerHTML: "" };
  // minimal entity escaping without DOM dependency
  return String(s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function summarizeArgs(args) {
  try {
    const s = typeof args === "string" ? args : JSON.stringify(args);
    return s && s.length > 90 ? s.slice(0, 90) + "…" : s ?? "";
  } catch { return ""; }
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

const FILE_PATH_RE = /[\w.\-/@+]{2,200}/g;
function extractPaths(args) {
  const out = new Set();
  const walk = (v) => {
    if (typeof v === "string") {
      if (v.includes("/") || /\.[a-z0-9]{1,6}$/i.test(v)) {
        for (const m of v.matchAll(FILE_PATH_RE)) {
          if (/\.[a-z0-9]{1,6}$/i.test(m[0]) && !m[0].startsWith("http")) out.add(m[0]);
        }
      }
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(args);
  return [...out].slice(0, 5);
}

/**
 * Parse @bot mentions. Returns profile ids in first-mentioned order.
 * "@all" resolves to every profile (muted ones excluded in group view).
 * Explicit @Name mentions always match, even for muted bots.
 */
function parseMentionsIn(text, profiles, groupView) {
  if (/@\ball\b/i.test(text) && profiles.length) {
    return profiles.filter((p) => groupView ? !p.muted : true).map((p) => p.id);
  }
  // Find the first occurrence of each profile name, ordered by position in the
  // text (so round-based replies follow the order the user typed). Ties and
  // overlaps resolve to the longer name, preventing prefix shadowing
  // (e.g. a bot named "Dev" must not swallow "@DevOps").
  const matches = [];
  for (const p of profiles) {
    const re = new RegExp("@" + p.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
    const m = re.exec(text);
    if (m) matches.push({ id: p.id, start: m.index, len: m[0].length });
  }
  matches.sort((x, y) => x.start - y.start || y.len - x.len);
  const out = [];
  let lastEnd = -1;
  for (const m of matches) {
    if (m.start >= lastEnd) {
      out.push(m.id);
      lastEnd = m.start + m.len;
    }
  }
  return out;
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { relTime, summarizeArgs, toolResultPreview, extractPaths, parseMentionsIn, highlightSnippet, escLike };
}
