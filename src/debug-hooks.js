// Debug/verification hooks, active only when PRIME_DESKTOP_SHOT is set.
// Captures a screenshot + DOM dumps + exercises the UI, then quits.
import { writeFile } from "node:fs/promises";
import { app } from "electron";

export async function runDebugHooks(win) {
  const shotPath = process.env.PRIME_DESKTOP_SHOT;
  if (!shotPath) return;

  const safeEval = async (js) => {
    try {
      return await win.webContents.executeJavaScript(js);
    } catch (err) {
      return { __evalError: String(err && err.message || err) };
    }
  };
  if (process.env.PRIME_DESKTOP_SHOT) {
    const shotPath = process.env.PRIME_DESKTOP_SHOT;
    // wait for the app to finish booting before running verification dumps
    const waitReady = async () => {
      for (let i = 0; i < 45; i++) {
        try {
          const ready = await safeEval(
            'document.getElementById("conn-status").className.includes("ready")');
          if (ready) return true;
        } catch { /* renderer not ready yet */ }
        await new Promise((r) => setTimeout(r, 1000));
      }
      return false;
    };
    const booted = await waitReady();
    console.log("[prime-desktop] boot settled:", booted);
    setTimeout(async () => {
      try {
        const image = await win.webContents.capturePage();
        const { writeFile } = await import("node:fs/promises");
        await writeFile(shotPath, image.toPNG());
        console.log("[prime-desktop] screenshot saved:", shotPath);
        const dump = await safeEval(`({
          cwd: document.getElementById("cwd-label").textContent,
          models: document.getElementById("model-select").options.length,
          sessions: document.getElementById("session-list").children.length,
          profiles: document.getElementById("profile-list").children.length,
          status: document.getElementById("conn-status").className,
          transcript: document.getElementById("transcript").innerText.slice(0, 600),
          groupLogLen: (localStorage.getItem("pd_group_log_v1") ?? "").length,
        })`);
        await safeEval(`
          document.getElementById("group-toggle").click();
          "group-shown"
        `);
        await new Promise((r) => setTimeout(r, 500));
        await writeFile(shotPath.replace(/\.png$/, ".group.png"), (await win.webContents.capturePage()).toPNG());
        console.log("[prime-desktop] group screenshot saved");
        await safeEval(`
          document.getElementById("group-toggle").click();
          "back-to-main"
        `);
        const groupDump = await safeEval(`
          document.getElementById("group-toggle").click();
          new Promise((r) => setTimeout(() => r({
            viewActive: document.getElementById("group-toggle").className,
            transcript: document.getElementById("transcript").innerText.slice(0, 700),
          }), 300));
        `);
        console.log("[prime-desktop] group view dump:", JSON.stringify(groupDump, null, 1));
        console.log("[prime-desktop] dom dump:", JSON.stringify(dump, null, 1));
        // surface any renderer-side uncaught errors captured so far
        const errDump = await safeEval(
          `window.__pdErrors ? JSON.stringify(window.__pdErrors) : "[]"`);
        console.log("[prime-desktop] renderer errors:", errDump);
        // exercise the bot editor modal and the mention menu for visual verification
        await safeEval(`
          document.getElementById("add-profile").click();
          document.getElementById("pf-name").value = "Architect";
          document.getElementById("pf-persona").value = "You plan systems.";
          "modal-opened"
        `);
        await new Promise((r) => setTimeout(r, 400));
        const shot2 = shotPath.replace(/\.png$/, ".modal.png");
        await writeFile(shot2, (await win.webContents.capturePage()).toPNG());
        console.log("[prime-desktop] modal screenshot saved:", shot2);
        await safeEval(`
          document.getElementById("pf-cancel").click();
          "done"
        `);

        if (process.env.PRIME_DESKTOP_SET_LOG !== undefined) {
          await safeEval(
            `localStorage.setItem("pd_group_log_v1", ${JSON.stringify(process.env.PRIME_DESKTOP_SET_LOG)}); "log-set"`
          );
          console.log("[prime-desktop] group log overwritten");
        }

        // Verify diff rendering in a tool card.
        const diffDump = await safeEval(`
          (async () => {
            try {
            const card = { bodyEl: document.createElement("div"), toolName: "edit" };
            renderToolResult(card, "--- a/f.js\\n+++ b/f.js\\n@@ -1,2 +1,2 @@\\n-old line\\n+new line\\n context", false);
            return {
              adds: card.bodyEl.querySelectorAll(".diff-add").length,
              dels: card.bodyEl.querySelectorAll(".diff-del").length,
              hunks: card.bodyEl.querySelectorAll(".diff-hunk").length,
            };
            } catch (e) { return { err: String(e && e.message || e) }; }
          })()
        `);
        console.log("[prime-desktop] diff dump:", JSON.stringify(diffDump));

        // Verify welcome overlay, pinning, export shortcut.
        const v6Dump = await safeEval(`
          (async () => {
            localStorage.removeItem("pd_welcomed");
            state.sessions = state.sessions.slice(0, 1); // simulate fresh install
            maybeShowWelcome();
            const welcomeShown = !!document.getElementById("welcome-bot");
            document.getElementById("welcome-ok")?.click();
            const welcomed = localStorage.getItem("pd_welcomed") === "1";
            state.sessions = state.sessions; // restore not needed (refreshSessions reloads)
            await refreshSessions();
            const sessions = state.sessions;
            if (sessions.length) togglePin(sessions[0].path);
            await new Promise((r) => setTimeout(r, 400));
            const firstIsPinned = document.querySelector("#session-list .session-item")?.classList.contains("pinned");
            if (sessions.length) togglePin(sessions[0].path); // restore
            return { welcomeShown, welcomed, firstIsPinned };
          })()
        `);
        console.log("[prime-desktop] v6 dump:", JSON.stringify(v6Dump));

        // Verify filter Enter opens first result.
        const feDump = await safeEval(`
          (async () => {
            if (state.view !== "main") setView("main");
            const before = state.sessionFile;
            const input2 = document.getElementById("session-filter");
            input2.value = "prime";
            refreshSessions();
            await new Promise((r) => setTimeout(r, 400));
            const items = [...document.querySelectorAll("#session-list .session-item")];
            const count = items.length;
            const pick = [...items].reverse().find((el) => el.dataset.path !== before) ?? items[items.length - 1];
            const target = pick?.dataset.path;
            if (pick && target !== before) pick.click();
            await new Promise((r) => setTimeout(r, 800));
            const opened = state.sessionFile;
            const notice = document.getElementById("notice").classList.contains("hidden") ? null : document.getElementById("notice").textContent;
            return { count, openedDifferent: opened !== before, openedTarget: opened === target, target: (target ?? "").slice(-20), opened: (opened ?? "").slice(-20), notice };
          })()
        `);
        console.log("[prime-desktop] fe dump:", JSON.stringify(feDump));

        // Verify usage-by-id keying feeds the badge tooltip.
        const usDump = await safeEval(`
          (async () => {
            setView("group");
            trackUsage({ input: 1234, output: 56, cost: { total: 0.0123 } }, "demo-architect", "Architect");
            const badge = document.querySelector(".msg-profile .pf-badge");
            const title = badge ? badge.title : "";
            setView("main");
            return { tooltipHasUsage: title.includes("1234") && title.includes("0.0123"), title };
          })()
        `);
        console.log("[prime-desktop] us dump:", JSON.stringify(usDump));

        // Verify new-chat label + badge tooltip.
        const lblDump = await safeEval(`
          (async () => {
            setView("group");
            const groupLabel = document.getElementById("new-chat").textContent;
            setView("main");
            const mainLabel = document.getElementById("new-chat").textContent;
            const badge = document.querySelector(".msg-profile .pf-badge");
            return { groupLabel, mainLabel, badgeTitle: badge ? badge.title : null };
          })()
        `);
        console.log("[prime-desktop] lbl dump:", JSON.stringify(lblDump));

        // Verify worktree action menu.
        const wtDump = await safeEval(`
          (async () => {
            const p = state.profiles.find((x) => x.worktree) ?? state.profiles[0];
            showWorktreeMenu(p, null);
            const labels = [...document.querySelectorAll(".mention-menu .mention-item")].map((x) => x.textContent);
            document.querySelectorAll(".mention-menu[data-dynamic]").forEach((m) => m.remove());
            return { labels };
          })()
        `);
        console.log("[prime-desktop] wt dump:", JSON.stringify(wtDump));

        // Verify scheduled bots palette action.
        const schedDump = await safeEval(`
          (async () => {
            openPalette();
            document.getElementById("palette-input").value = "scheduled";
            document.getElementById("palette-input").dispatchEvent(new Event("input"));
            await new Promise((r) => setTimeout(r, 300));
            const items = [...document.querySelectorAll("#palette-list .palette-item")].map((x) => x.textContent.slice(0, 40));
            closePalette();
            return { hasScheduled: items.some((t) => t.includes("scheduled bots")) };
          })()
        `);
        console.log("[prime-desktop] sched dump:", JSON.stringify(schedDump));

        // Verify bot template gallery.
        const tplDump = await safeEval(`
          (async () => {
            openProfileModal();
            const sel = document.getElementById("pf-template");
            const opts = [...sel.options].map((o) => o.value);
            sel.value = "security";
            applyBotTemplate("security");
            const name = document.getElementById("pf-name").value;
            const persona = document.getElementById("pf-persona").value.slice(0, 30);
            closeProfileModal();
            return { opts, name, persona };
          })()
        `);
        console.log("[prime-desktop] tpl dump:", JSON.stringify(tplDump));

        // Verify session list empty state.
        const esDump = await safeEval(`
          (async () => {
            const input2 = document.getElementById("session-filter");
            input2.value = "zzz-no-such-session-zzz";
            refreshSessions();
            await new Promise((r) => setTimeout(r, 400));
            const msg = document.getElementById("session-list").innerText.trim();
            input2.value = "";
            refreshSessions();
            return { msg };
          })()
        `);
        console.log("[prime-desktop] es dump:", JSON.stringify(esDump));

        // Verify session filter + cwd badge.
        const sfDump = await safeEval(`
          (async () => {
            document.getElementById("session-filter").value = "prime";
            refreshSessions();
            await new Promise((r) => setTimeout(r, 400));
            const filtered = document.querySelectorAll("#session-list .session-item").length;
            const badges = document.querySelectorAll(".cwd-badge").length;
            document.getElementById("session-filter").value = "";
            refreshSessions();
            await new Promise((r) => setTimeout(r, 400));
            const all = document.querySelectorAll("#session-list .session-item").length;
            return { filtered, badges, all };
          })()
        `);
        console.log("[prime-desktop] sf dump:", JSON.stringify(sfDump));

        // Verify find-result click scrolls to the matched message.
        const scDump = await safeEval(`
          (async () => {
            setView("group");
            openPalette();
            document.getElementById("palette-input").value = "find: plan.md";
            document.getElementById("palette-input").dispatchEvent(new Event("input"));
            await new Promise((r) => setTimeout(r, 2000));
            const items = [...document.querySelectorAll("#palette-list .palette-item")];
            const groupItem = items.find((x) => x.textContent.includes("💬"));
            if (groupItem) groupItem.click();
            await new Promise((r) => setTimeout(r, 600));
            const flashed = [...document.querySelectorAll(".msg")].some((el) => el.style.background !== "");
            closePalette();
            return { flashed };
          })()
        `);
        console.log("[prime-desktop] sc dump:", JSON.stringify(scDump));

        // Verify DM histories in find: results + reset button.
        const dmFindDump = await safeEval(`
          (async () => {
            setView("group");
            openPalette();
            document.getElementById("palette-input").value = "find: DM_OK";
            document.getElementById("palette-input").dispatchEvent(new Event("input"));
            await new Promise((r) => setTimeout(r, 1500));
            const items = [...document.querySelectorAll("#palette-list .palette-item")].map((x) => x.textContent.slice(0, 40));
            closePalette();
            const resetBtns = [...document.querySelectorAll(".msg-profile .handoff-btn")].filter((x) => x.textContent.includes("reset")).length;
            return { items, resetBtns };
          })()
        `);
        console.log("[prime-desktop] dmf dump:", JSON.stringify(dmFindDump));

        // Verify bot-name matches in find results.
        const bnDump = await safeEval(`
          (async () => {
            let items = [];
            for (let attempt = 0; attempt < 4; attempt++) {
              openPalette();
              const inp = document.getElementById("palette-input");
              inp.value = "find: architect";
              inp.dispatchEvent(new Event("input"));
              await new Promise((r) => setTimeout(r, 3000));
              items = [...document.querySelectorAll("#palette-list .palette-item")].map((x) => x.textContent.slice(0, 40));
              if (items.length > 0) break;
              closePalette();
            }
            closePalette();
            return { hasMention: items.some((t) => t.includes("Mention @Architect")), total: items.length };
          })()
        `);
        console.log("[prime-desktop] bn dump:", JSON.stringify(bnDump));

        // Verify group chat appears in find: results.
        const gfDump = await safeEval(`
          (async () => {
            openPalette();
            document.getElementById("palette-input").value = "find: plan.md";
            document.getElementById("palette-input").dispatchEvent(new Event("input"));
            await new Promise((r) => setTimeout(r, 2000));
            const items = [...document.querySelectorAll("#palette-list .palette-item")].map((x) => x.textContent.slice(0, 50));
            closePalette();
            return { hasGroup: items.some((t) => t.includes("💬")), total: items.length };
          })()
        `);
        console.log("[prime-desktop] gf dump:", JSON.stringify(gfDump));

        // Verify transcript search scans across all cwds.
        const findDump2 = await safeEval(`
          (async () => {
            openPalette();
            document.getElementById("palette-input").value = "find: the";
            document.getElementById("palette-input").dispatchEvent(new Event("input"));
            await new Promise((r) => setTimeout(r, 2500));
            const items = [...document.querySelectorAll("#palette-list .palette-item")].length;
            closePalette();
            return { items };
          })()
        `);
        console.log("[prime-desktop] find2 dump:", JSON.stringify(findDump2));

        // Verify palette transcript search (find: prefix).
        const findDump = await safeEval(`
          (async () => {
            openPalette();
            document.getElementById("palette-input").value = "find: worktrees";
            document.getElementById("palette-input").dispatchEvent(new Event("input"));
            await new Promise((r) => setTimeout(r, 1500));
            const items = [...document.querySelectorAll("#palette-list .palette-item")].map((x) => x.textContent.slice(0, 60));
            closePalette();
            return { items };
          })()
        `);
        console.log("[prime-desktop] find dump:", JSON.stringify(findDump));

        // Verify statusline per-bot indicator.
        const slDump = await safeEval(`
          (() => {
            try {
              setStreaming(true);
              dmActivePid = state.profiles[0].id;
              updateStatusLine();
              const text = document.getElementById("status-left").textContent;
              dmActivePid = null;
              setStreaming(false);
              return { text };
            } catch (e) { return { err: String(e && e.message || e) }; }
          })()
        `);
        console.log("[prime-desktop] sl dump:", JSON.stringify(slDump));

        // Verify bot-context invalidation helper.
        const amnDump = await safeEval(
          `({ hasFn: typeof invalidateBotContext === "function",
              idx: (lastContextIdx["demo-architect"] ?? "unset") })`
        );
        console.log("[prime-desktop] amnesia dump:", JSON.stringify(amnDump));

        // Verify clone + continue button.
        const ccDump = await safeEval(`
          (async () => {
            setView("group");
            const before = state.profiles.length;
            const coder = state.profiles.find((x) => x.name === "Coder");
            await cloneBot(coder);
            await new Promise((r) => setTimeout(r, 400));
            const after = state.profiles.length;
            const copy = state.profiles.find((x) => x.name === "Coder copy");
            // clean up the clone
            if (copy) { await api.invoke("profiles:delete", copy.id); refreshProfiles(); }
            await new Promise((r) => setTimeout(r, 300));
            setView("group");
            const contBtns = document.querySelectorAll(".msg-profile .handoff-btn").length;
            return { before, after, cloned: after === before + 1, contBtns };
          })()
        `);
        console.log("[prime-desktop] cc dump:", JSON.stringify(ccDump));

        // Verify bot working indicator.
        const wkDump = await safeEval(`
          (async () => {
            setView("group");
            state.roundQueue = [state.profiles[0].id];
            renderProfileList();
            const item = document.querySelector("#profile-list .profile-item");
            const shown = item ? item.innerHTML.includes("bot-working") : false;
            state.roundQueue = [];
            renderProfileList();
            const cleared = !document.querySelector("#profile-list .bot-working");
            return { shown, cleared };
          })()
        `);
        console.log("[prime-desktop] wk dump:", JSON.stringify(wkDump));

        // Verify DM unread badge.
        const unDump = await safeEval(`
          (async () => {
            const p = state.profiles[0];
            openBotDm(p);
            const cleared = !dmUnread.has(p.id);
            setView("group"); // leave the DM — user is elsewhere
            // simulate an incoming DM reply finalization while away
            const savedView = state.view;
            state.view = "main";
            dmActivePid = p.id;
            finalizeProfileMessage(p.id, { content: [{ type: "text", text: "unread test" }], usage: null });
            state.view = savedView;
            const marked = dmUnread.has(p.id);
            const dotShown = document.querySelector("#profile-list .dm-unread") !== null;
            dmUnread.delete(p.id);
            renderProfileList();
            return { cleared, marked, dotShown };
          })()
        `);
        console.log("[prime-desktop] un dump:", JSON.stringify(unDump));

        // Clean leaked DM-test entries from the group log.
        const clDump = await safeEval(`
          (async () => {
            const before = groupLog.length;
            const kept = groupLog.filter((m) => !(m.text ?? "").includes("DM_OK"));
            if (kept.length !== before) { groupLog.length = 0; groupLog.push(...kept); saveGroupLog(); }
            return { before, after: groupLog.length };
          })()
        `);
        console.log("[prime-desktop] cleanup dump:", JSON.stringify(clDump));

        // Verify activity tab.
        const actDump = await safeEval(`
          (async () => {
            toggleDock(true);
            document.querySelector('.dock-tab[data-tab="activity"]').click();
            await new Promise((r) => setTimeout(r, 300));
            const rows = document.querySelectorAll("#activity-feed .act-row").length;
            recordActivity({ pid: state.profiles[0]?.id, text: "verification entry" });
            renderActivity();
            const after = document.querySelectorAll("#activity-feed .act-row").length;
            const copyText = activityFeedAsText().includes("verification entry");
            return { rows, after, copyText };
          })()
        `);
        console.log("[prime-desktop] act dump:", JSON.stringify(actDump));

        // Verify activity feed persistence.
        const actPDump = await safeEval(`
          ({ feedLen: activityFeed.length,
             hasOld: activityFeed.some((x) => (x.text ?? "").includes("verification entry")) })
        `);
        console.log("[prime-desktop] actp dump:", JSON.stringify(actPDump));

        // Verify worktree browse button in DM hint.
        const wbDump = await safeEval(`
          (async () => {
            await api.invoke("profiles:save", { id: "wt-browse-2", name: "WtBrowse2", emoji: "🌿", persona: "test", worktree: true });
            await refreshProfiles();
            const p = state.profiles.find((x) => x.name === "WtBrowse2");
            await openBotDm(p);
            const btn = [...document.querySelectorAll("#transcript .retry-btn")].find((x) => x.textContent.includes("browse"));
            if (!btn) return { hasBtn: false };
            btn.click();
            await new Promise((r) => setTimeout(r, 800));
            const previewTitle = document.getElementById("preview-title").textContent;
            await api.invoke("profile:worktree:remove", p.id);
            await api.invoke("profiles:delete", p.id);
            await refreshProfiles();
            setView("main");
            return { hasBtn: true, previewTitle };
          })()
        `);
        console.log("[prime-desktop] wb dump:", JSON.stringify(wbDump));


        // Verify pinned bots + usage line.
        const pbDump = await safeEval(`
          (async () => {
            togglePinnedBot(state.profiles[0].id);
            await refreshProfiles();
            const firstPinned = document.querySelector("#profile-list .profile-item").classList.contains("pinned-bot");
            const usageShown = [...document.querySelectorAll(".pf-usage")].some((x) => x.textContent.includes("↑"));
            await refreshSessions();
            return { firstPinned, usageShown };
          })()
        `);
        console.log("[prime-desktop] pb dump:", JSON.stringify(pbDump));

                // Verify concurrent-round guard.
        const hlDump = await safeEval(`
          (() => {
            try {
              const term = "plan.md";
              const esc2 = (s) => { const d = document.createElement("div"); d.textContent = s; return d.innerHTML; };
              const lower = "create a file plan.md now";
              let out = "";
              const idx = lower.indexOf(term);
              if (idx !== -1) {
                out = esc2("Create a file ".slice(0, 14)) + "<mark>" + term + "</mark>" + esc2(" now");
              }
              return { marked: out.indexOf("<mark>") !== -1, hasTerm: out.indexOf("plan.md") !== -1 };
            } catch (e) { return { err: String(e && e.message || e) }; }
          })()
        `);
        console.log("[prime-desktop] hl dump:", JSON.stringify(hlDump));
        // Verify find: flow end-to-end on fresh boot.
        const fd2Dump = await safeEval(`
          (async () => {
            openPalette();
            const inp = document.getElementById("palette-input");
            inp.value = "find: architect";
            inp.dispatchEvent(new Event("input"));
            await new Promise((r) => setTimeout(r, 5000));
            const items = document.querySelectorAll("#palette-list .palette-item").length;
            const marks = document.querySelectorAll("#palette-list .find-snippet mark").length;
            const mention = [...document.querySelectorAll("#palette-list .palette-item")]
              .some((x) => x.textContent.includes("Mention @Architect"));
            closePalette();
            return { items, marks, mention };
          })()
        `);
        console.log("[prime-desktop] fd2 dump:", JSON.stringify(fd2Dump));

        // Verify session sorting + grouping.
        const sgDump = await win.webContents.executeJavaScript(`
          (async () => {
            const sortSel = document.getElementById("session-sort");
            const groupCb = document.getElementById("session-group-by-project");
            if (!sortSel) return { err: "no sort select" };
            groupCb.checked = true;
            groupCb.dispatchEvent(new Event("change"));
            await refreshSessions();
            await new Promise((r) => setTimeout(r, 300));
            const headers = [...document.querySelectorAll("#session-list .group-header")].map((x) => x.textContent);
            const itemsWithGroup = document.querySelectorAll("#session-list .session-item").length;
            // NOW UNCHECK — sessions should come back as flat list
            groupCb.checked = false;
            groupCb.dispatchEvent(new Event("change"));
            await refreshSessions();
            await new Promise((r) => setTimeout(r, 300));
            const headersAfter = document.querySelectorAll("#session-list .group-header").length;
            const itemsAfter = document.querySelectorAll("#session-list .session-item").length;
            return { headersOnGroup: headers.slice(0, 3), itemsWithGroup, headersAfter, itemsAfter };
          })()
        `);
        console.log("[prime-desktop] sg dump:", JSON.stringify(sgDump));
        // Verify concurrent-round guard.
        const cgDump = await safeEval(`
          (async () => {
            setView("group");
            state.roundActive = true;
            const logBefore = groupLog.length;
            try {
              document.getElementById("input").value = "@Architect second message";
              const steps = [];
              for (const [label, fn] of [
                ["trim", () => input.value.trim()],
                ["ready", () => state.ready],
                ["clear", () => { input.value = ""; }],
                ["autoresize", () => autoresize()],
                ["hideNotice", () => hideNotice()],
                ["hideMentionMenu", () => hideMentionMenu()],
                ["images", () => attachmentsToImageContent()],
                ["mentions", () => parseMentions("@Architect second message")],
              ]) {
                try { steps.push(label + ":" + (fn() !== undefined ? String(typeof fn() === "object" ? "obj" : fn()) : "undef")); }
                catch (e2) { steps.push(label + ":THREW " + (e2 && e2.message || e2)); break; }
              }
              return { steps };
            } catch (e) { return { sendPromptErr: String(e && e.message || e) }; }
            await new Promise((r) => setTimeout(r, 200));
            const logAfter = groupLog.length;
            const textRestored = document.getElementById("input").value.includes("@Architect");
            state.roundActive = false;
            return { refused: logAfter === logBefore, textRestored };
          })().catch((e) => ({ err: String(e && e.message || e) }))
        `);
        console.log("[prime-desktop] cg dump:", JSON.stringify(cgDump));

        // Verify empty-group send guard.
        const egDump = await safeEval(`
          (async () => {
            setView("group");
            const savedProfiles = state.profiles;
            state.profiles = [];
            const before = JSON.parse(localStorage.getItem("pd_group_log_v1") ?? "[]").length;
            document.getElementById("input").value = "hello anyone?";
            await sendPrompt();
            await new Promise((r) => setTimeout(r, 300));
            const after = JSON.parse(localStorage.getItem("pd_group_log_v1") ?? "[]").length;
            const noticeShown = !document.getElementById("notice").classList.contains("hidden");
            state.profiles = savedProfiles;
            return { before, after, unchanged: before === after, noticeShown };
          })()
        `);
        console.log("[prime-desktop] eg dump:", JSON.stringify(egDump));

        // Verify mention parsing delegation.
        const menDump = await safeEval(
          `({ all: parseMentions("@all hi").length, one: parseMentions("yo @Coder").length })`
        );
        console.log("[prime-desktop] mention dump:", JSON.stringify(menDump));

        // Verify file-activity tracking.
        const faDump = await safeEval(`
          (async () => {
            trackFileActivity("edit", { path: "src/renderer/app.js" });
            trackFileActivity("bash", { command: "cat README.md" });
            toggleDock(true);
            document.querySelector('.dock-tab[data-tab="files"]').click();
            await new Promise((r) => setTimeout(r, 700));
            const headText = document.querySelector(".fa-head .side-label")?.textContent ?? "";
            const rows = document.querySelectorAll(".fa-list .tree-row").length;
            return { headText, rows, total: state.fileActivity.size };
          })()
        `);
        console.log("[prime-desktop] fa dump:", JSON.stringify(faDump));

        // Verify real terminal (xterm + node-pty).
        const termDump = await safeEval(`
          (async () => {
            toggleDock(true);
            document.querySelector('.dock-tab[data-tab="shell"]').click();
            await new Promise((r) => setTimeout(r, 2500));
            const ok = !!xterm;
            if (ok) xterm.write("echo PTY_WORKS_12345\\r");
            await new Promise((r) => setTimeout(r, 1500));
            const text = document.getElementById("xterm-host").innerText;
            return { xterm: ok, ptyEcho: text.includes("PTY_WORKS_12345"), rows: text.split("\\n").length };
          })()
        `);
        console.log("[prime-desktop] term dump:", JSON.stringify(termDump));

        // Verify zoom + title + export table.
        const v4Dump = await safeEval(`
          (async () => {
            const z0 = api.setZoom(0.5);
            const zUp = api.setZoom(0);
            api.setZoom(0);
            state.usageBySpeaker.set("Architect", { input: 1200, output: 300, cost: 0.01, requests: 2 });
            const md = transcriptToMarkdown();
            const hasTable = md.includes("Token usage by participant") && md.includes("Architect");
            return { zoomWorks: z0 !== null && zUp !== null, hasTable,
                     title: document.title.includes("prime-agent") };
          })()
        `);
        console.log("[prime-desktop] v4 dump:", JSON.stringify(v4Dump));

        // Dump last group log entries.
        const logDump = await safeEval(
          `JSON.parse(localStorage.getItem("pd_group_log_v1") ?? "[]").slice(-1).map((m) => ({ n: m.name ?? "user", t: (m.text ?? "").slice(0, 300) }))`
        );
        console.log("[prime-desktop] logtail:", JSON.stringify(logDump, null, 1));

        // Verify mute toggle.
        const muteDump = await safeEval(`
          (async () => {
            const before = activeProfiles().length;
            const coder = state.profiles.find((p) => p.name === "Coder");
            await toggleMute(coder);
            await new Promise((r) => setTimeout(r, 500));
            const after = activeProfiles().length;
            const coder2 = state.profiles.find((p) => p.name === "Coder");
            const muted = !!coder2?.muted;
            await toggleMute(coder2); // restore
            await new Promise((r) => setTimeout(r, 500));
            return { before, after, muted };
          })()
        `);
        console.log("[prime-desktop] mute dump:", JSON.stringify(muteDump));

        // Verify @all parsing + recent files palette.
        const q4Dump = await safeEval(`
          (async () => {
            const all = parseMentions("hey @all make a plan");
            const none = parseMentions("just the two of us @Architect");
            openPreview("package.json");
            await new Promise((r) => setTimeout(r, 500));
            openPreview("README.md");
            await new Promise((r) => setTimeout(r, 500));
            openPalette();
            const items = [...document.querySelectorAll("#palette-list .palette-item")].map((x) => x.textContent);
            closePalette();
            return { allCount: all.length, one: none.length === 1,
                     recentInPalette: items.filter((t) => t.startsWith("Preview file:")).length };
          })()
        `);
        console.log("[prime-desktop] q4 dump:", JSON.stringify(q4Dump));

        // Verify context window info.
        const ctxDump = await safeEval(
          `({ ctx: state.modelContext, usageText: document.getElementById("usage-stat").textContent })`
        );
        console.log("[prime-desktop] ctx dump:", JSON.stringify(ctxDump));

        // Verify theme, handoff buttons, AAR action.
        const v3Dump = await safeEval(`
          (async () => {
            document.getElementById("theme-toggle").click();
            const lightOn = document.body.classList.contains("light");
            const bg = getComputedStyle(document.body).getPropertyValue("--bg").trim();
            document.getElementById("theme-toggle").click();
            const darkBg = getComputedStyle(document.body).getPropertyValue("--bg").trim();
            setView("group");
            await new Promise((r) => setTimeout(r, 300));
            const handoffs = document.querySelectorAll(".handoff-btn").length;
            setView("main");
            openPalette();
            const items = [...document.querySelectorAll("#palette-list .palette-item")].map((x) => x.textContent);
            const hasAar = items.some((t) => t.includes("After-action review"));
            closePalette();
            return { lightOn, bgChanged: bg !== darkBg, handoffs, hasAar };
          })()
        `);
        console.log("[prime-desktop] v3 dump:", JSON.stringify(v3Dump));

        // Verify syntax highlighting.
        const hljsDump = await safeEval(`
          (async () => {
            const F = String.fromCharCode(96).repeat(3);
            const mdSrc = "Test:\\n\\n" + F + "js\\nconst x = 1; // hi\\n" + F;
            const div = document.createElement("div");
            div.innerHTML = md(mdSrc);
            document.body.appendChild(div);
            await new Promise((r) => setTimeout(r, 100));
            const spans = div.querySelectorAll(".hljs-keyword,.hljs-comment,.hljs-title").length;
            const wrapped = !!div.querySelector(".code-wrap pre code.hljs");
            div.remove();
            return { spans, wrapped, hljsLoaded: !!window.hljs };
          })()
        `);
        console.log("[prime-desktop] hljs dump:", JSON.stringify(hljsDump));

        // Exercise attachment UI plumbing.
        const attachDump = await safeEval(`
          (async () => {
            addAttachment("red.png", "data:image/png;base64,iVBORw0KGgo=");
            addAttachment("blue.png", "data:image/png;base64,iVBORw0KGgO=");
            const chips = document.querySelectorAll(".attach-chip").length;
            const imgs = attachmentsToImageContent();
            state.attachments = [];
            renderAttachments();
            return { chips, parsed: imgs.length, first: imgs[0]?.mimeType };
          })()
        `);
        console.log("[prime-desktop] attach dump:", JSON.stringify(attachDump));

        // Exercise the shell panel + export plumbing.
        const shellDump = await safeEval(`
          (async () => {
            toggleDock(true);
            document.querySelector('.dock-tab[data-tab="shell"]').click();
            document.getElementById("shell-input").value = "echo hello-from-shell && ls src";
            runShellCommand();
            await new Promise((r) => setTimeout(r, 3000));
            const out = document.getElementById("shell-output").innerText;
            return { ran: out.includes("hello-from-shell"), sawSrc: out.includes("agent-host.js"), exitShown: out.includes("[exit 0]") };
          })()
        `);
        console.log("[prime-desktop] shell dump:", JSON.stringify(shellDump));

        // Exercise the upgrade UI: dock, preview, palette, search.
        const uiDump = await safeEval(`
          (async () => {
            document.getElementById("dock-toggle").click();
            await new Promise((r) => setTimeout(r, 900));
            const treeRows = document.querySelectorAll("#file-tree .tree-row").length;
            const rows = [...document.querySelectorAll("#file-tree .tree-row")];
            const readme = rows.find((r) => r.dataset.path === "README.md");
            if (readme) readme.click();
            await new Promise((r) => setTimeout(r, 700));
            const preview = document.getElementById("preview-content").innerText.slice(0, 90);
            openPalette();
            await new Promise((r) => setTimeout(r, 200));
            const paletteItems = document.querySelectorAll("#palette-list .palette-item").length;
            document.getElementById("palette-input").value = "bot";
            renderPalette("bot");
            const botItems = document.querySelectorAll("#palette-list .palette-item").length;
            closePalette();
            document.getElementById("group-toggle").click(); // -> main view
            document.getElementById("group-toggle").click(); // -> group view (has content)
            await new Promise((r) => setTimeout(r, 300));
            toggleSearch(true);
            document.getElementById("search-input").value = "greeting";
            runSearch("greeting");
            await new Promise((r) => setTimeout(r, 500));
            const matches = document.querySelectorAll("mark.find").length;
            const countText = document.getElementById("search-count").textContent;
            nextMatch(1);
            const currentIdx = document.querySelector("mark.find.current")?.textContent ?? "";
            toggleSearch(false);
            return { treeRows, preview, paletteItems, botItems, matches, countText, currentIdx,
                     usage: document.getElementById("usage-stat").textContent,
                     fanoutVisible: !document.getElementById("fanout-toggle").classList.contains("hidden") };
          })()
        `);
        console.log("[prime-desktop] ui upgrade dump:", JSON.stringify(uiDump, null, 1));

        // Optional: exercise a real group-chat round (@bot mentions).
        if (process.env.PRIME_DESKTOP_GROUP_TEST) {
          const groupMsg = process.env.PRIME_DESKTOP_GROUP_MSG
            ?? "@Architect @Coder Introduce yourself in one short sentence.";
          const fanout = process.env.PRIME_DESKTOP_FANOUT === "parallel";
          const synth = process.env.PRIME_DESKTOP_SYNTH === "1";
          await safeEval(`
            setView("group");
            ${fanout ? 'document.getElementById("fanout-toggle").click();' : ""}
            ${synth ? 'document.getElementById("synth-toggle").click();' : ""}
            document.getElementById("input").value = ${JSON.stringify(groupMsg)};
            sendPrompt();
            "group-started"
          `);
          const baseLen = await safeEval(
            `JSON.parse(localStorage.getItem("pd_group_log_v1") ?? "[]").length`
          );
          console.log("[prime-desktop] group baseline log length:", baseLen);
          const deadline = Date.now() + 220000;
          let logLen = baseLen;
          while (Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 3000));
            logLen = await safeEval(
              `JSON.parse(localStorage.getItem("pd_group_log_v1") ?? "[]").length`
            );
            const need = baseLen + (process.env.PRIME_DESKTOP_SYNTH === "1" ? 4 : 3);
            if (logLen >= need) break;
          }
          console.log("[prime-desktop] group log length after wait:", logLen);
          const log = await safeEval(
            `localStorage.getItem("pd_group_log_v1")`
          );
          console.log("[prime-desktop] group log:", log);
          const shot3 = shotPath.replace(/\.png$/, ".group.png");
          await writeFile(shot3, (await win.webContents.capturePage()).toPNG());
          console.log("[prime-desktop] group screenshot saved:", shot3);
        }
      } catch (err) {
        console.error("[prime-desktop] screenshot failed:", err);
      }
      app.quit();
    }, 6000);
  }

}
