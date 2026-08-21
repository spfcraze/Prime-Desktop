# prime-desktop

<img src="docs-screenshot.png" alt="prime-desktop screenshot" width="820" />

A cross-platform (Windows / Linux) desktop GUI for [prime-agent](https://github.com/PrimeIntellect-ai/prime-agent),
in the spirit of hermes-agent's desktop app.

The prime-agent SDK runs **inside the Electron main process** — no daemon socket
handling, identical behavior on Windows and Linux. Your existing `~/.prime/agent`
config, auth, models, and session history are used as-is.

![stack](https://img.shields.io/badge/electron-%2B%20prime--agent%20SDK-blue)

## Features

- Chat with streaming responses (markdown, code blocks)
- Live thinking stream (collapsible) and tool-call cards with output
- **Bots (profiles)** — named bots with their own model, thinking level, persona,
  color, and emoji. Mention them with `@Name` (autocomplete shows each bot's
  persona). Bots have full tools and share the working directory.
  Bots are stored in `userData/profiles.json`.
- **Private DMs** — the 💬 button on any bot opens a persistent 1:1 chat with
  it (own history, context replay across restarts, unread badge when a reply
  lands while you're elsewhere, 🧠 reset-memory and ↻ continue actions).
- **Group chat** (💬 in the top bar) — several bots discuss and work on the same
  project: `↻ Round` takes turns, `⇉ Parallel` runs all mentioned bots at once,
  and `✦ Synthesis` merges parallel results afterwards.
- **Bot templates** — 7 preset personas (Reviewer, Tester, Docs, Security, PM,
  Architect, Coder) one click away in the editor; clone bots with ⧉.
- **Bot import/export** — share bot configs as JSON via Ctrl+K.
- **Parallel fan-out** (Orca-style) — in group chat, switch to `⇉ Parallel` and
  every mentioned bot works on the request **simultaneously** in its own session;
  `↻ Round` takes turns instead.
- **Workspace dock** (🗂 / Ctrl+B) — live file tree of the working directory with
  a preview pane: rendered markdown, syntax-styled code with copy buttons, and
  images. Click any file in the tree to preview it. A **Shell** tab runs commands
  in the working directory with live output, and bots with 🌿 worktrees expose
  their status and full diff right in the panel.
- **Git worktree isolation (Orca-style)** — enable "Own git worktree" on a bot
  and it works on its own branch (`.pd-worktrees/<bot>`, branch `pd/<bot>`),
  leaving the main tree untouched. Merge changes back with one click (⇩ on the
  bot, or via Ctrl+K), inspect the diff first, or remove the worktree.
- **Command palette** (Ctrl+K) — fuzzy search across commands, bot mentions,
  recent sessions, and full-text transcript search: type `find: <term>` to scan
  saved sessions, group history, and DMs (results open at the match).
- **Worktree action menu** — ⇩ on a worktree bot opens Review diff / Merge /
  Changed files / Remove worktree.
- **Conversation search** (Ctrl+F) — highlight all matches with next/previous.
- **Usage meter** — live input/output token and cost totals per session.
- **Voice readout** — optional TTS of assistant and bot replies.
- **Image attachments** — 📎 button or paste images into the composer; they are
  sent to the agent (and to bots) as image content. Vision-capable models can
  see them.
- **Chat export** — export the current session or group chat as markdown
  (Ctrl+K → "Export chat as markdown").
- **Group extras** — bot handoff (➦ on any bot reply), per-bot mute (🔇),
  `@all` alias, fan-out synthesis pass, closing-summary and after-action-review
  actions
- **Welcome tour** on first run; pinned sessions; light/dark theme; zoom
  (Ctrl+=/-/0); copy buttons on messages and code blocks
- **Keyboard shortcuts** — Ctrl+K palette, Ctrl+F search, Ctrl+N new chat,
  Ctrl+G group chat, Ctrl+B dock, Ctrl+S export, ? cheat-sheet,
  Esc stop/close
- Session sidebar — resume any past session, start new chats
- Model picker (all configured providers) and thinking-level selector
- Working-directory picker (per-window agent cwd; bots rebuild against it)
- Stop / abort, manual context compaction
- Uses your existing prime-agent auth and `~/.prime/agent` config

## Requirements

- Node.js 20+ and npm
- A configured prime-agent installation (auth via `prime-agent` CLI or `~/.prime/agent/auth.json`)
- **Windows only:** `bash.exe` on PATH (Cygwin/MSYS2/WSL) — required by prime-agent's shell tools,
  see prime-agent's `docs/windows.md`

## Headless live view

On machines without a working display (VMs, containers, broken compositors),
watch the app live in your browser:

```bash
scripts/live-view.sh [port]   # default 8090
```

Then open the printed URL (e.g. `http://<host-ip>:8090`) from any device.
The app self-captures its framebuffer ~1x/sec and streams it as MJPEG —
no GPU, VNC, or compositor required. The page is also **interactive**:
click, scroll, and type to control the app remotely.

Security: the input bridge is token-gated (a fresh secret per session,
embedded only in the served control page) and bound to all interfaces so
anyone on the network can reach the *viewer* — only token holders can
*control* the app. A remote eval probe exists for debugging but is disabled
unless `LIVE_VIEW_EVAL=1` is set. Don't run the viewer on untrusted networks.

## Packaging

```bash
npm run dist:linux   # AppImage + deb  (output in release/)
npm run dist:win     # NSIS installer  (build on Windows)
```

The packaged app still resolves the prime-agent SDK from the machine
(global `prime-agent` install, local `@earendil-works/pi-coding-agent`,
or `PRIME_DESKTOP_SDK`) — install prime-agent alongside it.

## Install

```bash
npm install
```

If your npm blocks install scripts, approve electron once:

```bash
npm install-scripts approve electron
node node_modules/electron/install.js
```

## Run

```bash
npm start
```

The SDK is resolved from, in order:

1. `PRIME_DESKTOP_SDK` env var (path or package name)
2. a global `prime-agent` install (`npm root -g`)
3. a local `@earendil-works/pi-coding-agent` install

Optional env vars:

- `PRIME_DESKTOP_CWD` — initial working directory (default: home)
- `PRIME_DESKTOP_SHOT=<path>` — debug: capture a window screenshot after startup and exit

## Layout

```
src/
  main.js            Electron main process: window, IPC wiring
  agent-host.js      prime-agent SDK wrapper (runtime, sessions, events)
  profile-manager.js named bot profiles (per-bot model/persona, group chat)
  preload.cjs        contextBridge API for the renderer
  renderer/          chat UI (vanilla HTML/CSS/JS, no framework)
```

## Feature research notes

Feature direction draws on the leading desktop agent apps:

- **Hermes Desktop** (NousResearch) — streaming tool activity, side-by-side
  previews, file browser, voice, settings/onboarding → our dock, preview pane,
  TTS readout, and model/settings pickers.
- **Orca** (stablyai) — a desktop "ADE" for fleets of parallel coding agents,
  parallel git-worktree fan-out, terminal splits, design mode → our per-bot
  sessions and parallel fan-out mode bring the same one-prompt-many-agents
  pattern to prime-agent bots.
- **GrokBot** (pftq) — desktop-resident agent with persistent memory → our
  bots persist their config and group history across restarts.

## How it talks to the agent

`agent-host.js` calls `createAgentSessionRuntime()` from the prime-agent SDK and
subscribes to the session event stream (`message_update`, `tool_execution_*`,
`agent_start/end`, …). Events are sanitized (depth/size-limited) and forwarded
to the renderer over IPC. Prompts, aborts, model switches, session switches,
and compaction are IPC round-trips to the same host.
