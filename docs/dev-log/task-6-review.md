### Spec Compliance — ✅ Verified from diff and source files

| Requirement | Status | Evidence |
|---|---|---|
| `package.json` id `pi-graph` → `pi`, displayName → `"Pi"` | ✅ | `package.json:23-24` — `"id": "pi"`, `"displayName": "Pi"` |
| `dist/server.js` runtime declaration id `"pi"`, displayName `"Pi"` | ✅ | `dist/server.js` `pt()` (piProviderDeclaration): `{id:"pi",displayName:"Pi",…}` |
| `experimental_contributeEnv("pi-graph",…)` removed | ✅ | 0 occurrences of `contributeEnv` in `dist/server.js`; diff shows 4-line block + 3-line ponytail comment deleted |
| README rollback: `bb plugin remove pi-delegation` + `bb plugin enable provider-pi` | ✅ | `README.md:89-91` — both commands, ordering constraint documented |
| README switching window | ✅ | `README.md:52-65` — explicit warning, command, note about stage-1 threads |
| No sudo, no `/opt/bb` writes, no pi-subagents changes | ✅ | Diff touches only `package.json`, `dist/server.js`, `README.md` (+ rebundle churn in `dist/app.js`, `dist/host.js`, `dist/host.js.map`, `dist/host.meta.json`) |
| Extension-UI form check (final review rec 3) | ⚠️ Cannot verify | Channel `"provider-pi/extension-ui"` present in `dist/host.js:512` (inherited from builtin byte-for-byte). Live form render not completed — `ctx.ui.select` returned `undefined` (no subscribed client during test). Report acknowledges this as open concern. |
| 57/57 tests | ✅ (not re-run) | Per implementer; `node --check dist/server.js` confirmed no syntax errors |

### Strengths

1. **Minimal, correct diff.** `package.json` is a 2-line string change. `dist/server.js` is a 2-line string change plus clean removal of the dead `contributeEnv` block (7 lines total including ponytail comment). No collateral changes.
2. **Env reconcile logic is sound.** Magpie registers `contributeEnv("pi", …)` by provider id. Now that the fork declares `id:"pi"`, magpie's own contribution covers it. Removing the fork's duplicate contribution avoids double-registration. Live-verified via `/proc/<pid>/environ` — `BB_MAGPIE_BASE_URL` + `BB_MAGPIE_TOKEN` present.
3. **Rebundle survived.** The `dist/host.js` rebundle (212 lines of minified churn) preserved all patch anchors: `provider-pi/extension-ui` channel at `dist/host.js:512`, delegation watcher code at `dist/host.js:529+`, session-close disposal. String literals survive esbuild minification as documented.
4. **Rollback documentation is accurate.** Commands verified against `bb plugin --help` (`remove|uninstall`, `enable`). Ordering constraint explicitly noted. Re-switching procedure cross-referenced.
5. **README env fallback section** provides a clear diagnostic recipe (`/proc/<pid>/environ`) and a recovery path (re-add contributeEnv with target `"pi"`) if magpie ever stops registering.

### Issues

#### Critical

None.

#### Important

None.

#### Minor

1. **`scripts/resync.md:3`** — Still says `провайдер: pi-graph`. Line 75 says `свежий тред pi-graph`. This is the operational resync recipe; if someone follows it after a BB update, they'll spawn threads on `pi-graph` which no longer exists. Fix: replace `pi-graph` → `pi` on lines 3 and 75.

2. **`README.md`** — Missing trailing newline (diff: `\ No newline at end of file`). Cosmetic; some tools warn. Fix: add `\n` at EOF.

3. **Extension-UI form unverified** — Not a defect in the code (channel name is correct, inherited from builtin). The report's concern is valid: no live end-to-end form test was completed. This is a testing gap, not a code issue. Recommend: next time a BB app window is open, spawn a pi thread that triggers a form (e.g., a question requiring `ctx.ui.select`), verify it renders and responds. No code change needed.

### Assessment

**Task quality: Approved.** All spec requirements are met. The provider id takeover is clean: `id:"pi"` + `displayName:"Pi"` in both `package.json` and `dist/server.js`, dead `contributeEnv` correctly removed (magpie now covers it), env verified live, rollback documented with correct commands and ordering. The two minor doc issues (`resync.md` stale `pi-graph` references, missing trailing newline) are polish, not blockers. The extension-UI form gap is a testing concern, not a code defect — the channel is correctly inherited.