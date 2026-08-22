// Full-text search across saved session transcripts.
// I/O is injected so the matching logic is unit-testable.
import path from "node:path";

/**
 * @param {object} opts
 * @param {Array<{path: string, cwd?: string|null, firstMessage?: string|null, id?: string}>} opts.infos
 *   session metadata, newest first (from SessionManager.listAll)
 * @param {(absPath: string, bytes: number) => Promise<string>} opts.readTail
 *   returns up to `bytes` trailing characters of the file
 * @param {string} opts.term  search term (>= 2 chars, case-insensitive)
 * @param {number} [opts.maxMatches=12]
 * @param {number} [opts.maxScan=60]
 * @param {number} [opts.tailBytes=400000]
 */
export async function searchSessions({ infos, readTail, term, maxMatches = 12, maxScan = 60, tailBytes = 400000 }) {
  const needle = String(term ?? "").trim().toLowerCase();
  const matches = [];
  if (needle.length < 2) return { matches, scanned: 0 };
  let scanned = 0;
  for (const info of infos) {
    if (matches.length >= maxMatches || scanned >= maxScan) break;
    // Paths come from trusted listAll() metadata, not user input, so they may
    // span working directories — only sanity-check the extension.
    if (!info.path?.endsWith(".jsonl")) continue;
    try {
      const raw = await readTail(info.path, tailBytes);
      scanned++;
      const lower = raw.toLowerCase();
      const idx = lower.indexOf(needle);
      if (idx === -1) continue;
      let snippet = "";
      let acc = 0;
      for (const line of raw.split("\n")) {
        const lineStart = acc;
        acc += line.length + 1;
        if (lineStart <= idx && idx < lineStart + line.length) {
          try {
            const texts = [];
            const walk = (v) => {
              if (typeof v === "string" && v.length > 20) texts.push(v);
              else if (Array.isArray(v)) v.forEach(walk);
              else if (v && typeof v === "object") Object.values(v).forEach(walk);
            };
            walk(JSON.parse(line));
            const joined = texts.join(" ");
            const t = joined.toLowerCase().indexOf(needle);
            if (t !== -1) snippet = joined.slice(Math.max(0, t - 60), t + 140).replace(/\s+/g, " ");
          } catch { /* line is not JSON */ }
          break;
        }
      }
      if (!snippet) {
        snippet = raw.slice(Math.max(0, idx - 80), idx + 120).replace(/\s+/g, " ");
      }
      const folder = path.dirname(info.path).split(path.sep).pop();
      matches.push({
        path: info.path,
        title: info.firstMessage?.slice(0, 70) ?? info.id,
        folder,
        snippet,
      });
    } catch { /* unreadable session: skip */ }
  }
  return { matches, scanned };
}

/** Convenience wrapper for the Electron main process. */
export async function searchSessionsOnDisk({ infos, term, fsp, maxMatches, maxScan }) {
  return searchSessions({
    infos,
    term,
    maxMatches,
    maxScan,
    readTail: async (absPath, bytes) => {
      const st = await fsp.stat(absPath);
      const len = Math.min(st.size, bytes);
      const buf = Buffer.alloc(len);
      const fh = await fsp.open(absPath, "r");
      await fh.read(buf, 0, len, Math.max(0, st.size - len));
      await fh.close();
      return buf.toString("utf8");
    },
  });
}

export function defaultSearchRoot(..._args) {
  return path.resolve("/");
}
