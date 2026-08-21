// Serialize SDK objects for IPC: JSON-safe, depth- and length-limited.
export function safe(value, depth = 0) {
  const MAX_DEPTH = 8;
  const MAX_STR = 20_000;
  try {
    if (value === null || typeof value === "number" || typeof value === "boolean") return value;
    if (typeof value === "string") return value.length > MAX_STR ? value.slice(0, MAX_STR) + "…[truncated]" : value;
    if (typeof value !== "object") return String(value);
    if (depth >= MAX_DEPTH) return "[deep]";
    if (Array.isArray(value)) return value.slice(0, 200).map((v) => safe(v, depth + 1));
    const out = {};
    for (const k of Object.keys(value).slice(0, 100)) {
      try { out[k] = safe(value[k], depth + 1); } catch { out[k] = "[unserializable]"; }
    }
    return out;
  } catch {
    return "[unserializable]";
  }
}
