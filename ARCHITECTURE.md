# Architecture

prime-desktop embeds the prime-agent SDK inside the Electron main process —
no daemon sockets, identical behavior on Windows and Linux.

```
Electron main process                     Renderer (sandboxed)
├─ src/main.js           window, IPC routes, fs/shell/pty/export
├─ src/agent-host.js     SDK: AgentSessionRuntime, event stream → IPC
├─ src/profile-manager.js bots: configs, per-bot sessions, git worktrees
├─ src/path-util.js      path confinement for file IPC
├─ src/safe.js           IPC serialization limits
├─ src/debug-hooks.js    PRIME_DESKTOP_SHOT verification harness
└─ src/preload.cjs       contextBridge: invoke + event channels
                          └─ src/renderer/
                             ├─ helpers.js   pure functions (unit-tested)
                             ├─ app.js       core: state, transcript, events
                             ├─ bots.js      bots, mentions, group orchestration
                             ├─ dock.js      file tree, preview, terminal, export
                             ├─ activity.js  bot activity feed (dock tab)
                             └─ ui-extras.js search, palette, toggles, shortcuts
```

## Event flow

1. The SDK session emits `AgentSessionEvent`s (streaming deltas, tool
   executions, lifecycle).
2. `agent-host.js` / `profile-manager.js` sanitize them (`safe()`, depth- and
   size-limited) and forward over the `agent:event` IPC channel, tagged with
   `profileId` for bot sessions.
3. The renderer routes events to the transcript: main-agent events render in
   the main view, bot events in the group chat with speaker badges.

## Module rules

- Renderer modules are classic scripts sharing global scope, loaded in order:
  `helpers.js → app.js → bots.js → dock.js → activity.js → ui-extras.js`. Core (`app.js`)
  evaluates first; later modules may only reference core globals at runtime or
  inside deferred callbacks (boot runs on DOMContentLoaded).
- All file IPC is confined to the working directory (`path-util.js confine()`).
- Bot sessions are in-memory; continuity comes from replayed group context
  (`contextForProfile`), invalidated whenever a session is rebuilt.

## Verification

- `npm test` — 42 unit tests (pure logic, serialization, path security,
  profile config, mention parsing, backup roundtrip, remote-input token gate).
- `PRIME_DESKTOP_SHOT=<png> npx electron .` — UI regression suite with a DOM
  dump and screenshots (see `src/debug-hooks.js`).
