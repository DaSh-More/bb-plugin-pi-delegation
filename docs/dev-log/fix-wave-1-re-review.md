I have all the evidence. Here is the complete re-review report:

---

## Fix Wave 1 Re-Review Report

**Base:** `014624f` → **Head:** `6ac919e`
**Reviewer:** read-only inspection of source, tests, diff, and minified dist

---

### Finding Verdicts

#### C1 (CRITICAL) — stale synthetic-turn ownership: **ADDRESSED**

**Evidence:**

- `src/delegation-watcher.mjs:243-248` — `observeDelta` `turn.open` branch now clears ownership:
  ```js
  if (delta.kind === "turn.open") {
    turnOpen = true;
    for (const run of runs.values()) run.syntheticTurn = false;
    clearQuietWindow();
    return;
  }
  ```
  Exact match with the prescribed fix.

- **Ordering safety verified:** `openSyntheticTurn()` (line ~196) calls `send({kind:"turn.open"})` first → triggers `observeDelta` → clears flags → *then* re-sets `run.syntheticTurn = true` and `touchQuietWindow()`. The watcher's own synthetic turn is not broken by the reset.

- **Downstream guards now correct:**
  - `closeQuietTurn` (line ~211): `some(run.syntheticTurn)` → false after host turn.open → returns early, no boundary emitted.
  - `settle` (line ~365): `run.syntheticTurn && turnOpen && runs.size === 0` → false after host turn.open → no boundary emitted.

- **Regression tests** (`test/delegation-watcher.test.mjs`):
  1. *"the quiet window never closes a host turn opened after the synthetic turn"* — register → synthetic turn opened → `observeHostDeltas([{kind:"turn.open"}])` → wait 150ms (>>40ms quiet window) → asserts `turn.boundary` is `[]` → child `item.close` flows through host turn without reopening synthetic.
  2. *"settling a run after the host opened a turn leaves that turn open"* — synthetic turn → host `turn.open` → run completes → asserts delegation close is `"completed"` and `turn.boundary` is `[]`.

- **Minified dist verified** (`dist/host.js:531`): `d=!0;for(let U of u.values())U.syntheticTurn=!1;I();return` inside `observeDelta` (minified `E`). Structural match.

The defect (background child's quiet-close/settle closing parent's active host turn) no longer exists.

---

#### M1 (MINOR) — runnerCrashed overrides genuine completion: **ADDRESSED**

**Evidence:**

- `src/delegation-watcher.mjs:441`:
  ```js
  // The crash proof covers a status that still claims live; it must never
  // overrule a completion event that already landed ...
  if (terminal === undefined && runnerCrashed(fs, run)) terminal = "failed";
  ```
  Changed from `terminal !== "failed"` to `terminal === undefined`. Exact match.

- **Regression test:** *"a completed event is not overridden by a later-dead runner"* — writes `process-terminal.json` (exitCode 2) + `subagent.run.completed` event in the same tick → asserts delegation status stays `"completed"`.

- **Minified dist verified** (`dist/host.js:531`): `ee===void 0&&AW(l,P)&&(ee="failed")` inside `tick` (minified `xe`). Structural match.

The defect (flipping a landed `completed` to `failed`) no longer exists.

---

#### M3 (MINOR hygiene): **ADDRESSED**

**Evidence:**

- **Comment at `__piDelegationDisposeThread`** (`src/delegation-watcher.mjs:585-587`):
  ```js
  // The patch calls this with a second argument (the sentinel literal
  // "pi-delegation-session-close-v1") purely as an idempotency marker for the
  // regex that injects the call; JS ignores the extra argument by design.
  ```
  Present and accurate.

- **Cross-reference in `scripts/resync.md` section A** (lines 19-21 of the diff):
  ```
  # альтернатива при rebase без 01e1c9b в истории (и другие BB-версии):
  #   cp /opt/bb/resources/app.asar.unpacked/node_modules/bb-app/server/dist/builtin-plugins/provider-pi/dist/host.js dist/host.js
  #   (свежий builtin-бандл, читать из /opt/bb можно; section B описывает смену версии)
  ```
  Present. Points to `/opt/bb/...` pristine source as alternative when `01e1c9b` is not in history.

---

### New Breakage in the Fix Diff

**None.**

The fix is minimal and focused:
- `src/delegation-watcher.mjs`: +8 lines (3 code lines + explanatory comments). No other logic changed.
- `test/delegation-watcher.test.mjs`: +83 lines (3 self-contained regression tests using existing fixtures/helpers). No existing tests modified.
- `scripts/resync.md`: +3 lines (comment block). No procedural steps changed.
- `dist/*`: re-bundled artifacts. Structural changes in minified code match source fixes exactly. No hand-edits.
- `docs/superpowers/plans/2026-11-27-pi-delegation-bridge.md`: Task 6 plan amendment (benign — adds server.js env reconcile detail, fixes rollback command `remove` vs `delete`, adds extension-UI check note). Does not affect runtime.

No unintended side effects. `dist/server.js` untouched (as required). No pi-subagents changes.

---

### Out-of-Scope Observations

None.

---

### Verdict

**Fix round: All findings addressed, no new Critical/Important breakage.**

C1, M1, M3 — all ADDRESSED with exact prescribed fixes, regression tests covering the specific defect scenarios, and minified dist structurally verified.

---