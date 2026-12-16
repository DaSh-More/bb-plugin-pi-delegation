import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import * as patcher from "../scripts/patch-host.mjs";
import {
  delegationIsManagementCall,
  delegationShapeFromArgs,
  runBindingFromResult,
  summaryFromResult,
} from "../src/delegation-shapes.mjs";

const { patchHost, ANCHORS, PATCH_MARKER, DEFS_MARKER } = patcher;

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
// Synthetic delta transport with the same structure as the real
// sendThreadDeltas (minified names are captured structurally, never assumed).
const transportStub = `function sn(e,t){t.length!==0&&pi({jsonrpc:"2.0",method:m,params:{threadId:e,deltas:[...t]}})}\n`;
// closeThreadSession — the host's one choke point for dropping a thread's
// provider session (thread/stop either intent, thread/discard, replacement,
// graceful shutdown). Same structure as the real bundle.
const closeSessionStub = `async function cs(e){let t=v.get(e.threadId);if(t)return t;let n=sx.get(e.threadId);if(!n)return;n.closing=!0,hv(e.message),c.pending(n);return n.session.closeGracefully(A)}\n`;
const closeSessionHead = (fn, param, marker) =>
  `async function ${fn}(${param}){__piDelegationDisposeThread(${param}.threadId,"${marker}");`;
const baseHost = `var __prelude=0;\n${pristineTranslator}\n${transportStub}${closeSessionStub}export{};\n`;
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

test("the real watcher module is inlined without exports or imports", () => {
  const realWatcher = readFileSync(join(repoRoot, "src/delegation-watcher.mjs"), "utf8");
  const patched = patchHost(baseHost, realWatcher, realShapes);
  assert.ok(patched.includes("function __piDelegationRegister("), "register entry point not inlined");
  assert.ok(patched.includes("function createDelegationWatcher("), "watcher not inlined");
  assert.ok(!patched.includes("export function"), "export not stripped");
  assert.ok(!/^import /m.test(patched), "imports must be stripped (defs share the bundle scope)");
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

// --- Task 4: classification narrowing, transport tap, host wiring ----------

test("start injection: management actions keep the generic tool row", () => {
  const injection = startInjectionOf(patchHost(baseHost, watcherStub, realShapes));
  const managed = runStartInjection(injection, { action: "guide", id: "run-1", message: "keep going" });
  assert.deepEqual(managed, { type: "tool", tool: "subagent", args: { action: "guide", id: "run-1", message: "keep going" } });
});

test("start injection: a real launch opens a delegation shape", () => {
  const injection = startInjectionOf(patchHost(baseHost, watcherStub, realShapes));
  const launched = runStartInjection(injection, { task: "read five files", agent: "worker" });
  assert.deepEqual(launched, {
    type: "delegation",
    childRef: "call-1",
    label: "read five files",
    background: true,
  });
});

test("the delta transport is tapped once and the tap is idempotent", () => {
  const patched = patchHost(baseHost, watcherStub, realShapes);
  assert.equal(
    patched.split(patcher.OBSERVE_MARKER).length - 1,
    1,
    "transport must be tapped exactly once",
  );
  const tapped = patched.split("\n").find((line) => line.startsWith("function sn("));
  assert.ok(
    tapped.indexOf(patcher.OBSERVE_MARKER) < tapped.indexOf("t.length!==0"),
    "the tap must observe before the transport sends",
  );
  // The watcher returns the batch to forward (it holds a host turn boundary and
  // injects its own turn.mainRun deltas), so the tap assigns it back onto the
  // transport argument instead of calling it for its side effect.
  assert.ok(
    tapped.includes(`t=__piDelegationObserveDeltas(e,t,"${patcher.OBSERVE_MARKER}");`),
    "the tap must feed the watcher's returned batch to the transport",
  );
  assert.equal(patchHost(patched, watcherStub, realShapes), patched, "tap must be idempotent");
});

test("patchHost refuses a host carrying older inlined definitions", () => {
  const stale = patchHost(baseHost, watcherStub, realShapes).replace(
    patcher.DEFS_MARKER,
    "pi-delegation-defs v2",
  );
  assert.throws(() => patchHost(stale, watcherStub, realShapes), /restore pristine dist\/host\.js/);
});

test("host wiring hands the bundle's delta sender and classifier to the watcher", () => {
  const patched = patchHost(baseHost, watcherStub, realShapes);
  assert.ok(
    patched.includes("__piDelegationSetHost({sendThreadDeltas:sn,classify:nh});"),
    "host wiring statement missing or not using the captured minified names",
  );
});

test("patchHost tolerates a host without the delta transport (no wiring, no tap)", () => {
  const withoutTransport = baseHost.replace(transportStub, "");
  const patched = patchHost(withoutTransport, watcherStub, realShapes);
  assert.ok(!patched.includes(patcher.OBSERVE_MARKER), "unexpected transport tap");
  assert.ok(!patched.includes("__piDelegationSetHost({"), "unexpected host wiring");
});

test("closeThreadSession disposes the thread watcher once, before the session goes", () => {
  const patched = patchHost(baseHost, watcherStub, realShapes);
  assert.ok(
    patched.includes(closeSessionHead("cs", "e", patcher.SESSION_CLOSE_MARKER)),
    "watcher disposal missing from closeThreadSession (thread/stop, shutdown)",
  );
  assert.equal(
    patched.split(patcher.SESSION_CLOSE_MARKER).length - 1,
    1,
    "close-session disposal must be injected exactly once",
  );
});

test("patchHost throws /anchor drift/ when closeThreadSession is missing", () => {
  const withoutCloser = baseHost.replace(closeSessionStub, "");
  assert.throws(() => patchHost(withoutCloser, watcherStub, realShapes), /anchor drift/);
});

// --- Task 3 behavior: eval the injected end-block code on real payloads -----
// Realistic payloads captured from a live pi-subagents 0.90 session:
// foreground receipts carry details WITHOUT asyncDir (only async launches
// have one), launch errors carry isError + empty details.
const FG_RECEIPT = "Run fan-out: 1/64 used, 63 remaining\n42\nMission: m1 (completed)";
const fgSuccessEvent = {
  data: {
    toolName: "subagent",
    toolCallId: "call-fg",
    isError: false,
    result: {
      content: [{ type: "text", text: FG_RECEIPT }],
      details: {
        mode: "single",
        runId: "run-fg",
        timeoutMs: 1800000,
        results: [{ index: 0, agent: "worker", finalOutput: "42" }],
      },
    },
  },
};
const asyncReceiptEvent = {
  data: {
    toolName: "subagent",
    toolCallId: "call-bg",
    isError: false,
    result: {
      content: [{ type: "text", text: "Async: worker [run-bg]" }],
      details: {
        mode: "single",
        runId: "run-bg",
        asyncId: "run-bg",
        asyncDir: "/tmp/pi-subagents-uid-1000/async-subagent-runs/run-bg",
        results: [],
      },
    },
  },
};
const launchErrorEvent = {
  data: {
    toolName: "subagent",
    toolCallId: "call-err",
    isError: true,
    result: {
      content: [{ type: "text", text: "Unknown subagent model 'x'" }],
      isError: true,
      details: {},
    },
  },
};
const delegationShape = (background) => ({
  type: "delegation",
  childRef: "call-x",
  label: "\u0412\u0435\u0440\u043d\u0438 \u0447\u0438\u0441\u043b\u043e 42",
  background,
});

function endInjectionOf(patched) {
  const endBlock = blockBetween(patched, ANCHORS.end, 'case"tool_execution_update"');
  const m = endBlock.match(/if\(\w+\.data\.toolName==="subagent"&&/);
  assert.ok(m, "subagent injection not found in end block");
  let depth = 0;
  let i = endBlock.indexOf("{", m.index);
  for (; i < endBlock.length; i++) {
    if (endBlock[i] === "{") depth++;
    else if (endBlock[i] === "}" && --depth === 0) break;
  }
  assert.ok(depth === 0, "injection braces did not balance");
  return endBlock.slice(m.index, i + 1);
}

function runEndInjection(injection, event, shape) {
  const registered = [];
  const contextName = injection.match(/,\s*([\w$]+)\.threadId,/)?.[1];
  assert.ok(contextName, "register call must pass the translator context threadId");
  const fn = new Function(
    "A",
    "xe",
    "runBindingFromResult",
    "summaryFromResult",
    "__piDelegationRegister",
    contextName,
    `${injection}\nreturn { fallThrough: true, xe };`,
  );
  const out = fn(
    event,
    shape,
    runBindingFromResult,
    summaryFromResult,
    (binding, id, threadId, version) => {
      registered.push({ binding, toolCallId: id, threadId, version });
    },
    { threadId: "thr_test" },
  );
  return out instanceof Array ? { returned: out, registered } : { ...out, registered };
}

const fixtureInjection = () => endInjectionOf(patchHost(baseHost, watcherStub, realShapes));

function startInjectionOf(patched) {
  const startBlock = blockBetween(patched, ANCHORS.start, ANCHORS.end);
  const m = startBlock.match(/if\(\w+\.data\.toolName==="subagent"&&/);
  assert.ok(m, "subagent injection not found in start block");
  const stop = startBlock.indexOf(";return ", m.index);
  assert.ok(stop > m.index, "start injection must end before the block's return");
  return startBlock.slice(m.index, stop + 1);
}

function runStartInjection(injection, args) {
  const fn = new Function(
    "A",
    "z",
    "delegationShapeFromArgs",
    "delegationIsManagementCall",
    `${injection}\nreturn z;`,
  );
  const untouched = { type: "tool", tool: "subagent", args };
  return fn(
    { data: { toolName: "subagent", toolCallId: "call-1", args } },
    untouched,
    delegationShapeFromArgs,
    delegationIsManagementCall,
  );
}

test("end injection: foreground success closes with summary (no binding required)", () => {
  const r = runEndInjection(fixtureInjection(), fgSuccessEvent, delegationShape(false));
  assert.equal(r.fallThrough, true, "foreground must fall through to the normal close");
  assert.equal(r.registered.length, 0, "foreground must not register a watcher");
  assert.ok(
    typeof r.xe.summary === "string" && r.xe.summary.includes("42"),
    `foreground summary must carry the child result, got: ${JSON.stringify(r.xe.summary)}`,
  );
});

test("end injection: background success registers the watcher and stays open", () => {
  const r = runEndInjection(fixtureInjection(), asyncReceiptEvent, delegationShape(true));
  assert.deepEqual(r.returned, [], "background must emit no close delta (delegation stays open)");
  assert.equal(r.registered.length, 1);
  const { shape: registeredShape, ...registeredBinding } = r.registered[0].binding;
  assert.deepEqual(
    registeredBinding,
    runBindingFromResult(asyncReceiptEvent.data.result),
    "register must receive the run binding",
  );
  assert.deepEqual(registeredShape, delegationShape(true), "register must carry the open shape verbatim");
  assert.equal(r.registered[0].toolCallId, "call-bg");
  assert.equal(r.registered[0].threadId, "thr_test", "register must carry the thread id");
  assert.equal(
    r.registered[0].binding.shape?.type,
    "delegation",
    "register must carry the open delegation shape for progress/close deltas",
  );
  assert.equal(
    typeof r.registered[0].version,
    "string",
    "register call must carry the case-edits version string literal",
  );
  assert.equal(r.registered[0].version, patcher.CASE_EDITS_VERSION);
});

test("end injection: launch error (binding null) closes plainly, no register, no summary", () => {
  const fg = runEndInjection(fixtureInjection(), launchErrorEvent, delegationShape(false));
  assert.equal(fg.fallThrough, true);
  assert.equal(fg.registered.length, 0);
  assert.equal(fg.xe.summary, undefined, "failed foreground must not fake a summary");
  const bg = runEndInjection(fixtureInjection(), launchErrorEvent, delegationShape(true));
  assert.equal(bg.fallThrough, true, "failed background must fall through to the plain close");
  assert.equal(bg.registered.length, 0, "failed background must not register a watcher");
});

test("end injection: non-subagent tools are untouched", () => {
  const bashEvent = {
    data: {
      toolName: "bash",
      toolCallId: "call-b",
      isError: false,
      result: { content: [{ type: "text", text: "ok" }] },
    },
  };
  const toolShape = { type: "tool", tool: "bash" };
  const r = runEndInjection(fixtureInjection(), bashEvent, toolShape);
  assert.equal(r.fallThrough, true);
  assert.equal(r.registered.length, 0);
  assert.equal(r.xe, toolShape);
});

test("case edits of an older version throw /anchor drift/ instead of silently staying", () => {
  const patched = patchHost(baseHost, watcherStub, realShapes);
  // simulate a host carrying older case edits: sentinel present, version arg gone
  const stale = patched.split(`,"${patcher.CASE_EDITS_VERSION}"`).join("");
  assert.notEqual(stale, patched, "version literal must be present in fresh case edits");
  assert.throws(() => patchHost(stale, watcherStub, realShapes), /anchor drift/);
});
