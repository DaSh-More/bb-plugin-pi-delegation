Now I have complete evidence. Let me write the review report.

## Review

### Spec Compliance — ✅

All brief requirements verified against diff:

- ✅ **holdTurnForBackgroundWork pattern**: `holdMainRun()` sends `turn.mainRun state:idle` (`src/delegation-watcher.mjs:206-210`), synthetic turn stays OPEN while child alive. Quiet-window close (`closeQuietTurn`/`turnQuietMs`/`scheduleSyntheticTurn`) fully removed — no trace in source.
- ✅ **Input freed via mainRun idle**: Server dispatches queued messages on `turn/mainRun/updated state:idle` even with open turn (mechanism documented in brief §Доказанный механизм, live-verified seq 76→81→82).
- ✅ **No agent-graph patch**: Only `src/delegation-watcher.mjs`, `scripts/patch-host.mjs`, `scripts/resync.md`, test files, and `dist/*` re-bundle changed.
- ✅ **No input blocking**: Queued prompt dispatched mid-run (live seq 81–82).
- ✅ **Nested steps preserved**: Child items use `parentRef` + `attach: "currentOrLast"` — unchanged from base.
- ✅ **Turn closes at settle**: `releaseHeldTurn(status)` in `settle()` when `runs.size === 0` (`src/delegation-watcher.mjs:414-419`).
- ✅ **C1 handover**: Host `turn.open` → `resumeMainRun()` + `held=false` (`src/delegation-watcher.mjs:260-263, 240-243`). Settle does not boundary into parent's live turn.
- ✅ **57 base tests green**: 61/61 (57 base + 4 new).
- ✅ **Constraints**: No sudo, no `/opt/bb` write, no pi-subagents changes, no `dist/server.js`, no new deps, `node --test` explicit paths, TDD (RED 7 → GREEN 61).
- ✅ **Injections survive re-bundle**: Markers are string literals (`pi-delegation-defs v3`, `pi-delegation-observe-v2`, etc.), minified names captured structurally.

### Strengths

1. **State machine is correct and minimal.** Three booleans (`turnOpen`, `held`, `emittingSelf`) with clean transitions. `send()` → `observeDelta()` self-consistency means the watcher's own deltas update internal state without separate bookkeeping. Every path I traced (hold, resume, C1 handover, re-hold after follow-up, orphan release, dispose) produces the correct state.

2. **`observeHostDeltas` as a transforming tap is the right abstraction.** The watcher sees every host batch, drops boundaries it holds, and returns the batch to forward. The patch assigns the return value back (`t=__piDelegationObserveDeltas(e,t,...)`), so the transport sends the modified batch. Clean one-way data flow.

3. **`hostTurnOpen: true` in `watcherFor()`** solves the registration-inside-spawning-tool-call problem elegantly. The watcher is born knowing it's inside a host turn, so it never opens a premature background turn or sends premature mainRun idle.

4. **`emittingSelf` guard** prevents the re-observation loop: watcher sends `turn.mainRun idle` → tap re-enters `observeHostDeltas` → `emittingSelf=true` → returns deltas unchanged. No infinite recursion, no double-state-update.

5. **Test coverage is thorough.** 23 watcher tests cover: background turn open+hold, quiet child, C1 handover, re-hold after follow-up boundary, boundary-without-seen-open, hostTurnOpen wiring, run-dir removal with turn release, passthrough when no run is live, plus all pre-existing regression tests (terminal, ENOENT, crash, parallel, dispose, partial line, byte cursor, progress, host wiring, M1).

6. **Stale-defs guard** (`assertNoStaleDefs`) prevents silent double-inlining on re-patch. The error message tells the user exactly what to do ("restore pristine dist/host.js and re-run the patch").

7. **`unregister` releases the held turn** — improvement over base code which silently detached. Prevents orphan holds leaving the thread "running" with nothing to render.

### Issues

#### Critical
None.

#### Important
None.

#### Minor

1. **`unregister` always releases with `"completed"` regardless of run outcome** (`src/delegation-watcher.mjs:544`). When a run dir vanishes (pi-subagents retention), the delegation card was never closed with a summary — it stays `pending` in the assembler while the turn boundary marks it `interrupted`. This is a pre-existing limitation (base code also detached quietly) and the turn release is a net improvement, but the delegation card UX is degraded. **Ceiling, not defect** — phase-2 recovery work.

2. **`observeHostDeltas` boundary handler does not call `observeDelta` for the dropped boundary** (`src/delegation-watcher.mjs:280-285`). Instead it manually sets `turnOpen = true`. This is correct by design (the boundary must not close the turn), but the divergence between "observed via `observeDelta`" and "manually set" is a subtle asymmetry. A future maintainer could miss that `held` is NOT reset here (it's set by `holdMainRun` → `send` → `observeDelta(turn.mainRun)`). The code works, but a one-line comment like `// deliberate: do not call observeDelta — the boundary must not close the turn` would help. **Polish, not defect.**

3. **Delegation card stays `pending` if run dir vanishes before completion events are read** (same root cause as #1). The turn is released but the delegation `item.close` is never emitted. The assembler renders the turn's items as `interrupted`. Bounded by session lifetime (`session.ended` / `closeThreadSession` dispose the watcher). **Documented ceiling.**

### Assessment

**Task quality: Approved.**

The implementation correctly replaces bounded-busy with the claude-code holdTurnForBackgroundWork pattern. The turn state machine is sound — I traced all critical paths (hold, resume, C1 handover, re-hold, orphan release, dispose, emittingSelf guard) and all produce correct state transitions. The transforming tap pattern (`observeHostDeltas` returns the modified batch, the patch assigns it back) is clean and well-tested. All three concerns from the task (turn.mainRun exclusivity, duplicated boundary, orphan hold) are either architecturally enforced or documented ceilings matching claude-code's own behavior. 61/61 tests green, live-verified with running-in-idle + input dispatch + completion cycle. No blockers.