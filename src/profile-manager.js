// ProfileManager — named bot "profiles" with their own model, thinking level,
// and persona. Each profile gets an in-memory prime-agent session with full
// tools, sharing the app working directory, so bots can collaborate on the
// same project. Events are forwarded tagged with the profile id.
import { readFileSync, writeFileSync, mkdirSync, existsSync, unlinkSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { safe } from "./safe.js";
import { tmpdir } from "node:os";

const THINKING_LEVELS = new Set(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);

function normalizeUsage(u) {
  const v = u && typeof u === "object" ? u : {};
  return {
    input: Number(v.input) || 0,
    output: Number(v.output) || 0,
    cost: Number(v.cost) || 0,
    requests: Number(v.requests) || 0,
  };
}

function addUsage(total, usage) {
  total.input += usage?.input ?? 0;
  total.output += usage?.output ?? 0;
  total.cost += usage?.cost?.total ?? 0;
  total.requests += 1;
}

function git(args, cwd) {
  return execFileSync("git", args, { cwd, encoding: "utf8", timeout: 30000 });
}

export class ProfileManager {
  constructor({ sdk, host, send, storePath }) {
    this.sdk = sdk;
    this.host = host; // AgentHost instance (authStorage, modelRegistry, cwd)
    this.send = send;
    this.storePath = storePath;
    this.profiles = new Map();   // id -> config
    this.sessions = new Map();   // id -> { session, unsubscribe }
    this.load();
  }

  load() {
    try {
      const data = JSON.parse(readFileSync(this.storePath, "utf8"));
      for (const p of data.profiles ?? []) {
        if (p && p.id && p.name) this.profiles.set(p.id, p);
      }
    } catch {
      // first run or corrupt file: start empty
    }
  }

  persist() {
    try {
      mkdirSync(path.dirname(this.storePath), { recursive: true });
      writeFileSync(this.storePath, JSON.stringify({ profiles: [...this.profiles.values()] }, null, 2));
    } catch (err) {
      throw new Error(`Failed to save profiles: ${err?.message ?? err}`);
    }
  }

  list() {
    return [...this.profiles.values()].map((p) => ({
      id: p.id, name: p.name, emoji: p.emoji ?? "🤖", color: p.color ?? "#7c6cf0",
      provider: p.provider ?? null, modelId: p.modelId ?? null,
      modelLabel: p.modelLabel ?? null, thinking: p.thinking ?? "medium",
      persona: p.persona ?? "",
      worktree: !!p.worktree,
      worktreePath: p.worktree ? this.worktreePath(p.id, p.cwd || undefined) : null,
      cwd: p.cwd ?? null,
      muted: !!p.muted,
      lifetimeUsage: p.lifetimeUsage ? normalizeUsage(p.lifetimeUsage) : null,
      scheduleMinutes: p.scheduleMinutes ?? null,
      schedulePrompt: p.schedulePrompt ?? null,
    }));
  }

  worktreePath(id, baseCwd) {
    return path.join(baseCwd || this.getCwd(), ".pd-worktrees", id);
  }

  isGitRepo() {
    try { git(["rev-parse", "--is-inside-work-tree"], this.getCwd()); return true; }
    catch { return false; }
  }

  // Create or reuse the bot's worktree; returns the worktree path.
  ensureWorktree(id, baseCwd) {
    const main = baseCwd || this.getCwd();
    const wt = this.worktreePath(id, main);
    const branch = `pd/${id}`;
    if (!existsSync(path.join(wt, ".git"))) {
      mkdirSync(path.dirname(wt), { recursive: true });
      let branchExists = true;
      try { git(["rev-parse", "--verify", branch], main); } catch { branchExists = false; }
      try {
        if (branchExists) git(["worktree", "add", wt, branch], main);
        else git(["worktree", "add", "-b", branch, wt], main);
      } catch (err) {
        throw new Error(`Failed to create git worktree: ${err?.message?.split("\n")?.[0] ?? err}`);
      }
    }
    // keep the worktree dir out of the main repo status
    try {
      const exclude = path.join(main, ".git", "info", "exclude");
      let content = "";
      try { content = readFileSync(exclude, "utf8"); } catch {}
      if (!content.includes(".pd-worktrees")) {
        mkdirSync(path.dirname(exclude), { recursive: true });
        writeFileSync(exclude, content.replace(/\s*$/, "\n") + "\n.pd-worktrees/\n");
      }
    } catch { /* best effort */ }
    return wt;
  }

  worktreeStatus(id) {
    const wt = this.worktreePath(id);
    if (!existsSync(path.join(wt, ".git"))) return { exists: false, changes: [] };
    const out = git(["status", "--porcelain"], wt).trim();
    const changes = out ? out.split("\n").map((l) => l.slice(3).trim()).slice(0, 100) : [];
    return { exists: true, branch: `pd/${id}`, changes };
  }

  // Merge the bot's worktree changes back into the main working tree via patch.
  mergeWorktree(id) {
    const wt = this.worktreePath(id);
    if (!existsSync(path.join(wt, ".git"))) throw new Error("No worktree for this bot");
    git(["add", "-A"], wt);
    const patch = git(["diff", "--cached", "--binary"], wt);
    if (!patch.trim()) return { merged: 0, message: "No changes in the worktree" };
    const patchFile = path.join(tmpdir(), `pd-merge-${id}-${Date.now()}.patch`);
    writeFileSync(patchFile, patch);
    const main = this.getCwd();
    git(["apply", "--check", patchFile], main); // throws if it would conflict
    git(["apply", patchFile], main);
    try { unlinkSync(patchFile); } catch {}
    return { merged: patch.split("\n").length, message: "Changes applied to the main working tree" };
  }

  worktreeDiff(id) {
    const wt = this.worktreePath(id);
    if (!existsSync(path.join(wt, ".git"))) throw new Error("No worktree for this bot");
    git(["add", "-A"], wt);
    const diff = git(["diff", "--cached"], wt);
    return diff.length > 400_000 ? diff.slice(0, 400_000) + "\n…[truncated]" : diff;
  }

  removeWorktree(id) {
    const wt = this.worktreePath(id);
    if (existsSync(path.join(wt, ".git"))) {
      try { git(["worktree", "remove", "--force", wt], this.getCwd()); }
      catch { git(["worktree", "remove", "--force", "--force", wt], this.getCwd()); }
    }
  }

  save(cfg) {
    if (!cfg?.id || !cfg?.name?.trim()) throw new Error("Profile needs an id and a name");
    const clean = {
      id: String(cfg.id), name: String(cfg.name).trim(),
      emoji: String(cfg.emoji || "🤖").slice(0, 8),
      color: /^#[0-9a-fA-F]{6}$/.test(cfg.color ?? "") ? cfg.color : "#7c6cf0",
      provider: cfg.provider || null, modelId: cfg.modelId || null,
      modelLabel: cfg.modelLabel || null,
      thinking: THINKING_LEVELS.has(cfg.thinking) ? cfg.thinking : "medium",
      persona: String(cfg.persona ?? "").slice(0, 5000),
      worktree: !!cfg.worktree,
      cwd: (typeof cfg.cwd === "string" && cfg.cwd.trim()) ? cfg.cwd.trim() : null,
      muted: !!cfg.muted,
      scheduleMinutes: Number.isFinite(cfg.scheduleMinutes) && cfg.scheduleMinutes >= 1
        ? Math.floor(cfg.scheduleMinutes) : null,
      schedulePrompt: (typeof cfg.schedulePrompt === "string" && cfg.schedulePrompt.trim())
        ? cfg.schedulePrompt.trim() : null,
      lifetimeUsage: normalizeUsage(cfg.lifetimeUsage),
    };
    this.profiles.set(clean.id, clean);
    // Config changed: drop the live session so the next prompt rebuilds it.
    this.disposeSession(clean.id);
    this.persist();
    return clean;
  }

  remove(id) {
    this.disposeSession(id);
    this.profiles.delete(id);
    this.persist();
  }

  getCwd() {
    return this.host.runtime?.cwd ?? process.cwd();
  }

  botCwd(cfg) {
    if (cfg.cwd) {
      if (!existsSync(cfg.cwd)) throw new Error(`Bot working directory does not exist: ${cfg.cwd}`);
      return cfg.cwd;
    }
    return this.getCwd();
  }

  async ensureSession(id) {
    const existing = this.sessions.get(id);
    if (existing) return existing.session;
    const cfg = this.profiles.get(id);
    if (!cfg) throw new Error(`Unknown profile: ${id}`);
    const { DefaultResourceLoader, createAgentSession, SessionManager, getAgentDir } = this.sdk;
    let cwd = this.botCwd(cfg);
    if (cfg.worktree) cwd = this.ensureWorktree(id, cwd);
    const agentDir = getAgentDir();
    const hasPersona = cfg.persona && cfg.persona.trim().length > 0;
    const loader = new DefaultResourceLoader({
      cwd,
      agentDir,
      systemPromptOverride: hasPersona ? () => cfg.persona.trim() : undefined,
      appendSystemPromptOverride: hasPersona ? () => [] : undefined,
    });
    await loader.reload();
    const model = cfg.provider && cfg.modelId
      ? this.host.modelRegistry.find(cfg.provider, cfg.modelId)
      : undefined;
    const { session } = await createAgentSession({
      cwd,
      agentDir,
      authStorage: this.host.authStorage,
      modelRegistry: this.host.modelRegistry,
      resourceLoader: loader,
      model,
      thinkingLevel: cfg.thinking || "medium",
      sessionManager: SessionManager.inMemory(cwd),
    });
    const unsubscribe = session.subscribe((event) => {
      try {
        this.send("agent:event", { profileId: id, event: safe(event) });
      } catch { /* window closed */ }
    });
    this.sessions.set(id, { session, unsubscribe });
    return session;
  }

  disposeSession(id) {
    const entry = this.sessions.get(id);
    if (!entry) return;
    this.sessions.delete(id);
    try { entry.unsubscribe?.(); } catch {}
    try { entry.session.dispose?.(); } catch {}
  }

  resetLifetimeUsage(id) {
    const cfg = this.profiles.get(id);
    if (!cfg) throw new Error(`Unknown profile: ${id}`);
    cfg.lifetimeUsage = normalizeUsage(null);
    try { this.persist(); } catch {}
  }

  recordUsage(id, usage) {
    const cfg = this.profiles.get(id);
    if (!cfg || !usage) return;
    if (!cfg.lifetimeUsage) cfg.lifetimeUsage = normalizeUsage(null);
    addUsage(cfg.lifetimeUsage, {
      input: usage.input ?? 0,
      output: usage.output ?? 0,
      cost: { total: usage.cost?.total ?? 0 },
    });
    // persist lazily but immediately enough for crash safety
    try { this.persist(); } catch {}
  }

  async compact(id) {
    const session = await this.ensureSession(id);
    return safe(await session.compact());
  }

  async prompt(id, text, images) {
    const session = await this.ensureSession(id);
    const options = {};
    if (Array.isArray(images) && images.length) {
      options.images = images
        .filter((i) => i && typeof i.data === "string" && typeof i.mimeType === "string")
        .map((i) => ({ type: "image", data: i.data, mimeType: i.mimeType }));
    }
    session.prompt(text, options).catch((err) => {
      this.send("agent:event", {
        profileId: id,
        event: { type: "host_error", message: String(err?.message ?? err) },
      });
    });
    return { queued: true };
  }

  async abort(id) {
    const entry = this.sessions.get(id);
    if (entry) await entry.session.abort();
    return { ok: true };
  }

  disposeAll() {
    for (const id of [...this.sessions.keys()]) this.disposeSession(id);
  }
}
