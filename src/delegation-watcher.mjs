// Host-side delegation watcher for the pi delegation bridge.
// Inlined into dist/host.js by scripts/patch-host.mjs — keep this module
// dependency-free (no imports) so the inlined copy stays self-contained.
// Task 3: registration stub only — background delegations stay open but get
// no live updates yet. Task 4 replaces the body with the real watcher
// (fs.watch + polling over pi-subagents run dirs, child-event translation,
// completion close).

export function __piDelegationRegister(binding, toolCallId, caseVersion) {
  // ponytail: stub appends to an unbounded global array until Task 4 owns the
  // lifecycle; the side effect also keeps esbuild from inlining this
  // (referenced but otherwise empty) function away on re-bundle.
  const registrations = (globalThis.__piDelegationRegistrations ??= []);
  registrations.push({
    runId: binding && binding.runId,
    asyncDir: binding && binding.asyncDir,
    mode: binding && binding.mode,
    toolCallId,
    caseVersion,
    registeredAt: Date.now(),
  });
}
