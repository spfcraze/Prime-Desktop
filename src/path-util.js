// Filesystem path confinement for IPC-exposed file operations.
import path from "node:path";

/** Resolve target inside root; throw if it escapes. */
export function confine(root, target) {
  const resolved = path.resolve(root, target || ".");
  const normRoot = path.resolve(root);
  if (resolved !== normRoot && !resolved.startsWith(normRoot + path.sep)) {
    throw new Error("Path escapes the working directory");
  }
  return resolved;
}
