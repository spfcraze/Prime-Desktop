// prime-desktop unit tests — run: node tests/run-tests.mjs
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); console.log(`  ok  ${name}`); passed++; }
  catch (err) { console.error(`FAIL  ${name}: ${err.message}`); failed++; }
};

// 1. every source file parses
for (const f of ["src/main.js", "src/agent-host.js", "src/profile-manager.js",
                 "src/safe.js", "src/path-util.js", "src/debug-hooks.js", "src/preload.cjs"]) {
  test(`syntax: ${f}`, () => {
    execFileSync("node", ["--check", path.join(root, f)], { stdio: "pipe" });
  });
}

// 2. safe(): serialization limits
const { safe } = await import(path.join(root, "src/safe.js"));
test("safe: primitives pass through", () => {
  assert.equal(safe(1), 1);
  assert.equal(safe(true), true);
  assert.equal(safe(null), null);
  assert.equal(safe("hi"), "hi");
});
test("safe: truncates long strings", () => {
  const out = safe("x".repeat(30000));
  assert.ok(out.length < 30000 && out.endsWith("…[truncated]"));
});
test("safe: depth limit", () => {
  let deep = {}; let cur = deep;
  for (let i = 0; i < 30; i++) { cur.next = {}; cur = cur.next; }
  assert.equal(safe(deep).next.next.next.next.next.next.next.next, "[deep]");
});
test("safe: serializes functions to strings without throwing", () => {
  const out = safe({ fn: () => 1 });
  assert.equal(typeof out.fn, "string");
});

// 3. confine(): path escape protection
const { confine } = await import(path.join(root, "src/path-util.js"));
test("confine: allows paths inside root", () => {
  assert.equal(confine("/tmp/repo", "src/app.js"), path.resolve("/tmp/repo/src/app.js"));
  assert.equal(confine("/tmp/repo", "."), path.resolve("/tmp/repo"));
});
test("confine: rejects traversal", () => {
  assert.throws(() => confine("/tmp/repo", "../secrets"));
  assert.throws(() => confine("/tmp/repo", "/etc/passwd"));
  assert.throws(() => confine("/tmp/repo", "src/../../.."));
});
test("confine: separator-aware prefix check", () => {
  // /tmp/repo2 must not be treated as inside /tmp/repo (classic prefix bug)
  assert.throws(() => confine("/tmp/repo", "../repo2/file"));
  // but a root whose name shares a prefix is fine as the root itself
  assert.equal(confine("/tmp/repo2", "file"), path.resolve("/tmp/repo2/file"));
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
