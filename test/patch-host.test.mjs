import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { patchHost, ANCHORS, PATCH_MARKER, DEFS_MARKER } from "../scripts/patch-host.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const realHost = readFileSync(join(repoRoot, "dist/host.js"), "utf8");
// Synthetic pristine base. Once dist/host.js carries the Task 3 patch (and an
// esbuild re-bundle of it), the pristine translator cannot be recovered
// textually, so the unit tests patch a frozen pristine copy of the translator
// switch (captured from the re-bundled host before Task 3, minified names
// included — the patcher captures them structurally, never hardcodes them).
const pristineTranslator = readFileSync(
  join(repoRoot, "test/fixtures/pristine-translator.txt"),
  "utf8",
);
const baseHost = `var __prelude=0;\n${pristineTranslator}\nexport{};\n`;
const watcherStub = "function createDelegationWatcher() { return null; }\n";
const realShapes = readFileSync(join(repoRoot, "src/delegation-shapes.mjs"), "utf8");

function blockBetween(source, startAnchor, endAnchor) {
  const i = source.indexOf(startAnchor);
  const j = source.indexOf(endAnchor, i);
  assert.ok(i >= 0 && j > i, `block not found: ${startAnchor}`);
  return source.slice(i, j);
}

test("anchors are unique in the real dist/host.js (patched or pristine)", () => {
  for (const anchor of Object.values(ANCHORS)) {
    assert.equal(
      realHost.split(anchor).length - 1,
      1,
      `anchor not unique in dist/host.js: ${anchor}`,
    );
  }
});

test("patchHost keeps both anchors and adds the marker + watcher source", () => {
  const patched = patchHost(baseHost, watcherStub);
  assert.ok(patched.includes(PATCH_MARKER), "marker missing");
  for (const anchor of Object.values(ANCHORS)) {
    assert.equal(patched.split(anchor).length - 1, 1, `anchor lost: ${anchor}`);
  }
  assert.ok(patched.includes("createDelegationWatcher"), "watcher source not inlined");
});

test("patchHost is idempotent", () => {
  const patched = patchHost(baseHost, watcherStub);
  assert.equal(patchHost(patched, watcherStub), patched);
});

test("patchHost is idempotent without a watcher module", () => {
  const patched = patchHost(baseHost, "");
  assert.ok(patched.includes(PATCH_MARKER));
  assert.equal(patchHost(patched, ""), patched);
});

test("patchHost throws /anchor drift/ when an anchor is missing or duplicated", () => {
  assert.throws(
    () => patchHost(baseHost.split(ANCHORS.start).join("/*gone*/"), watcherStub),
    /anchor drift/,
  );
  assert.throws(
    () => patchHost(`${baseHost}\n// ${ANCHORS.end}`, watcherStub),
    /anchor drift/,
  );
});

test("patchHost throws /anchor drift/ when start-block inner structure drifts", () => {
  // anchors stay unique, but the classifier call shape the capture relies on is gone
  const drifted = baseHost.replace(".data.args,$?.cwd),", ".data.args),");
  assert.throws(() => patchHost(drifted, watcherStub, realShapes), /anchor drift/);
});

// --- Task 3: delegation case-block edits ---------------------------------

test("start block opens a delegation shape for subagent", () => {
  const patched = patchHost(baseHost, watcherStub, realShapes);
  const startBlock = blockBetween(patched, ANCHORS.start, ANCHORS.end);
  assert.ok(startBlock.includes('"subagent"'), "subagent guard missing in start block");
  assert.ok(
    startBlock.includes("delegationShapeFromArgs("),
    "delegationShapeFromArgs call missing in start block",
  );
  // the override must land before the registry store + item.open return
  assert.ok(
    startBlock.indexOf("delegationShapeFromArgs(") < startBlock.indexOf(";return "),
    "delegation override must run before the block's return",
  );
});

test("end block binds the run: foreground summary, background register", () => {
  const patched = patchHost(baseHost, watcherStub, realShapes);
  const endBlock = blockBetween(patched, ANCHORS.end, 'case"tool_execution_update"');
  assert.ok(endBlock.includes('"subagent"'), "subagent guard missing in end block");
  assert.ok(endBlock.includes("runBindingFromResult("), "runBindingFromResult call missing");
  assert.ok(endBlock.includes("__piDelegationRegister("), "__piDelegationRegister call missing");
  assert.ok(endBlock.includes("summaryFromResult("), "summaryFromResult call missing");
  // mode is decided by the stored shape's background flag, not receipt text
  assert.ok(/\.background\)/.test(endBlock) || endBlock.includes(".background{"),
    "background flag of the open shape must drive the mode branch");
});

test("definitions are inlined top-level with exports stripped", () => {
  const patched = patchHost(baseHost, watcherStub, realShapes);
  assert.ok(patched.includes(DEFS_MARKER), "defs marker missing");
  assert.ok(patched.includes("function delegationShapeFromArgs("), "shapes not inlined");
  assert.ok(!patched.includes("export function delegationShapeFromArgs"), "export not stripped");
  assert.ok(patched.includes("function runBindingFromResult("), "runBindingFromResult not inlined");
  assert.ok(patched.includes("function summaryFromResult("), "summaryFromResult not inlined");
});

test("case edits are applied exactly once (subagent sentinel)", () => {
  const once = patchHost(baseHost, watcherStub, realShapes);
  const twice = patchHost(once, watcherStub, realShapes);
  assert.equal(twice, once, "patchHost is not idempotent with shapes");
  const startBlock = blockBetween(once, ANCHORS.start, ANCHORS.end);
  assert.equal(startBlock.split('"subagent"').length - 1, 1, "start guard duplicated");
});

test("the real watcher module defines the register stub and gets inlined", () => {
  const realWatcher = readFileSync(join(repoRoot, "src/delegation-watcher.mjs"), "utf8");
  const patched = patchHost(baseHost, realWatcher, realShapes);
  assert.ok(patched.includes("function __piDelegationRegister("), "register stub not inlined");
  assert.ok(!patched.includes("export function __piDelegationRegister"), "export not stripped");
});

test("real dist/host.js is patched or patchable, and the result is idempotent", () => {
  const out = patchHost(realHost, watcherStub, realShapes);
  assert.ok(out.includes('"subagent"'), "case edits not present/applied on the real host");
  assert.ok(out.includes(DEFS_MARKER), "defs marker missing on the real host");
  assert.equal(patchHost(out, watcherStub, realShapes), out);
});

test("CLI --check exits 0 on the patched real host", async () => {
  // sanity: after `node scripts/patch-host.mjs` the check mode must stay green
  const { spawnSync } = await import("node:child_process");
  const res = spawnSync(process.execPath, [join(repoRoot, "scripts/patch-host.mjs"), "--check"], {
    encoding: "utf8",
  });
  assert.equal(res.status, 0, res.stderr || res.stdout);
});
