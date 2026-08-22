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

// 4. renderer helpers (classic-script module shared with the app)
// helpers.js is a classic script (browser globals); evaluate it with a CJS shim.
const { readFileSync } = await import("node:fs");
const helpersSource = readFileSync(path.join(root, "src/renderer/helpers.js"), "utf8");
const shim = { exports: {} };
new Function("module", "exports", helpersSource)(shim, shim.exports);
const H = shim.exports;
test("helpers: relTime buckets", () => {
  const now = Date.now();
  assert.equal(H.relTime(now), "just now");
  assert.equal(H.relTime(now - 5 * 60000), "5m ago");
  assert.equal(H.relTime(now - 3 * 3600000), "3h ago");
  assert.equal(H.relTime(now - 2 * 86400000), "2d ago");
});
test("helpers: summarizeArgs truncates at 90 chars", () => {
  assert.equal(H.summarizeArgs({ a: 1 }), '{"a":1}');
  const long = H.summarizeArgs("x".repeat(200));
  assert.ok(long.length <= 91 && long.endsWith("…"));
});
test("helpers: toolResultPreview unwraps content arrays", () => {
  assert.equal(H.toolResultPreview({ content: [{ type: "text", text: "hi" }] }), "hi");
  assert.equal(H.toolResultPreview("plain"), "plain");
  assert.equal(H.toolResultPreview(null), "");
});
test("helpers: extractPaths finds file-like strings", () => {
  const paths = H.extractPaths({ path: "src/app.js", cmd: "cat README.md", url: "https://x.com/a.js" });
  assert.ok(paths.includes("src/app.js"));
  assert.ok(paths.includes("README.md"));
  assert.ok(!paths.some((p) => p.startsWith("http")));
});
test("helpers: parseMentionsIn order + @all + mute", () => {
  const profiles = [
    { id: "a", name: "Architect" }, { id: "c", name: "Coder" }, { id: "q", name: "QA" },
  ];
  // mentions follow TEXT order (round replies speak in the order typed)
  assert.deepEqual(H.parseMentionsIn("hey @Coder and @Architect", profiles, true), ["c", "a"]);
  assert.deepEqual(H.parseMentionsIn("hey @Architect then @Coder", profiles, true), ["a", "c"]);
  // longest name wins on overlap (prefix shadowing)
  const shadow = [{ id: "d", name: "Dev" }, { id: "do", name: "DevOps" }];
  assert.deepEqual(H.parseMentionsIn("@DevOps ship it", shadow, true), ["do"]);
  assert.deepEqual(H.parseMentionsIn("@Dev ship it", shadow, true), ["d"]);
  // case-variant duplicates of the same bot collapse to one entry
  assert.deepEqual(H.parseMentionsIn("@Coder and @CODER", profiles, true), ["c"]);
  assert.deepEqual(H.parseMentionsIn("@all plan it", profiles, true), ["a", "c", "q"]);
  const muted = profiles.map((p) => p.id === "c" ? { ...p, muted: true } : p);
  assert.deepEqual(H.parseMentionsIn("@all plan it", muted, true), ["a", "q"]);
  // explicit mention of a muted bot still matches
  assert.deepEqual(H.parseMentionsIn("@Coder go", muted, true), ["c"]);
  assert.deepEqual(H.parseMentionsIn("no mentions", profiles, true), []);
  // mentions are case-insensitive
  assert.deepEqual(H.parseMentionsIn("hey @coder and @ARCHITECT", profiles, true), ["c", "a"]);
});

test("helpers: highlightSnippet basic + case-insensitive", () => {
  const out = H.highlightSnippet("Review the worktree merge flow", "worktree");
  assert.ok(out.includes("<mark>worktree</mark>"), "term wrapped in mark");
});
test("helpers: highlightSnippet multiple matches", () => {
  const out = H.highlightSnippet("plan a plan b plan c", "plan");
  assert.equal(out.split("<mark>").length - 1, 3);
});
test("helpers: highlightSnippet escapes HTML in text and term", () => {
  const out = H.highlightSnippet("<b>alert</b>", "<b>");
  assert.ok(out.includes("&lt;b&gt;"), "HTML escaped");
  assert.ok(!out.includes("<b>alert"), "raw HTML not injected");
});
test("helpers: highlightSnippet regex special chars safe", () => {
  const out = H.highlightSnippet("file plan.md here", "plan.md");
  assert.ok(out.includes("<mark>plan.md</mark>"), "literal dot matched");
});

// 5. ProfileManager config cleaning + persistence (stubbed host — no SDK needed)
const { ProfileManager } = await import(path.join(root, "src/profile-manager.js"));
const os = await import("node:os");
const tmpStore = path.join(os.tmpdir(), `pd-test-profiles-${Date.now()}.json`);
const stubHost = { runtime: { cwd: "/tmp/pd-stub-cwd" }, modelRegistry: { find: () => null }, authStorage: {} };
const pm = new ProfileManager({ sdk: {}, host: stubHost, send: () => {}, storePath: tmpStore });

test("profiles: save cleans and validates config", () => {
  const cfg = pm.save({ id: "t1", name: "  Architect  ", emoji: "🏗️🤖extra", color: "javascript:alert(1)",
    provider: "openrouter", modelId: "m1", thinking: "high", persona: "  plan  ", worktree: 1, cwd: " /tmp/x ", muted: true });
  assert.equal(cfg.name, "Architect");
  assert.equal(cfg.color, "#7c6cf0");           // invalid color → default
  assert.equal(cfg.worktree, true);             // truthy → boolean
  assert.equal(cfg.cwd, "/tmp/x");              // trimmed
  assert.equal(cfg.muted, true);
  assert.ok(cfg.emoji.length <= 8);
});
test("profiles: save rejects missing name/id", () => {
  assert.throws(() => pm.save({ id: "t2" }));
  assert.throws(() => pm.save({ name: "no-id" }));
});
test("profiles: persistence roundtrip + remove", () => {
  const pm2 = new ProfileManager({ sdk: {}, host: stubHost, send: () => {}, storePath: tmpStore });
  assert.equal(pm2.list().length, 1);
  assert.equal(pm2.list()[0].name, "Architect");
  pm2.remove("t1");
  assert.equal(pm2.list().length, 0);
});
test("profiles: botCwd validates existence", () => {
  const pm3 = new ProfileManager({ sdk: {}, host: stubHost, send: () => {}, storePath: tmpStore });
  pm3.save({ id: "t3", name: "X", cwd: "/tmp" });
  assert.equal(pm3.botCwd({ cwd: "/tmp" }), "/tmp");
  assert.throws(() => pm3.botCwd({ cwd: "/definitely/not/here" }));
  assert.equal(pm3.botCwd({}), "/tmp/pd-stub-cwd"); // falls back to app cwd
});

// 6. remote-input bridge: token gate + event injection (stub window, ephemeral port)
const { startRemoteInput } = await import(path.join(root, "src/remote-input.js"));
const injected = [];
const stubWin = {
  isDestroyed: () => false,
  webContents: { sendInputEvent: (ev) => injected.push(ev) },
};
test("remote-input: rejects without token, applies with token", async () => {
  process.env.PRIME_DESKTOP_INPUT_TOKEN = "testtoken123";
  const server = startRemoteInput(stubWin, 0); // port 0 = OS-assigned ephemeral
  await new Promise((r) => setTimeout(r, 150));
  const addr = server.address();
  const url = `http://127.0.0.1:${addr.port}/input`;
  const post = async (body, tok) => {
    const headers = { "Content-Type": "application/json" };
    if (tok) headers["x-auth"] = tok;
    try {
      const res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
      return { status: res.status, body: await res.json() };
    } catch (err) { return { status: 0, err: String(err) }; }
  };
  const noTok = await post({ type: "click", x: 1, y: 1 });
  assert.equal(noTok.status, 401, "missing token must 401");
  assert.equal(injected.length, 0, "no events injected without token");
  const badTok = await post({ type: "click", x: 1, y: 1 }, "wrong");
  assert.equal(badTok.status, 401, "wrong token must 401");
  const ok = await post([{ type: "click", x: 5, y: 6 }, { type: "key", keyCode: "Enter" }], "testtoken123");
  assert.equal(ok.status, 200, "valid token accepted");
  assert.ok(injected.length >= 3, "events injected with valid token");
  // eval double-gate: even with a valid token it is off unless ALLOW_EVAL=1
  delete process.env.PRIME_DESKTOP_ALLOW_EVAL;
  const evalRes = await post({ eval: "1+1" }, "testtoken123");
  assert.equal(evalRes.body.ok, false, "eval disabled by default");
  // verify exact injected payloads per event type
  const types = injected.map((e) => e.type);
  assert.ok(types.includes("mouseDown") && types.includes("mouseUp"), "click pair injected");
  const click = injected.find((e) => e.type === "mouseDown");
  assert.deepEqual([click.x, click.y, click.button, click.clickCount], [5, 6, "left", 1]);
  assert.ok(types.includes("keyDown") && injected.some((e) => e.keyCode === "Enter"), "key injected");
  server.close();
  delete process.env.PRIME_DESKTOP_INPUT_TOKEN;
});
test("remote-input: text event emits one char event per character", async () => {
  process.env.PRIME_DESKTOP_INPUT_TOKEN = "tok";
  const chars = [];
  const stub = { isDestroyed: () => false, webContents: { sendInputEvent: (e) => chars.push(e.keyCode) } };
  const server = startRemoteInput(stub, 0);
  await new Promise((r) => setTimeout(r, 120));
  const addr = server.address();
  await fetch(`http://127.0.0.1:${addr.port}/input`, { method: "POST",
    headers: { "Content-Type": "application/json", "x-auth": "tok" },
    body: JSON.stringify({ type: "text", text: "ab" }) });
  assert.deepEqual(chars, ["a", "b"]);
  server.close();
  delete process.env.PRIME_DESKTOP_INPUT_TOKEN;
});

// 7. ProfileManager worktree lifecycle against a real temp git repo
test("profiles: worktree create → status → merge → remove", async () => {
  const fs = await import("node:fs");
  const repo = path.join(os.tmpdir(), `pd-wt-test-${Date.now()}`);
  const g = (args, cwd) => execFileSync("git", args, { cwd, encoding: "utf8" });
  fs.mkdirSync(repo, { recursive: true });
  g(["init", "-q"], repo);
  g(["config", "user.email", "t@t"], repo);
  g(["config", "user.name", "t"], repo);
  fs.writeFileSync(path.join(repo, "base.txt"), "base\n");
  g(["add", "-A"], repo); g(["commit", "-qm", "init"], repo);

  const store = path.join(os.tmpdir(), `pd-wt-store-${Date.now()}.json`);
  const pm = new ProfileManager({ sdk: {}, host: { runtime: { cwd: repo }, modelRegistry: { find: () => null }, authStorage: {} }, send: () => {}, storePath: store });
  pm.save({ id: "wt1", name: "WtBot", worktree: true });

  const wt = pm.ensureWorktree("wt1");
  assert.ok(fs.existsSync(path.join(wt, ".git")), "worktree created");
  assert.ok(g(["rev-parse", "--verify", "pd/wt1"], repo).trim().length === 40, "branch created");

  // simulate bot work inside the worktree
  fs.writeFileSync(path.join(wt, "feature.txt"), "WORKING\n");

  const status = pm.worktreeStatus("wt1");
  assert.ok(status.changes.includes("feature.txt"), "status sees the change");

  const merge = pm.mergeWorktree("wt1");
  assert.ok(merge.merged > 0, "merge produced a patch");
  assert.equal(fs.readFileSync(path.join(repo, "feature.txt"), "utf8"), "WORKING\n", "merged into main tree");

  // main repo status must not show .pd-worktrees (auto-excluded)
  const mainStatus = g(["status", "--porcelain"], repo).trim();
  assert.ok(!mainStatus.includes(".pd-worktrees"), "worktree dir excluded from main status");

  pm.removeWorktree("wt1");
  assert.ok(!fs.existsSync(wt), "worktree removed");
  fs.rmSync(repo, { recursive: true, force: true });
  fs.rmSync(store, { force: true });
});

// 8. ProfileManager export/import roundtrip (file-level)
test("profiles: export/import JSON roundtrip", async () => {
  const fsp = await import("node:fs/promises");
  const store1 = path.join(os.tmpdir(), `pd-exp-${Date.now()}.json`);
  const pm1 = new ProfileManager({ sdk: {}, host: stubHost, send: () => {}, storePath: store1 });
  pm1.save({ id: "e1", name: "Exporter", thinking: "low", persona: "x" });
  pm1.save({ id: "e2", name: "Exporter2", worktree: true, muted: true });
  const data = JSON.parse(await fsp.readFile(store1, "utf8"));
  assert.ok(Array.isArray(data.profiles) && data.profiles.length === 2);

  const store2 = path.join(os.tmpdir(), `pd-imp-${Date.now()}.json`);
  const pm2 = new ProfileManager({ sdk: {}, host: stubHost, send: () => {}, storePath: store2 });
  let imported = 0;
  for (const cfg of data.profiles) {
    if (!cfg?.id || !cfg?.name) continue;
    pm2.save(cfg); imported++;
  }
  assert.equal(imported, 2);
  assert.equal(pm2.list()[0].name, "Exporter");
  assert.equal(pm2.list()[1].worktree, true);
  assert.equal(pm2.list()[1].muted, true);
});

// 9. session-search: matching, snippets, caps, bad-file tolerance
test("sessions: search matches JSONL text with readable snippets", async () => {
  const { searchSessions } = await import(path.join(root, "src/session-search.js"));
  const fsp = await import("node:fs/promises");
  const dir = path.join(os.tmpdir(), `pd-ss-${Date.now()}`);
  await fsp.mkdir(dir, { recursive: true });
  const line1 = JSON.stringify({ type: "user", message: { content: [{ type: "text", text: "please review the worktree merge flow carefully" }] } });
  const line2 = JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "The worktree merge flow looks correct." }] } });
  const p1 = path.join(dir, "s1.jsonl");
  await fsp.writeFile(p1, line1 + "\n" + line2 + "\n");
  const p2 = path.join(dir, "s2.jsonl");
  await fsp.writeFile(p2, JSON.stringify({ message: "nothing relevant here" }) + "\n");

  const res = await searchSessions({
    infos: [{ path: p1, firstMessage: "review session" }, { path: p2, firstMessage: "other" }],
    readTail: async (p) => await fsp.readFile(p, "utf8"),
    term: "worktree merge",
  });
  assert.equal(res.matches.length, 1);
  assert.equal(res.scanned, 2);
  assert.ok(res.matches[0].snippet.includes("worktree merge flow"), "snippet from parsed JSON text");
  await fsp.rm(dir, { recursive: true, force: true });
});
test("sessions: caps + non-jsonl skip + unreadable tolerance", async () => {
  const { searchSessions } = await import(path.join(root, "src/session-search.js"));
  const fsp = await import("node:fs/promises");
  const infos = [];
  for (let i = 0; i < 5; i++) {
    const p = path.join(os.tmpdir(), `pd-ss-cap-${Date.now()}-${i}.jsonl`);
    await fsp.writeFile(p, JSON.stringify({ text: "match me " + i }) + "\n");
    infos.push({ path: p, id: "s" + i });
  }
  infos.push({ path: "/nonexistent/missing.jsonl", id: "bad" });   // unreadable: tolerated
  infos.push({ path: "/tmp/not-a-transcript.txt", id: "txt" });    // wrong extension: skipped
  const res = await searchSessions({ infos, readTail: async (p) => await fsp.readFile(p, "utf8"),
    term: "match me", maxMatches: 2, maxScan: 3 });
  assert.equal(res.matches.length, 2, "capped at maxMatches");
  assert.equal(res.scanned, 3, "capped at maxScan");
  for (const f of infos.slice(0, 5)) await fsp.rm(f.path, { force: true });
});
test("sessions: short terms return nothing", async () => {
  const { searchSessions } = await import(path.join(root, "src/session-search.js"));
  const res = await searchSessions({ infos: [], readTail: async () => "", term: "a" });
  assert.deepEqual(res.matches, []);
});

test("profiles: schedule fields persist", () => {
  const pmS = new ProfileManager({ sdk: {}, host: stubHost, send: () => {}, storePath: path.join(os.tmpdir(), `pd-sched-${Date.now()}.json`) });
  const cfg = pmS.save({ id: "sched1", name: "Scheduler", scheduleMinutes: 30, schedulePrompt: "status?" });
  assert.equal(cfg.scheduleMinutes, 30);
  assert.equal(cfg.schedulePrompt, "status?");
  const pmR = new ProfileManager({ sdk: {}, host: stubHost, send: () => {}, storePath: path.join(os.tmpdir(), `pd-sched-${Date.now()}-r.json`) });
  pmR.save({ id: "sched2", name: "NoSched", scheduleMinutes: 0 });
  assert.equal(pmR.list().find((x) => x.id === "sched2").scheduleMinutes, null);
});

test("profiles: persona capped at 5000 chars", () => {
  const pmP = new ProfileManager({ sdk: {}, host: stubHost, send: () => {}, storePath: path.join(os.tmpdir(), `pd-pers-${Date.now()}.json`) });
  const long = "x".repeat(10000);
  const cfg = pmP.save({ id: "cap1", name: "Capped", persona: long });
  assert.equal(cfg.persona.length, 5000);
});

test("profiles: invalid thinking level falls back to medium", () => {
  const pm4 = new ProfileManager({ sdk: {}, host: stubHost, send: () => {}, storePath: path.join(os.tmpdir(), `pd-think-${Date.now()}.json`) });
  const cfg = pm4.save({ id: "think1", name: "Thinker", thinking: "extreme-ultra" });
  assert.equal(cfg.thinking, "medium");
  const cfg2 = pm4.save({ id: "think1", name: "Thinker", thinking: "XHIGH" });
  assert.equal(cfg2.thinking, "medium", "case-sensitive whitelist keeps imports predictable");
});

test("bot templates: all presets well-formed", async () => {
  const botsSrc = await fsp_read(path.join(root, "src/renderer/bots.js"), "utf8");
  const start = botsSrc.indexOf("const BOT_TEMPLATES = {");
  assert.ok(start !== -1, "BOT_TEMPLATES found");
  const end = botsSrc.indexOf("};", start);
  const objSrc = botsSrc.slice(start + "const BOT_TEMPLATES = ".length, end + 1);
  const templates = new Function(`return ${objSrc}`)();
  for (const [key, t] of Object.entries(templates)) {
    assert.ok(t.emoji && t.name && t.thinking && (t.persona ?? "").length > 40,
      `template ${key} incomplete`);
  }
  assert.ok(Object.keys(templates).length >= 7, "at least 7 templates");
});

// 10. ProfileManager.compact — requires a live SDK session; smoke: method exists and handles missing bot
test("profiles: compact surfaces SDK errors for unknown bot", async () => {
  const pmC = new ProfileManager({ sdk: {}, host: stubHost, send: () => {}, storePath: path.join(os.tmpdir(), `pd-c-${Date.now()}.json`) });
  await assert.rejects(() => pmC.compact("no-such-bot"), /Unknown profile/);
});

test("profiles: lifetime usage accumulates + persists", () => {
  const store = path.join(os.tmpdir(), `pd-life-${Date.now()}.json`);
  const pmL = new ProfileManager({ sdk: {}, host: stubHost, send: () => {}, storePath: store });
  pmL.save({ id: "lu", name: "Lifetime" });
  pmL.recordUsage("lu", { input: 100, output: 50, cost: { total: 0.01 } });
  pmL.recordUsage("lu", { input: 200, output: 80, cost: { total: 0.02 } });
  const cfg = pmL.list().find((x) => x.id === "lu");
  assert.equal(cfg.lifetimeUsage.input, 300);
  assert.equal(cfg.lifetimeUsage.output, 130);
  assert.equal(cfg.lifetimeUsage.cost.toFixed(2), "0.03");
  assert.equal(cfg.lifetimeUsage.requests, 2);
  const pmR = new ProfileManager({ sdk: {}, host: stubHost, send: () => {}, storePath: store });
  assert.equal(pmR.list().find((x) => x.id === "lu").lifetimeUsage.input, 300);
});

test("profiles: resetLifetimeUsage clears counters", () => {
  const store = path.join(os.tmpdir(), `pd-rst-${Date.now()}.json`);
  const pmR2 = new ProfileManager({ sdk: {}, host: stubHost, send: () => {}, storePath: store });
  pmR2.save({ id: "rs", name: "Resettable" });
  pmR2.recordUsage("rs", { input: 10, output: 5, cost: { total: 0.001 } });
  assert.ok(pmR2.list().find((x) => x.id === "rs").lifetimeUsage.requests === 1);
  pmR2.resetLifetimeUsage("rs");
  const cfg = pmR2.list().find((x) => x.id === "rs");
  assert.equal(cfg.lifetimeUsage.requests, 0);
  assert.equal(cfg.lifetimeUsage.input, 0);
});

test("backup: payload roundtrip restores bots into a fresh store", async () => {
  const fsp = await import("node:fs/promises");
  const s1 = path.join(os.tmpdir(), `pd-bk-1-${Date.now()}.json`);
  const pm1 = new ProfileManager({ sdk: {}, host: stubHost, send: () => {}, storePath: s1 });
  pm1.save({ id: "bk1", name: "BackupBot", persona: "p", worktree: false });
  const exported = JSON.parse(await fsp.readFile(s1, "utf8"));
  assert.equal(exported.profiles.length, 1);
  const s2 = path.join(os.tmpdir(), `pd-bk-2-${Date.now()}.json`);
  const pm2 = new ProfileManager({ sdk: {}, host: stubHost, send: () => {}, storePath: s2 });
  let n = 0;
  for (const cfg of exported.profiles) { pm2.save(cfg); n++; }
  assert.equal(n, 1);
  assert.equal(pm2.list()[0].name, "BackupBot");
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
