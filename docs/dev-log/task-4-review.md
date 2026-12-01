I don't have a write tool available, so I'll return the full review as my final message (the runtime will persist it per the acceptance contract).

---

## Task 4 Review: Watcher и живые шаги ребёнка

### Spec Compliance

| Requirement | Status | Evidence |
|---|---|---|
| fs.watch + polling fallback | ✅ | `src/delegation-watcher.mjs:418-432` — `fs.watch(run.asyncDir, ...)` + `setInterval(tick, pollIntervalMs)`, watcher error handler falls back to polling |
| Byte cursor events.jsonl (whole lines, skip broken) | ✅ | `readNewEvents` at `:62-90` — `lastIndexOf("\n")` for whole-line boundary, `Buffer.byteLength` for correct UTF-8 offset advance, `try { JSON.parse } catch` per line |
| child key.providerItemId = `<runId>:<childCallId>` | ✅ | `childKey` at `:257`, tested `"run-a:call_1"` in test line ~91 |
| key.parentRef = callId | ✅ | `childKey` at `:257` uses `run.callId`, tested in `"child tool events open and close"` |
| attach: "currentOrLast" | ✅ | `openChild` at `:275`, asserted in test line ~92 |
| Delegation completed with summaryFromRun | ✅ | `appendRunClose` at `:345` calls `summaryFromRun(runStatus, readOutputTail(...))`; `summaryFromRun` present in dist/host.js:529 with keepNames annotation |
| Thread-scoped progress/completed | ✅ | `progressDelta` at `:296` — `key: { providerItemId: run.callId }` (no parentRef → thread-scoped); delegation close at `:348` same key shape |
| Texts/thinking NOT streamed | ✅ | `tick` switch at `:382-395` — only `tool_execution_start/end` and `subagent.run.completed`; `default: break` with comment; test "texts/thinking are ignored" asserts 0 `item.textDelta` |
| ENOENT tolerance | ✅ | `readNewEvents` try/catch on stat/read (`:66-85`), `readJsonFile` try/catch (`:93-97`), `watchRun` try/catch on `fs.watch` (`:420-431`); test "missing run dir is tolerated" |
| Cleanup on thread/stop + session shutdown | ✅ | `__piDelegationObserveDeltas` at `:483-489` — `session.ended` → `__piDelegationDisposeThread`; test "host wiring: session.ended disposes" |
| Lifecycle globalThis.__piDelegationRegistrations | ✅ | Map at `:455`, cleanup in `forgetRegistration` `:327-329`, called from `settle` and `unregister`; test asserts registration tracked + removed |
| Management narrowing (args.action → generic tool) | ✅ | `delegationIsManagementCall` at `delegation-shapes.mjs:29` — `args.action !== undefined`; start injection guards with `!delegationIsManagementCall(...)`; 2 unit tests + eval test |
| Structural capture (no hardcoded minified names) | ✅ | `START_CAPTURE`, `CLASSIFY_CALL`, `END_CAPTURE_*`, `SEND_DELTAS_CAPTURE` all use `[\w$]+` patterns; `captureSeams` extracts classify/sendDeltas names; wiring `__piDelegationSetHost({sendThreadDeltas:${seams.sendDeltas},classify:${seams.classify}})` |
| Anchors `case"tool_execution_start":{let` / `case"tool_execution_end":{let` | ✅ | `ANCHORS` at `patch-host.mjs:19-22`; `assertAnchors` verifies uniqueness; drift detection on structure change |
| Injected code referenced (survives esbuild tree-shaking) | ✅ | Definitions are top-level declarations (not IIFE), called from case blocks; keepNames annotations in dist confirm all functions survive (summaryFromRun, createDelegationWatcher, etc.) |
| dist/server.js NOT touched | ✅ | `patch-host.mjs` only reads/writes `dist/host.js`; watchdog_diff shows no working-tree changes |
| No changes in pi-subagents | ✅ | `src/` only references pi-subagents in comments; no code imports or modifications |
| No new dependencies | ✅ | Only `node:fs` (via `process.getBuiltinModule`) and internal `./delegation-shapes.mjs` |
| Workflow-parallel = phase 2 (spec non-goal) | ✅ | Spec non-goal: "Nested children workflow-скриптов — фаза 2"; report documents this; v1 covers single-run multi-step (9 steps in thr_cf5jmntujj) + parallel runs with different callId/runId (unit test) |
| Bounded busy: background run does NOT hold thread busy in quiet gap | ✅ | `closeQuietTurn` at `:196-203` closes synthetic turn after `turnQuietMs`; integration test thr_q4nx8sisym shows queued user message starts at t+49s while child sleeps (turns 4→5); unit test "quiet child releases the synthetic turn" |

### Strengths

1. **Byte cursor correctness** — `readNewEvents` (`delegation-watcher.mjs:62-90`) uses `Buffer.byteLength(chunk.slice(0, lastNewline + 1), "utf8")` for the offset advance, correctly handling multi-byte UTF-8. Partial trailing lines wait for the next tick. Broken JSON lines are skipped without losing the stream.

2. **Bounded busy pattern** — The synthetic turn lifecycle is well-designed: `openSyntheticTurn` on child activity, `closeQuietTurn` after `turnQuietMs` silence, `scheduleSyntheticTurn` via `queueMicrotask` to avoid overtaking the host boundary. The `suppressSyntheticTurn` flag prevents re-open loops. All timers are `.unref()`'d.

3. **Structural capture in patch-host.mjs** — All minified name extraction uses regex captures (`[\w$]+`), never hardcoded. The `SEND_DELTAS_CAPTURE` regex structurally matches the transport function shape. Drift detection throws loudly on structure change.

4. **Clean module separation** — `delegation-shapes.mjs` (pure helpers, no imports), `delegation-watcher.mjs` (only imports shapes), `patch-host.mjs` (orchestration). The `inlineModule` function correctly strips `import`/`export` for bundle inlining.

5. **Comprehensive test coverage** — 49 tests total: 14 watcher (cursor, terminal, parallel, quiet window, host wiring, partial lines, ENOENT), 23 patch-host (anchors, idempotency, drift, eval-based injection behavior, management narrowing, transport tap), 12 shapes. Tests use real pi-subagents run-dir layout fixtures.

6. **Lifecycle hygiene** — `settle` cleans up timer, watcher, registration, and (when last run) quiet/progress timers. `dispose` cascades to all runs. `session.ended` in the transport tap disposes thread watchers. `globalThis.__piDelegationRegistrations` tracked and cleaned.

7. **TDD discipline** — Report shows RED→GREEN evidence for each feature, with specific iteration notes (unregister test fix, synthetic turn behavior change, bounded busy implementation).

### Issues

#### Minor

1. **Broad `catch` in `tick`** (`src/delegation-watcher.mjs:402`) — The outer `try { ... } catch { return; }` catches all exceptions, including programming errors (TypeError, etc.), not just IO errors. The inner functions (`readNewEvents`, `readJsonFile`) already catch their own IO errors, so this outer catch would only fire on bugs in the event processing logic. A bug in `openChild`/`closeChild` would silently retry every poll interval until dispose.
   - **Why minor**: Intentional defensive coding (comment: "transient run-dir IO: retry on the next tick"), poll interval limits frequency, session cleanup eventually disposes. No practical impact observed.
   - **Fix (if desired)**: `catch (err) { if (err?.code && /^(ENOENT|EACCES|EBUSY)$/.test(err.code)) return; throw err; }` — or log the error before returning.

2. **`delegationStatusOf` binary mapping** (`src/delegation-watcher.mjs:152-154`) — Maps all non-"complete" states to "failed". The spec says "stopped/failed → соответствующий статус ошибки", which could imply distinct statuses. However, the BB delta protocol likely only supports "completed"/"failed", making this an acceptable simplification.
   - **Why minor**: Matches the protocol's binary model. No evidence of a "stopped" status in the BB assembler.

### Assessment

**Task quality: Approved.** Implementation faithfully follows the spec and the sanctioned rulings. The bounded busy pattern correctly ensures background runs never hold the thread busy (verified by integration test). The byte cursor, lifecycle cleanup, structural capture, and rebundle survival are all correctly implemented and well-tested. The two minor findings are intentional design choices with no practical impact. No blockers.