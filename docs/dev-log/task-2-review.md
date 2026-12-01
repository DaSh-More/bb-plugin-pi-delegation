Now I have all the evidence to write the review. Let me compose it.

## Review

### Spec Compliance

- ✅ `src/delegation-shapes.mjs` — all 4 functions implemented: `delegationShapeFromArgs`, `runBindingFromResult`, `summaryFromResult`, `summaryFromRun`. Pure, no imports. Label fallback at word boundary with `…`, summary capped at 2000. `background: args.async !== false` matches brief ("отсутствие async → background true").
- ✅ `scripts/patch-host.mjs` — `patchHost(source, watcherSource)` exported + CLI with `--check`. Anchors are `case"tool_execution_start":{let` and `case"tool_execution_end":{let` per ruling controller (short forms `case"tool_execution_start":` have 3+ occurrences — verified not used).
- ✅ Drift detection: `assertAnchors` at `scripts/patch-host.mjs:22-29` — count via `split().length - 1`, throws `Error("anchor drift: ...")` for count !== 1.
- ✅ Idempotency: `scripts/patch-host.mjs:35` — `source.includes(PATCH_MARKER)` returns source unchanged.
- ✅ Atomic write: `scripts/patch-host.mjs:71-73` — `tmp+rename`.
- ✅ Marker survives rebundle: `globalThis.__piDelegationPatch="pi-delegation-patch v1"` confirmed present in `dist/host.js:528` after esbuild re-bundle (IIFE wrapper and comment stripped, side-effect preserved).
- ✅ Tests: `test/delegation-shapes.test.mjs` (10 tests), `test/patch-host.test.mjs` (6 tests) — 16/16 pass.
- ✅ Watcher inlining: `scripts/patch-host.mjs:43-45` — inlines when `watcherSource` truthy, skipped when empty.
- ✅ No new dependencies: `package.json:31` — `"dependencies": {}`. Only `node:*` builtins imported.
- ✅ No sudo, no writes to /opt/bb, no changes to pi-subagents.
- ✅ Provider behavior unchanged: `patchHost` only appends marker at end of file; no case-block edits (Task 3 scope).
- ✅ `--check` mode: `scripts/patch-host.mjs:57-60` — drift check only, exit 1 on drift via thrown Error caught at line 77-80.

- ⚠️ Cannot verify from diff: that `bb plugin install` + `--check` post-rebundle actually succeeded (report claims it did; no reason to doubt given the marker is present in the committed dist/host.js).

**Marker deviation from plan:** Plan specified `/* pi-delegation-patch v1 */` comment as marker. Implementation adds `globalThis.__piDelegationPatch="pi-delegation-patch v1"` inside an IIFE, with the comment included alongside. The report documents that the comment-only marker was stripped by esbuild during rebundle. The `globalThis` assignment survives because it's a side-effect. This is a **justified deviation** — the plan's intent is a "детектируемый маркер", and the string "pi-delegation-patch v1" is detectable in both pre-rebundle (comment + IIFE) and post-rebundle (globalThis only) states. The idempotency check `source.includes(PATCH_MARKER)` works in both states.

### Strengths

1. **Clean separation of concerns.** `delegation-shapes.mjs` is pure functions with zero imports — ready for inline injection into the bundle. `patch-host.mjs` handles I/O and drift detection separately.
2. **TDD discipline.** RED→GREEN evidence in the report; test for pristine base construction (commit `01e1c9b`) eliminates git dependency for test repeatability.
3. **Drift detection is actionable.** Error message names the anchor, the count, and the expected count — tells the operator exactly what to fix.
4. **Rebundle resilience discovered and handled.** The implementer found that esbuild strips dead code (comments, unused vars) and adapted the marker to be side-effectful. This is the kind of finding that saves hours of debugging later.
5. **Test coverage is thorough.** Tests cover: explicit label, label fallback at word boundary, short task verbatim, async/background matrix, run binding extraction, null/error paths, summary capping, anchor uniqueness on real dist, idempotency with and without watcher, drift for both 0 and >1 occurrences, CLI --check.

### Issues

#### Critical (Must Fix)
None.

#### Important (Should Fix)
None.

#### Minor (Nice to Have)

1. **`scripts/patch-host.mjs:58`** — `--check` reports "marker absent" but exits 0 when anchors are unique. A missing marker with valid anchors could indicate a partial patch or manual edit. Consider at minimum a `console.warn` to make this more visible. Not blocking — the brief explicitly scopes `--check` to drift only.

2. **`scripts/patch-host.mjs:35`** — Idempotency check `source.includes(PATCH_MARKER)` matches the marker string anywhere in the source. If the original bundle ever contained the literal string "pi-delegation-patch v1" (extremely unlikely), the function would falsely detect it as already patched. Not a current issue — verified the string is absent from the unpatched bundle.

3. **`test/patch-host.test.mjs:13-18`** — The `baseHost` construction must be updated if the patch format changes (e.g., different marker string or IIFE structure). The coupling is documented in the test comment, which is sufficient.

### Assessment

**Task quality: Approved**

**Reasoning:** Implementation matches the brief in all material respects. All four shapes functions, the patch infrastructure with drift detection and idempotency, the CLI with --check mode, and the test suite (16/16) are correctly implemented. The marker deviation from the plan (globalThis side-effect in addition to the comment) is well-justified by the esbuild rebundle behavior and preserves the plan's intent of a detectable marker. Code is clean, minimal, and well-tested.