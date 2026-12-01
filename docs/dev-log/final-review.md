# Final Whole-Branch Review — Pi Delegation Bridge (0730d53..014624f)

Review performed in passes: (1) spec + plan + deferred-minors, (2) all hand-written substance at HEAD (`src/`, `scripts/`, `test/`, `package.json`, `README.md`, `dist/server.js` env injection, `dist/*.meta.json`), (3) diff package commit list + stat + hunks, (4) spot-verification of the re-bundled `dist/host.js` (markers, wiring, anchors via tests). Working tree is clean at HEAD `014624f` (watchdog_diff: no changes, no untracked). Minified `dist/host.js` lines exceed the read tool's 50KB line cap; I verified marker/wiring presence by grep and relied on the patch tests + `--check` + STAGE1 evidence for structural integrity, rather than re-reading every minified byte. I could not re-run the test suite (no shell tool in this review environment); commands for the supervisor are listed below.

---

### Strengths

- **Patch infrastructure is genuinely drift-proof and re-bundle-proof.** Unique structural anchors (`case"tool_execution_start":{let`), minified names captured structurally never hardcoded (`START_CAPTURE`, `END_CAPTURE_*`, `SEND_DELTAS_CAPTURE`, `CLOSE_SESSION_CAPTURE`), all sentinels are string literals that survive esbuild (`scripts/patch-host.mjs:22-66`). Versioned case edits (`pi-delegation-case-v3`) fail loudly on stale hosts instead of silently keeping old behavior; the stale-version test proves it (`test/patch-host.test.mjs`, "case edits of an older version throw").
- **Tests exercise real behavior, not mocks of the implementation.** The patch tests extract the *actual injected code* from the patched bundle and eval it against realistic pi-subagents 0.90 payloads (foreground receipt without `asyncDir`, async receipt, launch error) — `test/patch-host.test.mjs:236-330`. Watcher tests use real temp run-dirs with byte-cursor, torn-line, retention-removal, parallel-run, and lifecycle cases (`test/delegation-watcher.test.mjs`).
- **Byte cursor is correct on the hard edges**: whole-lines-only advancement (`readNewEvents`, `src/delegation-watcher.mjs:64-99`) means a torn multi-byte write can never desync the offset; partial trailing line waits for its newline (tested).
- **Lifecycle cleanup is thorough**: `settle`/`unregister`/`dispose` clear timers, close `fs.watch`, drop the global registrations Map; disposal is wired to the host's single session-close choke point plus `session.ended` (`src/delegation-watcher.mjs:505-560`), verified live with zero plugin-log errors after `bb thread stop` (STAGE1 "Дополнительно").
- **Stage-1 verification is real and complete** — tests а–ж all evidenced with thread ids, seq numbers, and raw `bb thread log --json` excerpts, including the key late-item test (д) and the no-duplication audit (`child opens 7 closes 7 dupes [] unclosed []`).
- **Deviations are documented and sanctioned**: foreground summary gated on `!isError` (pi-subagents 0.90 receipts lack `asyncDir`), bounded-busy synthetic turn, management-action guard (`delegationIsManagementCall`) — all improvements over the plan's letter, consistent with its intent.
- **Resync procedure is reproducible** (`scripts/resync.md`): pristine → patch → install → `--check` → tests, with a drift→capture mapping table and the "never patch a re-bundled host" rule stated up front.

### Issues

#### Critical (Must Fix)

**C1. Stale synthetic-turn ownership: a background child can close the parent's active turn.**
- **Where:** `src/delegation-watcher.mjs:243-255` (`observeDelta`), `:221-231` (`closeQuietTurn`), `:394-396` (`settle`).
- **What:** `observeDelta` handles `turn.boundary` by clearing `run.syntheticTurn` on all runs, but handles a host `turn.open` by only setting `turnOpen = true` — it never clears the ownership flags. Sequence: (1) spawning turn ends → watcher opens a synthetic turn, all runs get `syntheticTurn = true`, quiet timer armed; (2) user sends a follow-up prompt while the child is active → host `turn.open` flows through the tapped `sendThreadDeltas` → `turnOpen` stays true, flags stay `true`, timer stays armed; (3) child goes quiet for `turnQuietMs` (5s, e.g. a long bash call) → `closeQuietTurn`'s guard `some(run.syntheticTurn)` passes on the **stale** flags and emits `turn.boundary status:"completed"` — closing the **parent's live turn**. The same stale flags make `settle()` of the last run emit a boundary into the parent's open turn (`:394`). Per the watcher's own header comment (citing `delta-assembler.ts`), the assembler rejects item closes without an open turn, so the parent's subsequent tool closes are dropped and its turn is truncated in the log.
- **Why it matters:** This is exactly the spec's verification (г) "ход родителя не затронут" and the anti-goal "сломать существующие pi-треды". The scenario is the feature's core use case: ask a follow-up while the child works, child runs a >5s tool. Stage-1 test (д) missed it only because the parent turn ("просто ответь ок") finished inside the quiet window. The `// a host turn` guard comment at `:224` shows the intent was to never close a host turn — the stale flag defeats it. No unit test covers synthetic→host turn handover (only host→synthetic, `test/delegation-watcher.test.mjs` "the host turn boundary hands the live run a synthetic turn").
- **Smallest fix:** in `observeDelta`'s `turn.open` branch, also clear ownership and the quiet window:
  ```js
  if (delta.kind === "turn.open") {
    turnOpen = true;
    for (const run of runs.values()) run.syntheticTurn = false;
    clearQuietWindow();
    return;
  }
  ```
  Safe for the watcher's own `turn.open`: `openSyntheticTurn` sets flags and re-arms the window *after* `send()` (`:200-204`). Add one regression test: synthetic turn open → `observeHostDeltas([{kind:"turn.open"}])` → quiet window elapses / run settles → assert **no** `turn.boundary` emitted. Then resync per `scripts/resync.md` section A (restore pristine, re-patch, re-install, `--check`).

#### Important (Should Fix)

**I1. Plan gap for Task 6: provider id is hardcoded in `dist/server.js`, not only `package.json`.**
- **Where:** `dist/server.js:17` — `piProviderDeclaration` returns `{id:"pi-graph",displayName:"Pi (delegation)",…}` and registers via `e.providers.register(pt())`; the env contribution also targets `"pi-graph"` (`dist/server.js:15`). Plan Task 6 "Files" lists only `package.json` + `README.md`.
- **What:** flipping the manifest id to `pi` without touching the runtime declaration in `server.js` will either mismatch the manifest or leave the runtime registering `pi-graph`. The env contribution must also be reconciled (magpie itself contributes for id `pi`, so the fork's copy becomes dead or conflicting).
- **Why:** Task 6 is the sensitive deployment step; discovering this mid-switch extends the pi-threads downtime window the plan explicitly warns about.
- **Fix:** this is a **plan issue, not an implementation defect** — amend Task 6's file list to include `dist/server.js` (declaration id/displayName + env contribution), and verify the rollback subcommand (`README.md` says `bb plugin uninstall`, plan Task 6 says `bb plugin delete` — one is wrong). Not a blocker for merging Tasks 1–5, but must be resolved before the takeover.

#### Minor (Nice to Have)

**M1. `runnerCrashed` can override a genuine completion.** `src/delegation-watcher.mjs:434` — `if (terminal !== "failed" && runnerCrashed(...)) terminal = "failed"` flips `completed`→`failed` if the runner is killed (signal) in the narrow window after `subagent.run.completed` was read but before the tick settles. Fix: apply the crash proof only when `terminal === undefined` (its stated purpose is to catch a stale *live* status, not to overrule a completion event).

**M2. Async run whose dir never appears polls forever.** `src/delegation-watcher.mjs:402-407` — with `dirSeen === false` the watcher waits indefinitely (card stuck at "0 steps done" running) until session close. Bounded by session lifetime, so no leak; group with the phase-2 recovery work (a registration-age timeout would close it as failed).

**M3. Hygiene comments** (see triage): document the 2-arg dispose sentinel in watcher source (T5-M1); cross-reference the `/opt/bb` pristine alternative in resync.md section A (T5-M3); optional clear-error wrapper around the magpie secret read (T1-M2).

### Deferred-minors triage

| Item | Verdict | Reason |
|---|---|---|
| T1-M1 stale `dist/server.meta.json` pluginId | **acceptable** | Verified still `provider-pi` at HEAD; host/app meta are correct (`pi-delegation`), plugin loads and runs — bb regenerates meta on install. Hygiene only. |
| T1-M2 env callback no try/catch | **acceptable** | ENOENT names the missing secret path (diagnosable, not silent); without magpie the provider cannot work regardless; coupling documented in README + ponytail comment. Clear-error wrapper = nice-to-have (M3). |
| T2-M1 `--check` exit 0 on missing marker | **resolved at HEAD** | `scripts/patch-host.mjs` main now throws on any missing marker (patch/defs/case-version/tap/close-session/wiring) → exit 1. Verified by read + "--check exits 0" test. |
| T2-M2 `includes(PATCH_MARKER)` false positive | **acceptable** | Namespaced literal, verified absent from builtin; theoretical only. |
| T2-M3 baseHost test coupling | **acceptable** | Documented in the test header; real-host test + `--check` cover the gap. |
| T3-M3 unbounded registrations array | **resolved in Task 4** | Map + `forgetRegistration` on settle/unregister/dispose (`src/delegation-watcher.mjs:351-354, 380-398`); leak tested ("registration leaked after terminal"). |
| T3-M4 frozen pristine fixture | **acceptable** | Real-host idempotency test + `--check` catch drift; resync step B4 refreshes the fixture. |
| T4-M1 broad catch in tick | **acceptable** | Deliberate; inner IO already caught. Note: the cursor advances before emit, so a mid-batch programming-error throw drops already-read events — residual risk is bugs only, poll interval bounds frequency. |
| T4-M2 binary completed/failed mapping | **acceptable** | Sanctioned; BB assembler has no "stopped" status. |
| T5-M1 dispose called with 2 args | **acceptable** | JS ignores the extra sentinel arg; regex idempotency needs it. Add the one-line comment (M3) next time the file is touched. |
| T5-M2 vanished-dir leaves card pending | **phase-2** | Low probability (retention touches terminal runs only); a proper failed close needs the synthetic-turn machinery; belongs with host-restart recovery. |
| T5-M3 resync hardcodes `01e1c9b` | **acceptable** | Commit is an ancestor of HEAD (commit list verified) — not GC-able while the branch lives; section B already documents the `/opt/bb` builtin-copy alternative. Add a one-line cross-reference in section A for rebase robustness (M3). |

### Declined to judge

- Workflow-parallel multi-child live steps — spec non-goal, phase 2 (sanctioned ruling).
- Watcher recovery after host restart via `.active-runs/` — builder's call, deferred (sanctioned).
- Child text/thinking streaming — spec non-goal (tool calls only).
- steer/stop control of children from BB — spec non-goal (visibility only).
- Cosmetic "interrupted" child steps in quiet gaps / short "Automatic turn" batches — sanctioned bounded-busy variant 2 ruling.
- Foreground summary gated on `!isError` instead of run binding — spec-mandated ruling (0.90 receipts lack `asyncDir`).
- No "stopped" delegation status — BB protocol constraint (T4-M2, sanctioned).
- Upstream feature request to BB — parallel action, explicitly not part of this build.
- Task 6 takeover execution itself — pending owner confirmation, outside this merge (plan gap I1 still reported).
- magpie 0.2.x token-scheme/secret-path coupling — documented ponytail ceiling with named upgrade path.
- Hardcoded `"provider-pi/extension-ui"` channel literal in forked `dist/app.js`/`dist/host.js` — inherited from builtin, internally consistent between the fork's own host and app; no evidence of breakage, so not graded as a defect (verification recommended below).

### Recommendations

1. Fix C1 + regression test, then run the full resync loop (section A) — the fix touches `src/`, so the committed re-bundled `dist/host.js` must be regenerated, not hand-edited.
2. Supervisor test commands (not run in this review): `node --test test/delegation-shapes.test.mjs test/delegation-watcher.test.mjs test/patch-host.test.mjs` (implementer reports 54/54) and `node scripts/patch-host.mjs --check`.
3. Before Task 6: amend the plan (I1), and add one live check that pi's extension-UI question forms still work under the fork (the `"provider-pi/extension-ui"` channel literal is untested by stage 1).
4. Fold M1 into the C1 fix pass (one-line condition change, same resync).

### Assessment

**Ready to merge? With fixes.** The branch is a faithful, well-tested implementation of the spec with excellent drift detection and real integration evidence — but C1 lets a background child prematurely close the parent's active turn in the feature's core interactive scenario, violating the spec's "ход родителя не затронут" guarantee; it is a small, localized fix plus one regression test and a resync. I1 is a plan amendment required before the (already pending) Task 6 takeover, not a blocker for Tasks 1–5.

---

*Note: no write-capable tool is available in this session; the full report above is returned for persistence to `.superpowers/sdd/2026-11-27-pi-delegation-bridge/final-review.md`.*