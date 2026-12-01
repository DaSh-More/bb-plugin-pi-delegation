Now I have all the evidence I need. Let me compose the review.

## Review

### Spec Compliance

**✅ Foreground delegation card with summary** — Spec §2 ("Привязка к run"): *"Foreground (async: false): watcher не создаётся; делегация закрывается здесь же с summary из результата"*. Q6 decision: *"вариант (б) — добавить для foreground завершённую карточку делегации (без live-шагов)"*.

The implementer's deviation from brief step 2 ("binding null → обычный close") is **correct and spec-mandated**: foreground receipts from pi-subagents 0.90 lack `details.asyncDir`, so `runBindingFromResult` is always null for foreground. Brief step 2 taken literally would eliminate foreground summary cards, contradicting spec §2 and Q6. Spec is the stated authority; implementer chose correctly. Verified in dist/host.js end-block: `else O.data.isError||(ue={...ue,summary:nW(O.data.result)})` — foreground non-error gets summary.

**✅ Background: open delegation + register watcher stub** — Spec §2: *"Async: зарегистрировать watcher"*. dist/host.js end-block: `if(ue.background){let Ug=tW(O.data.result);if(Ug)return rW(Ug,O.data.toolCallId,"pi-delegation-case-v2"),[]}`. Binding gates registration; with binding → `return[]` (no close, delegation stays open). Verified by integration: async thr_e33dgaus8p shows open delegation, no close event.

**✅ Error launch → plain close, no orphan, no watcher** — Spec §2: *"Если details нет (ошибка запуска) — делегация закрывается как обычный вызов"*. dist/host.js: background + binding null → fall-through to normal close; foreground + isError → fall-through (no summary). Verified by integration: error launch → `item/delegation/completed` with status failed, no watcher.

**✅ Start block: subagent → delegation shape** — Spec §2: *"если toolName === 'subagent' → shape {type:'delegation',...}"*. dist/host.js start-block: `O.data.toolName==="subagent"&&(M=Q5(O.data.toolCallId,O.data.args))` before registry store `w(b(T,O.data.toolCallId),{shape:M,...})`. Shape override before `item.open` ✓.

**✅ Mode from open shape's background flag, not receipt text** — Brief step 2: *"режим определяется по флагу background уже открытого shape"*. dist/host.js: `if(ue.background)` reads from stored shape, not receipt. ✓

**✅ dist/server.js untouched** — Verified: no changes to server.js in diff stat.

**✅ No changes in pi-subagents** — Only bb-plugin-pi-delegation files changed.

**⚠️ Management-action subagent calls (action:"guide"/"list") open delegation cards** — Spec says `toolName === "subagent"` without excluding management actions. Brief also doesn't exclude them. Implementer correctly followed spec. The result: management calls get a delegation card that immediately closes (binding null, background true by default since `args.async` is undefined → `!== false` → true). Semantically noisy but not a spec violation. Implementer flagged it as a concern for Task 4/phase 2. **Plan-mandated defect** (spec is under-specified here).

### Strengths

1. **Structural regex capture of minified names** (`scripts/patch-host.mjs:36-40`) — never hardcodes esbuild-generated names; fails loudly on drift instead of silently producing broken code.
2. **String-literal sentinels** (`"subagent"`, `"pi-delegation-case-v2"`) survive esbuild minification (keepNames renames identifiers but preserves string literals). Verified in re-bundled dist/host.js.
3. **Eval-based behavior tests** (`test/patch-host.test.mjs:187-240`) — extract the actual injected code from the patched source and run it against real payload fixtures (foreground success, async success, launch error, non-subagent). This tests the real generated code, not just string presence.
4. **DEFS_MARKER separated from PATCH_MARKER** (`scripts/patch-host.mjs:22-23`) — handles the transition case where a Task 2 host has the patch marker but no definitions inlined.
5. **Version drift detection** (`scripts/patch-host.mjs:72-78`) — old case edits without current version literal throw loudly instead of silently staying stale.
6. **Idempotency** — verified on both synthetic base and real re-bundled host. Sentinel-based (`"subagent"` presence) for case edits; marker-based for definitions.
7. **TDD discipline** — two RED→GREEN cycles documented with exact test counts.

### Issues

#### Important

1. **`summaryFromRun` tree-shaken from re-bundled dist/host.js** — `scripts/patch-host.mjs:90` inlines `src/delegation-shapes.mjs` which exports `summaryFromRun`, but since no case-block code calls it, esbuild removes it. Report acknowledges this ("вернётся в Task 4"). **Impact**: Task 4 will need to either call `summaryFromRun` from the watcher (which restores it) or re-inline it. Not a blocker for Task 3 (watcher stub doesn't need it), but Task 4 must account for this. `scripts/patch-host.mjs:90`, `dist/host.js:528` (absent).

2. **Management-action subagent calls produce spurious delegation cards** — `scripts/patch-host.mjs:60` checks only `toolName==="subagent"` without filtering on `args.task`/`args.agent` or `details.mode`. Every `guide`/`list`/`status` management call opens and immediately closes a delegation card. Integration log shows `seq:35-36` (action:"guide" → delegation/completed). Not a spec violation (spec doesn't exclude them), but semantically noisy. **Fix**: narrow classification in Task 4 or phase 2 by checking `details.mode !== "management"` or presence of `args.task`. `scripts/patch-host.mjs:60`, `dist/host.js:125` (start block), `dist/host.js:527` (end block).

#### Minor

3. **`__piDelegationRegistrations` global array is unbounded** — `src/delegation-watcher.mjs:14` pushes to a global array with no cleanup. The `ponytail:` comment acknowledges this. Task 4 must own the lifecycle. Not a risk for Task 3 (stub only called in integration tests with ≤3 entries). `src/delegation-watcher.mjs:14`.

4. **`pristine-translator.txt` is a frozen snapshot** — `test/fixtures/pristine-translator.txt` captures the translator switch from a specific re-bundle. If BB updates and the translator structure changes, this fixture becomes stale. The real-host test (`test/patch-host.test.mjs:134-138`) catches this (it patches the actual dist/host.js), but the fixture-based tests would silently pass against outdated structure. Mitigation: the real-host test + `--check` CLI mode catch actual drift. `test/fixtures/pristine-translator.txt:1`.

### Assessment

**Task quality: Approved.** The implementation correctly follows the spec (authority over brief where they conflict), produces working foreground/async/error-launch behavior verified by both unit tests (28/28) and live integration, and handles re-bundle survival with proper drift detection. The two Important findings are documented concerns (summaryFromRun tree-shaking is expected and self-healing in Task 4; management-action noise is a spec gap flagged for future narrowing), not blockers.