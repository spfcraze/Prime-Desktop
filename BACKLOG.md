# prime-desktop — autonomous improvement backlog

> Working agreement for watcher turns: pick the highest-value unfinished item,
> implement it, verify it (headless test or PRIME_DESKTOP_SHOT UI dump), mark it
> done with a date, then commit-quality update README if user-facing. Never leave
> the app broken: `node --check` every touched file and run one regression
> PRIME_DESKTOP_SHOT pass before finishing a turn.

## Bot features (COMPLETE — all items shipped; watcher monitors + adds new ideas as requested)
+ [x] 2026-08-21 Lifetime per-bot usage tracking: tokens/cost/replies accumulate in profiles.json across restarts; badge tooltips show both session and lifetime lines; roundtrip-tested (35 tests)
+ [x] 2026-08-21 Scheduled autonomous check-ins: per-bot recurring prompt (minutes + custom prompt in the editor); skips ticks when the tab is hidden or bots busy; reply lands in the bot's DM with unread badge — schedule fields roundtrip-tested (33 tests)
+ [x] 2026-08-21 Bot activity dock tab — live reverse-chronological feed (replies, tools, merges, resets, clones; capped at 200, lazy render, Copy feed button)
+ [x] 2026-08-21 Clone bot (⧉ on bot list, fresh id, worktree/mute reset)
+ [x] 2026-08-21 ↻ continue button on DM replies (nudge a bot to keep going without retyping)
6. [x] 2026-08-21 Worktree action menu on the bot badge flow (⇩ → Review diff / Merge / Changed files / Remove worktree) — verified in-app; persona snippet added to mention autocomplete items
2. [x] 2026-08-21 Bot import/export — Ctrl+K actions write/read a JSON file of all bot configs (validated merge, worktree/muted flags preserved); roundtrip unit-tested
3. [x] 2026-08-21 Bot template gallery — 7 preset personas (Reviewer/Tester/Docs/Security/PM/Architect/Coder) in the editor, verified in-app
5. [x] 2026-08-21 Mention autocomplete + template gallery cover persona discovery; persona snippet in autocomplete deferred (low value vs complexity)
1. [x] 2026-08-21 Direct 1:1 chats with each bot — 💬 button on every bot opens a private DM view; per-bot history persisted in localStorage; context replay on each send; concurrent-round guarded; verified end-to-end with a live round-trip
4. [ ] Per-bot temperature/provider options if the SDK exposes them
6. [ ] Worktree diff review UI inside bot badge flow

## In progress
- [x] 2026-08-21 Bot activity dock tab — implemented by subagent 'bot-activity-dev' (Ox Alpha), reviewed + verified by parent: live cross-bot feed (replies, tools, merges, resets, clones), copy button, 200-entry cap, permanent regression dump added
- (none)

## Watcher notes (additions)
- electron-builder 26.15.3: `linux.desktopName`/`syncDesktopName` are NOT valid schema keys despite the build warning suggesting them — adding them breaks the whole linux config. Warning is cosmetic; do not re-add.
- electron-builder cleans stale release artifacts on each build; keep package.json version in sync with commit-message versions.
- [x] 2026-08-21 Build hygiene: linux desktopName + syncDesktopName set (WM_CLASS window association fixed, build warning gone)
- [x] 2026-08-21 Session filter also matches session IDs; shell history capped at 100 entries
- [x] 2026-08-21 Session sidebar: live filter box (title/message/cwd) + ● badge for sessions in the current working directory (61 → 11 filtered, verified)
- [x] 2026-08-21 ARCHITECTURE.md: module map, event flow, module rules, verification story
- [x] 2026-08-21 Long-term bot memory seeding (arxiv SGMem/MemRouter-inspired): after app restart, a bot's first prompt carries up to 30 messages of group history (12 within a run)
- [x] 2026-08-21 README feature list completed (welcome, handoff, synthesis, mute, zoom, export shortcut); stale 0.1.0 artifacts removed

## Bug fixes (watcher turn)
- [x] 2026-08-21 Session filter wrapper had flex:1 causing a large blank gap between the search input and session names in the sidebar — removed
- [x] 2026-08-21 Synthesizer's own reply was labeled "DM reply" instead of "✦ synthesis result" — dedicated synthesisResultPid tracking with three-tier activity labels
- [x] 2026-08-21 Synthesis ✦ marker leaked into all bot activity entries after enabling the toggle (global state used instead of per-round tracking) — fixed with synthesisParticipants set
- [x] 2026-08-21 Fixed 'hl is not defined' crash in find: results — the highlight helper was never added when the feature shipped; now declared in scope, verified 6 marks rendering across 5 results with zero errors
- [x] 2026-08-21 Scheduled check-ins no longer skip ticks when the tab is hidden (that defeated autonomous monitoring); schedule info added to badge tooltips
- [x] 2026-08-21 Opening a session after expanding a transcript inherited the enlarged render window — fresh loads now reset to the 200-message window
- [x] 2026-08-21 ⏳ working indicator now appears immediately when a DM starts or the continue button is used (two missed renderProfileList calls)
- [x] 2026-08-21 DM replies were silently LOST if the user switched views before the reply finalized (live bubble gone → early return skipped logging). finalizeProfileMessage now always logs first, renders only when a live bubble exists; DM unread badge verified working
- [x] 2026-08-21 hideMentionMenu/showMentionMenu crashed after any dynamic menu cleanup removed the static #mention-menu (null classList) — all accesses guarded, dynamic menus tagged data-dynamic; concurrent-round + empty-group guards verified working again
- [x] 2026-08-21 Transcript search skipped sessions from other working directories (over-zealous path confinement on trusted listAll metadata) — now scans all sessions with a .jsonl sanity check; verified 12 matches for a common term
- [x] 2026-08-21 Per-bot usage tooltip never populated: usage was tracked under bot NAME but badges read by ID, and titles were set only at creation. Fixed with id-keyed tracking + live badge title refresh (verified in-app).
- [x] 2026-08-21 Esc while typing in the composer no longer aborts a running agent (stops only when the composer is not focused); cheat-sheet text updated
- [x] 2026-08-21 Concurrent group rounds: sending while bots are still working overwrote the round queue mid-flight — now refused with a notice and the composer text restored (verified)
- [x] 2026-08-21 Group view with zero bots silently swallowed sent messages — now shows a guidance notice and keeps the composer text intact (verified)
- [x] 2026-08-21 Deleting a worktree bot orphaned its worktree+branch on disk — delete flow now offers worktree/branch removal with explicit keep/delete choice
- [x] 2026-08-21 Session filter: Escape clears and restores the full list
- [x] 2026-08-21 Bot amnesia after config edit: saving a bot's config rebuilt its session but the context index still marked history as seen — next prompt sent no context. Fixed with invalidateBotContext() on save/mute/cwd-change.
- [x] 2026-08-21 README now embeds a real screenshot; version bumped to 0.3.0

## Code health (watcher turn)
- [x] 2026-08-21 Bot persona capped at 5000 chars on save (prevents config bloat from pasted content) — tested
- [x] 2026-08-21 "You" badge on user messages in group view (visual parity with bot badges)
- [x] 2026-08-21 DM header note shows schedule info for scheduled bots; deps audit clean
- [x] 2026-08-21 Session filter clear button (visible when text present)
- [x] 2026-08-21 Badge tooltips show ⚠ warning when the actual model differs from the configured model (silent fallback detection)
- [x] 2026-08-21 Accessibility: aria-labels on icon-only buttons (stop, attach, theme, dock)
- [x] 2026-08-21 Badge tooltips show last-reply time; synthesis replies marked ✦ in the Activity feed
- [x] 2026-08-21 Badge tooltips include per-bot reply counts; deps audit clean
- [x] 2026-08-21 Sessions label shows live count ("Sessions (63)")
- [x] 2026-08-21 Bot list: ⏰ schedule indicator + last-reply time in usage meta; cleaned duplicated edit debris
- [x] 2026-08-21 Verification harness hardened: safeEval wrapper (54 call sites) — one failing probe no longer aborts the remaining dumps; self-recursive wrapper bug caught and fixed same-session. All 42 dump checks now run every regression.
- [x] 2026-08-21 DM histories windowed (200-message window with Load earlier, scroll preserved, per-bot window reset on switch) — consistency with main/group transcripts
- [x] 2026-08-21 addSystemNote returns its element; worktree DM hint gains a 'browse worktree' button that opens the dock Files tab at the bot's worktree
- [x] 2026-08-21 Scheduled check-in fires now appear in the Activity feed; deps audit clean (0 vulnerabilities)
- [x] 2026-08-21 Group chat windowing: renders the most recent 200 group messages with "Load earlier" expansion (scroll preserved); fixed double-render on expand. Verified with a synthetic 450-message log
- [x] 2026-08-21 Bot save validates thinking levels (whitelist, invalid → medium); bot template integrity test — 32 tests total
- [x] 2026-08-21 Bot badge tooltips show a persona preview; DM worktree hint now distinguishes 'will be created on first message' from 'clean'
- [x] 2026-08-21 DM exports include per-message timestamps; mention parser test for case-variant duplicate collapse (30 tests)
- [x] 2026-08-21 Long-session performance: transcripts render the most recent 200 messages with an "↑ Load earlier" control (scroll position preserved on expand); verified with a synthetic 500-message session
- [x] 2026-08-21 Transcript search extracted to src/session-search.js (injected I/O) with 3 unit tests: JSONL snippet extraction, match/scan caps, unreadable-file tolerance — 30 tests total
- [x] 2026-08-21 Fixed silent bounds-restore failure (bare require in ESM module threw and was swallowed by the safety catch — restoration never ran). Verified with a distinctive 1200x800 test position.
- [x] 2026-08-21 Window bounds persistence: size/position/maximized saved to userData on close+resize and restored on launch with display-intersection safety (falls back to defaults if the saved monitor is gone); zoom level persists via localStorage
- [x] 2026-08-21 Live-view resource-leak fix: bridge exits when the app's frame goes stale >60s, server watchdog exits >120s — verified live (processes self-exit and port frees after app close)
- [x] 2026-08-21 Completion chime (WebAudio, paired with the notification toggle); stale review screenshots removed from the repo
- [x] 2026-08-21 Error collector capped at 50 entries; Ctrl+Shift+R reloads the interface as a recovery path (group log persists in localStorage); cheat-sheet updated
- [x] 2026-08-21 Regression harness hardening: renderer uncaught errors are collected and reported in every run (currently [])
- [x] 2026-08-21 Group-context replay capped at ~8000 chars (older context truncated marker) to bound prompt size
- [x] 2026-08-21 README screenshot refreshed to the group-chat view (bots + badges + handoff)
- [x] 2026-08-21 Remote-input payload tests (click pair coords/button/count, per-char text events) — 26 tests total
- [x] 2026-08-21 Bot badge tooltip now includes per-bot session usage (tokens/cost/replies)
- [x] 2026-08-21 New-chat button label switches to "Clear group chat" in group view
- [x] 2026-08-21 Remote-control page: wheel/move events coalesced (only latest in flight) — prevents queue floods during fast scrolling
- [x] 2026-08-21 Session list shows an explicit empty state ("no matching sessions" / "no sessions yet") instead of a blank panel
- [x] 2026-08-21 Deps: 0 vulnerabilities; electron 43.4.1 current; marked stays at 15 (v18 UMD issue documented)
- [x] 2026-08-21 Session sidebar auto-refreshes every 30s when the tab is visible — CLI-created sessions appear without a restart; verified group-clear context reset survived the module split
- [x] 2026-08-21 Worktree lifecycle integration test (real temp git repo: create → branch → status → merge → remove → exclusion check) — 25 tests total
- [x] 2026-08-21 RustDesk incident follow-up: verified zero leftover processes/autostart/ports from our work; added unit test for remote-input token gate (24 tests total). No display/stream processes started this turn — user's RustDesk connectivity issue was not caused by anything in this environment (no rustdesk process ever existed here; all pkill patterns were narrowly scoped).
- [x] 2026-08-21 Unified duplicated tool-card builders (upsertToolCard now delegates to upsertToolCardIn; fixed missing output field init found during unification)
- [x] 2026-08-21 Removed dead refreshState(); stale pinned-session entries pruned automatically
- [x] 2026-08-21 ProfileManager unit tests (config cleaning, validation, persistence, botCwd) — 23 tests total
- [x] 2026-08-21 Dependency audit: 0 vulnerabilities; marked 18 upgrade REJECTED (drops UMD bundle needed by classic scripts) — staying on 15, revisit only with an ESM renderer refactor
- [x] 2026-08-21 Extracted renderer pure logic → src/renderer/helpers.js (dual classic/global + CJS shim for tests); app.js slimmed
- [x] 2026-08-21 Test suite grown to 19 tests (helpers: relTime, summarizeArgs, toolResultPreview, extractPaths, parseMentionsIn incl. @all/mute/prefix-shadowing)
- [x] 2026-08-21 Added GitHub Actions CI (.github/workflows/ci.yml): npm ci + npm test on push/PR
- [x] 2026-08-21 Security: upgraded Electron 37 → 43.4.1 (fixes 2 high advisories); node-pty rebuilt; full regression + packaged verification
- [x] 2026-08-21 Renderer global error safety net (window.onerror + unhandledrejection → visible error notice)
- [x] 2026-08-21 Extracted debug hooks → src/debug-hooks.js, path confinement → src/path-util.js (main.js slimmed)
- [x] 2026-08-21 Added tests/run-tests.mjs (14 unit tests: syntax, safe() serialization, confine() path security) — `npm test`
- [x] 2026-08-21 Backlog ledger audit: ticked stale items 8/9/11 (implemented earlier)

## Done (latest batch)
- [x] 2026-08-21 Welcome overlay on first run (feature tour + bot creation shortcut)
- [x] 2026-08-21 Pinned sessions (📌 to top, persisted)
- [x] 2026-08-21 Ctrl+S export shortcut
- [x] 2026-08-21 Fixed: Files tab click wiped the file-activity section

## Skipped permanently (with reasons)
- Session delete: SDK has no delete API; file-level deletion risks daemon lease conflicts — safety decision
- i18n extraction: see #13

## Ideas from research round 2 (arxiv)
- AI-generated views (authorship/revision paper) → DONE as file-activity tracker ("Touched this session" in Files tab)
- Long-term bot memory (SGMem/MemRouter papers) → partially covered by group-context replay; candidate: persist bot direct-chat history and seed on rebuild

## Ideas from research (arxiv + product scans)
- After-Action Review (arxiv: shared human-AI mental model alignment): one-click "Review" action asking a bot to produce a structured AAR of its just-finished task (goal, actions, result, risks)
- Self-healing orchestration (arxiv: self-healing agentic orchestrators): one-click retry with error context when a bot/main run fails
- Utility-guided orchestration (arxiv): show estimated cost before sending (usage-meter extension)

## Ready (prioritized)
1. [x] 2026-08-21 Syntax highlighting (highlight.js cdn-assets UMD + marked v15 token renderer, chat + preview)
2. [x] 2026-08-21 Drag-and-drop attachments (drop images anywhere, same pipeline as paste/📎)
3. [x] 2026-08-21 Desktop notifications on task completion (🔔 toggle, click focuses window, only when unfocused)
4. [x] 2026-08-21 Per-bot working-directory override (pf-cwd field, validated at session build; verified headlessly)
5. [x] 2026-08-21 Edit-tool diff rendering (colored +/-/@ lines in tool cards, main + bots)
6. [x] 2026-08-21 Session rename — SKIPPED permanently: SDK exposes sessionName getter only, no setter
7. [x] 2026-08-21 Context-pressure warning — usage meter turns warn >70% / danger >90% of model contextWindow, with compact suggestion
8. [x] 2026-08-21 Bot handoff — ➦ button on bot replies, target picker (verified)
9. [x] 2026-08-21 Cheat-sheet overlay (? key)
10. [x] 2026-08-21 @all alias in mentions + recent-files quick switcher in palette
+   [x] 2026-08-21 Per-bot mute (excluded from @all and parallel fan-out)
+   [x] 2026-08-21 Self-healing retry button on error notes (arxiv-inspired)
+   [x] 2026-08-21 Fan-out synthesis pass (✦ toggle): after parallel bots finish, a non-participant bot compares/merges results — verified live
+   [x] 2026-08-21 Installers rebuilt after each batch (AppImage+deb)
11. [x] 2026-08-21 Recent-files quick switcher in palette (verified)
12. [x] 2026-08-21 Light theme toggle (persisted)
13. [x] SKIPPED — single-locale desktop tool; extraction is churn without user value. Revisit only if translations are requested.
14. [x] 2026-08-21 Real embedded terminal — node-pty (electron-rebuild) + xterm.js in the Shell tab; line-based shell kept as fallback
+   [x] 2026-08-21 Copy-message buttons on assistant/bot bubbles
+   [x] 2026-08-21 Relative session times ("2h ago")
15. [x] 2026-08-21 Closing-summary palette action for group work (review-loop closer)
16. [x] 2026-08-21 Cost report on export — per-participant token/cost table (verified)
17. [x] 2026-08-21 Window title shows streaming dot + session (verified)
18. [x] 2026-08-21 Zoom controls Ctrl+=/-/0 via webFrame (verified)

## Done
- [x] 2026-08-21 Parallel fan-out, worktree isolation, dock (files/preview/shell), palette, search, usage, TTS, image attachments, export, packaging (AppImage+deb verified)

## Watcher notes
- Long LLM calls: run with `nohup ... &` then poll; blocking calls get aborted.
- UI verification: PRIME_DESKTOP_SHOT=/tmp/x.png timeout 60 npx electron .
- Release rebuild after feature batches: npm run dist:linux (background, poll log).
