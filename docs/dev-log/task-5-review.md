I have all the evidence needed. I don't have a write tool, so I'll return the complete review as my final message (the runtime will persist it).

Here is the full review:

---

# Task 5 Review: Завершение, жизненный цикл, ресинхронизация

## Spec Compliance

### ✅ Terminal states (stopped/failed → failed + summary)
`src/delegation-watcher.mjs:174-175` — `delegationStatusOf(status)` maps `"complete"` → `"completed"`, everything else → `"failed"`. Called from `tick()` at line 432 for status.json states outside `LIVE_RUN_STATES` (`queued`/`running`/`paused`). Tests at `test/delegation-watcher.test.mjs` ("status.json stopped state closes the delegation as failed…", "status.json failed state closes the delegation as failed with a summary") verify both states produce `status: "failed"` close with summary containing `state: stopped/failed, turns: N`.

### ✅ process-terminal.json non-zero → failed
`src/delegation-watcher.mjs:132-141` — `runnerCrashed()` checks `proof.state === "observed"`, `instances[].kind === "runner"`, non-zero `exitCode` or non-empty `signal`. Line 434: `if (terminal !== "failed" && runnerCrashed(fs, run)) terminal = "failed"` — overrides status.json. Test "process-terminal.json with a non-zero runner exit fails the delegation" verifies: exit 0 → no terminal, exit 2 → `failed`. Correctly narrow: only runner death, not exit 0 race.

### ✅ ENOENT tolerance (Review Focus 2)
`src/delegation-watcher.mjs:400-408` — `tick()` first checks `dirExists(fs, run.asyncDir)`. If dir was seen (`run.dirSeen`) and is now gone → `unregister(run.callId)` (quiet detach: stopWatching, mark done, forget registration, no deltas). If dir was never seen → tolerated until it appears (Task 4 behavior preserved). Test "a run dir removed after register detaches the watcher without a delta or a throw" verifies: registration removed from map, `deltas.slice(seen)` is empty, `dispose()` does not throw. `fs.watch` error handler at lines 459-466 also closes watcher silently on ENOENT from the OS.

### ✅ Cleanup on thread/stop + session shutdown
`scripts/patch-host.mjs:58-61` — `CLOSE_SESSION_CAPTURE` regex structurally captures `closeThreadSession` (the one choke point for session end: thread/stop both intents, thread/discard, session replacement, graceful shutdown). Line 188 injects `__piDelegationDisposeThread(arg.threadId, "pi-delegation-session-close-v1")` at function entry. The sentinel string is for regex idempotency detection (captured by `alreadyInjected` group); the function at `src/delegation-watcher.mjs:583-588` takes 1 arg, JS silently ignores the second. Test "closeThreadSession disposes the thread watcher once, before the session goes" verifies injection; "patchHost throws /anchor drift/ when closeThreadSession is missing" verifies drift detection. STAGE1-RESULTS.md confirms: `bb thread stop` with active child → 0 plugin log lines, no deltas after stop.

### ✅ Injection survives esbuild rebundle
All markers are string literals (`pi-delegation-patch v1`, `pi-delegation-defs v2`, `pi-delegation-case-v3`, `pi-delegation-observe-v1`, `pi-delegation-session-close-v1`) — survive minification. Minified function names (`classify`, `sendThreadDeltas`, `closeThreadSession`, `__piDelegationDisposeThread`) are captured structurally by regex on every patch run, never hardcoded. Report confirms: after rebundle, `$A` is the minified name for `__piDelegationDisposeThread` with `c($A,"__piDelegationDisposeThread")` preserving the string. Tests "patchHost is idempotent" and "real dist/host.js is patched or patchable, and the result is idempotent" verify rebundle survival.

### ✅ resync.md — точная процедура
`scripts/resync.md` — one page, two scenarios: (A) routine re-patch (src/scripts changed, BB same), (B) BB update (new builtin). Commands are precise: `git show 01e1c9b:dist/host.js > dist/host.js` → `node scripts/patch-host.mjs` → `node --check` → `bb plugin install` → `--check` → tests. Drift table maps error messages to what to fix. Rollback command included. Phase 2 items explicitly listed.

### ✅ STAGE1-RESULTS.md — прогон а–ж
`test/STAGE1-RESULTS.md` — actual thread IDs (`thr_akt2u55g6m`, `thr_udv8qj6s7m`, `thr_22fwxp3quf`, `thr_es4ir9s2br`, `thr_4cztrrqkhs`, `thr_n65ke6yfrv`), actual `bb thread log --json` and `bb agent-graph` output for each test а–ж. All pass. Additional step 3 probe (thread stop with active child) confirmed.

### ✅ Constraints
- No changes to pi-subagents (including `~/.pi/agent/extensions/subagent/config.json`) — verified by diff stat (10 files, none in pi-subagents).
- No sudo, no writes to `/opt/bb`.
- `dist/server.js` not touched (diff stat confirms).
- `node --test` without directory args (node v23 quirk respected).
- No new dependencies.

### ⚠️ Cannot verify from diff
- `01e1c9b` commit reference in resync.md — cannot run `git log` to confirm it exists, but it's referenced consistently in resync.md and STAGE1-RESULTS.md as "pristine-база BB 0.49.0". If rebased/GC'd, the command breaks. Low risk: the report shows it was used successfully in the actual resync run.

## Strengths

1. **Structural capture pattern is robust.** All minified names are regex-captured per run; string-literal sentinels survive esbuild. The patch cannot silently produce a broken bundle — drift throws loudly. This is the right engineering choice for a text patch against minified code.

2. **Clean module boundaries.** `delegation-watcher.mjs` is self-contained (only imports `delegation-shapes.mjs`), inlined without `export`/`import` into the bundle. Host wiring (`__piDelegationSetHost`) hands the bundle's own classifier and delta sender to the watcher — no duplicated translation vocabulary.

3. **TDD evidence is concrete.** RED→GREEN for both watcher (2 failing → 17 pass) and patch-host (2 failing → 25 pass). Full suite 54/54. The RED output is shown in the report, not just claimed.

4. **Vanished-dir detach is correctly quiet.** No deltas emitted, no exceptions, registration cleaned up. The `dirSeen` flag distinguishes "never existed" (tolerate, keep polling) from "existed then vanished" (detach). This matches the brief's "тихо снимается" exactly.

5. **closeThreadSession is the right seam.** Covers all session-end paths (thread/stop both intents, thread/discard, replacement, graceful shutdown) in one injection point. The regex is tight enough to drift-detect but flexible enough to survive minified name changes.

6. **process-terminal rule is correctly narrow.** Only runner death (non-zero exit or signal) counts. Exit 0 with `state: running` in status.json (write race) does not false-trigger. The watcher waits for status.json to catch up.

7. **resync.md is a complete runbook.** Two scenarios, drift table, rollback, phase 2 notes. A new developer could follow it without reading the code.

## Issues

#### Minor

**M1. `__piDelegationDisposeThread` called with 2 args, accepts 1** — `scripts/patch-host.mjs:188` injects `__piDelegationDisposeThread(arg.threadId, "pi-delegation-session-close-v1")` but `src/delegation-watcher.mjs:583` defines `function __piDelegationDisposeThread(threadId)` — the second arg (sentinel for regex idempotency) is silently ignored by JS. This works and is intentional (the sentinel is for the regex, not the function), but the coupling is undocumented in the watcher source. A future maintainer might add a second parameter thinking it's needed, or remove the sentinel from the injection breaking idempotency detection.
**Fix:** Add a comment at `src/delegation-watcher.mjs:583` noting the function is called with a second sentinel arg from the patch for idempotency detection, which is intentionally ignored.

**M2. Vanished-dir detach leaves delegation card pending** — `src/delegation-watcher.mjs:405-407` calls `unregister()` which stops watching and cleans up registration but emits no `item.close` delta for the delegation card. If pi-subagents retention removes a run dir before the terminal status is written, the card stays `pending` in the thread UI. The brief says "тихо снимается" (quietly detaches) and the report acknowledges this as risk #5 ("карточка останется pending"). Low probability (retention only touches terminal runs per pi-subagents code), but a user would see a stuck card.
**Fix:** Consider emitting a `failed` close with summary "run directory removed before completion" when `dirSeen && !dirExists`. Not required by brief, but would prevent UI confusion.

**M3. resync.md hardcodes commit `01e1c9b`** — `scripts/resync.md:21` and `test/STAGE1-RESULTS.md:144` reference `git show 01e1c9b:dist/host.js` as the pristine base. If the repo is rebased or the commit is garbage-collected, this command breaks. The comment says "pristine-база BB 0.49.0" — could alternatively reference a tag, branch, or the file in `/opt/bb/resources/...`.
**Fix:** Add a comment noting `01e1c9b` is the pre-patch commit and providing an alternative source (e.g., "or copy from `/opt/bb/resources/app.asar.unpacked/node_modules/bb-app/server/dist/builtin-plugins/provider-pi/dist/host.js`").

## Assessment

**Task quality: Approved.**

The implementation is spec-compliant, well-tested (54/54), and the engineering choices (structural capture, string-literal sentinels, closeThreadSession seam) are robust against esbuild rebundling. The vanished-dir behavior is brief-compliant (quiet detach) but leaves the UI card pending — a low-probability edge case acknowledged in the report. The resync procedure is precise and reproducible. No Critical or Important issues.