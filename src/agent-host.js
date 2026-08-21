// AgentHost — embeds the prime-agent SDK in the Electron main process.
// Resolves the SDK from (in order): PRIME_DESKTOP_SDK env var, the local
// node_modules copy of @earendil-works/pi-coding-agent, or a global
// prime-agent install. This keeps Windows and Linux identical: no daemon
// socket handling, the agent runs in-process.
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { safe } from "./safe.js";

const require = createRequire(import.meta.url);

const REQUIRED_SDK_EXPORTS = [
  "AuthStorage", "ModelRegistry", "SessionManager", "getAgentDir",
  "createAgentSessionRuntime", "createAgentSessionServices", "createAgentSessionFromServices",
];

async function loadSdk() {
  const candidates = [];
  if (process.env.PRIME_DESKTOP_SDK) candidates.push(process.env.PRIME_DESKTOP_SDK);
  try {
    const globalRoot = execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim();
    for (const name of ["prime-agent", "@earendil-works/pi-coding-agent"]) {
      const p = path.join(globalRoot, name);
      if (existsSync(p)) candidates.push(p);
    }
  } catch {
    // npm not resolvable; skip global candidates
  }
  candidates.push("@earendil-works/pi-coding-agent");
  const errors = [];
  const toEntry = (spec) => {
    try {
      if (!existsSync(path.join(spec, "package.json"))) return spec;
      const pkg = JSON.parse(readFileSync(path.join(spec, "package.json"), "utf8"));
      const exp = pkg.exports?.["."];
      const sub = typeof exp === "string" ? exp : exp?.import ?? exp?.default;
      if (sub) return path.join(spec, sub);
      if (pkg.main) return path.join(spec, pkg.main);
      return path.join(spec, "dist/index.js");
    } catch {
      return spec;
    }
  };
  for (const spec of candidates) {
    try {
      const mod = await import(toEntry(spec));
      const missing = REQUIRED_SDK_EXPORTS.filter((k) => mod[k] === undefined);
      if (missing.length) {
        errors.push(`${spec}: missing exports (${missing.join(", ")})`);
        continue;
      }
      return mod;
    } catch (err) {
      errors.push(`${spec}: ${err?.message ?? err}`);
    }
  }
  throw new Error(
    `Could not load a compatible prime-agent SDK. Tried:\n  ${errors.join("\n  ")}\n` +
    `Install prime-agent globally, install @earendil-works/pi-coding-agent locally, or set PRIME_DESKTOP_SDK.`
  );
}

const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

export class AgentHost {
  /** @param {(channel: string, payload: any) => void} send */
  constructor(send) {
    this.send = send;
    this.sdk = null;
    this.authStorage = null;
    this.modelRegistry = null;
    this.runtime = null;
    this.unsubscribe = null;
    this.initialized = false;
  }

  async initialize() {
    if (this.initialized) return;
    this.sdk = await loadSdk();
    const { AuthStorage, ModelRegistry } = this.sdk;
    this.authStorage = AuthStorage.create();
    this.modelRegistry = ModelRegistry.create(this.authStorage);
    this.initialized = true;
  }

  async createRuntime(cwd, sessionManager) {
    const {
      createAgentSessionFromServices, createAgentSessionRuntime, createAgentSessionServices,
    } = this.sdk;
    const createRuntimeFactory = async ({ cwd: dir, sessionManager: sm, sessionStartEvent }) => {
      const services = await createAgentSessionServices({ cwd: dir });
      return {
        ...(await createAgentSessionFromServices({ services, sessionManager: sm, sessionStartEvent })),
        services,
        diagnostics: services.diagnostics,
      };
    };
    const runtime = await createAgentSessionRuntime(createRuntimeFactory, {
      cwd,
      agentDir: this.sdk.getAgentDir(),
      sessionManager: sessionManager ?? this.sdk.SessionManager.create(cwd),
    });
    return runtime;
  }

  attachSession() {
    if (this.unsubscribe) this.unsubscribe();
    const session = this.runtime.session;
    this.unsubscribe = session.subscribe((event) => {
      try {
        this.send("agent:event", { event: safe(event) });
      } catch { /* window closed */ }
    });
  }

  async start(cwd) {
    await this.initialize();
    this.runtime = await this.createRuntime(cwd);
    this.attachSession();
    return this.getState();
  }

  getState() {
    const s = this.runtime?.session;
    const model = s?.model;
    return safe({
      ok: true,
      cwd: this.runtime?.cwd,
      sessionId: s?.sessionId,
      sessionFile: s?.sessionFile,
      sessionName: s?.sessionName ?? null,
      isStreaming: s?.isStreaming ?? false,
      model: model ? {
        provider: model.provider, id: model.id, name: model.name ?? model.id,
        contextWindow: model.contextWindow ?? null, maxTokens: model.maxTokens ?? null,
      } : null,
      thinkingLevel: s?.thinkingLevel ?? "medium",
    });
  }

  async listSessions() {
    const infos = await this.sdk.SessionManager.listAll();
    return infos.slice(0, 200).map((i) => ({
      id: i.id, path: i.path, firstMessage: i.firstMessage ?? "",
      name: i.name ?? null, modified: i.modified ?? i.mtime ?? null,
      cwd: i.cwd ?? null,
    }));
  }

  async listModels() {
    const models = this.modelRegistry.getAvailable();
    return models.slice(0, 500).map((m) => ({
      provider: m.provider, id: m.id, name: m.name ?? m.id,
    }));
  }

  async newSession() {
    await this.runtime.newSession();
    this.attachSession();
    return this.getState();
  }

  async openSession(sessionPath) {
    await this.runtime.switchSession(sessionPath);
    this.attachSession();
    return this.getState();
  }

  async continueRecent(cwd) {
    const sm = this.sdk.SessionManager.continueRecent(cwd);
    this.runtime = await this.createRuntime(cwd, sm);
    this.attachSession();
    return this.getState();
  }

  async setCwd(cwd) {
    await this.runtime?.dispose?.();
    this.runtime = await this.createRuntime(cwd);
    this.attachSession();
    return this.getState();
  }

  async getMessages() {
    return safe(this.runtime?.session?.messages ?? []);
  }

  async prompt(text, images) {
    // Not awaited: completion is observed through events; keeps IPC snappy.
    const options = {};
    if (Array.isArray(images) && images.length) {
      options.images = images
        .filter((i) => i && typeof i.data === "string" && typeof i.mimeType === "string")
        .map((i) => ({ type: "image", data: i.data, mimeType: i.mimeType }));
    }
    this.runtime.session.prompt(text, options).catch((err) => {
      this.send("agent:event", { event: { type: "host_error", message: String(err?.message ?? err) } });
    });
    return { queued: true, isStreaming: this.runtime.session.isStreaming };
  }

  async abort() {
    await this.runtime.session.abort();
    return this.getState();
  }

  async setThinkingLevel(level) {
    if (!THINKING_LEVELS.includes(level)) throw new Error(`Invalid thinking level: ${level}`);
    this.runtime.session.setThinkingLevel(level);
    return this.getState();
  }

  async setModel(provider, id) {
    const model = this.modelRegistry.find(provider, id);
    if (!model) throw new Error(`Model not found: ${provider}/${id}`);
    await this.runtime.session.setModel(model);
    return this.getState();
  }

  async compact(customInstructions) {
    return safe(await this.runtime.session.compact(customInstructions));
  }

  async dispose() {
    try { this.unsubscribe?.(); } catch {}
    try { await this.runtime?.dispose?.(); } catch {}
  }
}
