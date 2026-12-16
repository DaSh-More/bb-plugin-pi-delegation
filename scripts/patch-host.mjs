#!/usr/bin/env node
// Anchor patcher for the forked pi host bundle (dist/host.js).
// Task 2: drift-checked anchors, version marker, watcher module inlining.
// Task 3: delegation case-block edits (subagent → delegation open on start;
// run binding on end → foreground summary close / background watcher
// registration) + top-level inlining of the shapes and watcher modules.
// Task 4: real watcher wiring — the delta transport (sendThreadDeltas) is
// tapped so the watcher sees host turn boundaries, and the bundle's own tool
// classifier + delta sender are handed to the inlined watcher module.
import { readFileSync, writeFileSync, renameSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

// Unique structural anchors in the delta translator. Short forms like
// `case"tool_execution_start":` occur 3–4 times (classifier/sdk-mapping
// switches); the `:{let` suffix pins the translator block only. Inner
// minified names are esbuild-generated — never hardcode them here.
export const ANCHORS = {
  start: 'case"tool_execution_start":{let',
  end: 'case"tool_execution_end":{let',
};
// The case following each anchor — bounds the block we edit.
const NEXT_CASE = { start: ANCHORS.end, end: 'case"tool_execution_update"' };

export const PATCH_MARKER = "pi-delegation-patch v1";
// Bumped whenever the inlined src/ modules change shape: a host carrying an
// older inlined watcher/shapes must be restored to pristine and re-patched
// instead of being patched over (the patcher refuses it loudly).
// v3: the watcher holds the turn open with turn.mainRun idle instead of
// closing it on silence (claude-code holdTurnForBackgroundWork).
export const DEFS_MARKER = "pi-delegation-defs v3";
// Bumped whenever the injected case-block code changes shape. Rides into the
// bundle as a string-literal argument (literals survive esbuild minification),
// so a host carrying older edits is detected loudly instead of silently
// keeping stale behavior; resync = restore pristine dist/host.js + re-patch.
// v3: subagent management actions (args.action) stay a generic tool row and
// the watcher registration carries the thread id + delegation shape.
export const CASE_EDITS_VERSION = "pi-delegation-case-v3";
// Sentinel for the delta-transport tap (see tapSendThreadDeltas). A string
// literal, so a re-bundled host keeps it and cannot be tapped twice.
// v2: the tap assigns the watcher's returned batch back onto the transport
// argument, so the watcher can hold a host turn boundary.
export const OBSERVE_MARKER = "pi-delegation-observe-v2";
// Sentinel for the closeThreadSession disposal (see editCloseSession).
export const SESSION_CLOSE_MARKER = "pi-delegation-session-close-v1";

// Idempotency sentinel for the case edits: the pristine translator never
// mentions "subagent", and string literals survive esbuild minification
// (bb's re-bundle renames identifiers), unlike function names.
const SENTINEL = '"subagent"';

// The bridge's delta transport: sendThreadDeltas(threadId, deltas) →
// {jsonrpc:"2.0",method:"thread/delta",params:{threadId,deltas}}. Every delta
// the host emits for a thread passes through it, which makes it the one place
// the watcher can observe host turn boundaries and hold the turn open.
const SEND_DELTAS_CAPTURE =
  /function (\w+)\((\w+),(\w+)\)\{\3\.length!==0&&\w+\(\{jsonrpc:"2\.0",method:\w+,params:\{threadId:\2,deltas:\[\.\.\.\3\]\}\}\)/;

// closeThreadSession(threadId): the host's one choke point for dropping a
// thread's provider session — thread/stop with either intent (session.ended
// only covers "interrupt"), thread/discard, session replacement, and graceful
// shutdown. Watchers must die with the session they render for.
const CLOSE_SESSION_CAPTURE = new RegExp(
  String.raw`async function [\w$]+\(([\w$]+)\)\{([\w$]+\(\1\.threadId,"${SESSION_CLOSE_MARKER}"\);)?(?=let [\w$]+=[\w$]+\.get\(\1\.threadId\);if\([\w$]+\)return [\w$]+;let [\w$]+=[\w$]+\.get\(\1\.threadId\);if\(![\w$]+\)return;[\w$]+\.closing=!0,)`,
  "g",
);

const DRIFT =
  "anchor drift: translator block structure changed — resync scripts/patch-host.mjs with the current bundle";

function assertAnchors(source) {
  for (const [name, anchor] of Object.entries(ANCHORS)) {
    const count = source.split(anchor).length - 1;
    if (count !== 1) {
      throw new Error(
        `anchor drift: ${name} anchor ${JSON.stringify(anchor)} found ${count} times (expected 1) — resync scripts/patch-host.mjs with the current bundle`,
      );
    }
  }
}

function blockAt(source, which) {
  const anchor = ANCHORS[which];
  const start = source.indexOf(anchor);
  const stop = start < 0 ? -1 : source.indexOf(NEXT_CASE[which], start + anchor.length);
  if (start < 0 || stop < 0) throw new Error(DRIFT);
  return { start, text: source.slice(start, stop) };
}

// Local names are esbuild-generated and change between re-bundles: capture
// them structurally on every run and fail loudly when the shape of the block
// no longer matches (drift), instead of hardcoding A/z/xe.
const START_CAPTURE =
  /^case"tool_execution_start":\{let (?<ev>[\w$]+)=[\w$]+\.safeParse\(k\);if\(!\k<ev>\.success\)return [\w$]+\(k,[\w$]+\);let (?<shape>[\w$]+)=(?<classify>[\w$]+)\(\k<ev>\.data\.toolName,\k<ev>\.data\.args,[\w$]+\?\.cwd\),[\w$]+=[\w$]+\(\k<ev>\.data\.toolName,\k<ev>\.data\.args,[\w$]+\?\.cwd\);return /;
// `let shape = classify(ev.data.toolName, …)` — the bundle's own tool classifier
const CLASSIFY_CALL = /let [\w$]+=([\w$]+)\([\w$]+\.data\.toolName,/;
const END_CAPTURE_EVENT =
  /^case"tool_execution_end":\{let ([\w$]+)=[\w$]+\.safeParse\(k\);if\(!\1\.success\)/;
const END_CAPTURE_SHAPE = /item:([\w$]+),noTurnFallback:/;
// translator context ({threadId, cwd}) threaded through the end block: the
// context argument of the started-tool-shape registry lookup
const END_CAPTURE_CONTEXT = /,[\w$]+=[\w$]+\((?<ctx>[\w$]+),([\w$]+)\.data\.toolCallId\)/;

function editStartBlock(source) {
  const { start, text } = blockAt(source, "start");
  if (text.includes(SENTINEL)) return source; // already edited
  const m = text.match(START_CAPTURE);
  if (!m) throw new Error(DRIFT);
  const ev = m.groups.ev; // parsed-event var (ev.data.toolName/toolCallId/args)
  const shape = m.groups.shape; // classified shape var → registry store + item.open
  // subagent → delegation shape before the registry store, so the open shape
  // (with its background flag) is what the end block reads back. Management
  // calls (guide/list/status/models…) share the tool name but spawn nothing:
  // they keep the generic tool row.
  const inject =
    `if(${ev}.data.toolName===${SENTINEL}&&!delegationIsManagementCall(${ev}.data.args))` +
    `${shape}=delegationShapeFromArgs(${ev}.data.toolCallId,${ev}.data.args);`;
  const head = m[0].slice(0, -"return ".length); // through the ";" before return
  const edited = head + inject + "return " + text.slice(m[0].length);
  return source.slice(0, start) + edited + source.slice(start + text.length);
}

function editEndBlock(source) {
  const { start, text } = blockAt(source, "end");
  if (text.includes(SENTINEL)) {
    if (!text.includes(CASE_EDITS_VERSION)) {
      throw new Error(
        `anchor drift: end block carries case edits of an older version (no ${CASE_EDITS_VERSION}) — restore pristine dist/host.js and re-run the patch`,
      );
    }
    return source; // already edited with the current version
  }
  const ev = text.match(END_CAPTURE_EVENT);
  const shape = text.match(END_CAPTURE_SHAPE);
  const ctx = text.match(END_CAPTURE_CONTEXT);
  const ret = text.indexOf(";return["); // close-delta return of the block
  if (!ev || !shape || !ctx || ret < 0) throw new Error(DRIFT);
  const e = ev[1];
  const item = shape[1]; // final item shape carried by the close delta
  const context = ctx.groups.ctx; // translator context → threadId for the watcher
  // Mode comes from the OPEN shape's background flag (translator registry),
  // not from receipt text. Background: runBindingFromResult (needs runId +
  // asyncDir — only async launch receipts carry those) gates the watcher
  // registration; with a binding the delegation stays open (no close delta),
  // without one (start error) it falls through to the plain close.
  // Foreground: receipts carry details WITHOUT asyncDir (pi-subagents 0.90),
  // so the binding is null by design there — the summary is gated on
  // !isError instead (spec: "foreground закрывается с summary из результата");
  // isError (start error) falls through to the plain close, no summary.
  const inject =
    `if(${e}.data.toolName===${SENTINEL}&&${item}&&${item}.type==="delegation"){` +
    `if(${item}.background){` +
    `let __piBinding=runBindingFromResult(${e}.data.result);` +
    `if(__piBinding){__piDelegationRegister({...__piBinding,shape:${item}},${e}.data.toolCallId,${context}.threadId,"${CASE_EDITS_VERSION}");return[]}}` +
    `else if(!${e}.data.isError){${item}={...${item},summary:summaryFromResult(${e}.data.result)}}}`;
  const cut = ret + 1; // after the ";", before "return["
  const edited = text.slice(0, cut) + inject + text.slice(cut);
  return source.slice(0, start) + edited + source.slice(start + text.length);
}

function tapSendThreadDeltas(source) {
  const matches = [...source.matchAll(new RegExp(SEND_DELTAS_CAPTURE.source, "g"))];
  if (matches.length === 0) return source; // synthetic fixtures without the transport
  if (matches.length > 1) {
    throw new Error(
      `anchor drift: delta transport (sendThreadDeltas) matched ${matches.length} times (expected 1) — resync scripts/patch-host.mjs`,
    );
  }
  const [whole, , threadId, deltas] = matches[0];
  if (whole.includes(OBSERVE_MARKER)) return source; // already tapped
  // Assign, don't just call: the watcher returns the batch to forward (a held
  // turn boundary is dropped there, mainRun deltas are injected).
  const tapped = whole.replace(
    "{",
    `{${deltas}=__piDelegationObserveDeltas(${threadId},${deltas},"${OBSERVE_MARKER}");`,
  );
  const index = matches[0].index;
  return source.slice(0, index) + tapped + source.slice(index + whole.length);
}

// The watcher renders a thread's background run; once the provider session is
// gone nobody is left to close the delegation card, so the watcher goes with
// the session (thread/stop with either intent, thread/discard, replacement,
// graceful shutdown).
function editCloseSession(source) {
  const matches = [...source.matchAll(CLOSE_SESSION_CAPTURE)];
  if (matches.length !== 1) {
    throw new Error(
      `anchor drift: closeThreadSession matched ${matches.length} times (expected 1) — resync scripts/patch-host.mjs with the current bundle`,
    );
  }
  const [head, threadId, alreadyInjected] = matches[0];
  if (alreadyInjected) return source;
  const at = matches[0].index + head.length; // right after the opening brace
  return source.slice(0, at) + `__piDelegationDisposeThread(${threadId}.threadId,"${SESSION_CLOSE_MARKER}");` + source.slice(at);
}

// Minified names the inlined modules must reuse instead of duplicating the
// host's translation vocabulary. Null when the seamed code is absent (unit
// fixtures) or the blocks already carry the current edits.
function captureSeams(source) {
  const classify = blockAt(source, "start").text.match(CLASSIFY_CALL)?.[1];
  const sendDeltas = source.match(SEND_DELTAS_CAPTURE)?.[1];
  if (!classify || !sendDeltas) return null;
  return { classify, sendDeltas };
}

function inlineModule(src) {
  // The src modules are standalone ESM (unit tests import them); in the
  // bundle their exports become plain top-level declarations. Relative imports
  // are dropped for the same reason: the defs share one bundle scope and the
  // shapes module is inlined before the watcher.
  return src
    .replace(/^import .*$/gm, "")
    .replace(/^export /gm, "")
    .replace(/\s*$/, "\n");
}

function appendDefinitions(source, watcherSource, shapesSource, seams) {
  // Top-level declarations, NOT an IIFE: the translator case blocks call
  // these functions, so they are referenced and survive esbuild tree-shaking
  // on re-bundle (bb builds host with minify:true, keepNames:true — string
  // literals and globalThis property names survive, identifiers get renamed).
  const parts = ["", `/* ${PATCH_MARKER} definitions (${DEFS_MARKER}) */`];
  if (shapesSource) parts.push("/* pi-delegation shapes (inlined) */", inlineModule(shapesSource));
  if (watcherSource) {
    parts.push("/* pi-delegation watcher (inlined) */", inlineModule(watcherSource));
  }
  if (seams) {
    // Hand the host's own delta sender and tool classifier to the watcher:
    // both identifiers are minified on re-bundle, but consistently with this
    // reference, so the wiring keeps resolving.
    parts.push(
      `/* pi-delegation host wiring */`,
      `__piDelegationSetHost({sendThreadDeltas:${seams.sendDeltas},classify:${seams.classify}});`,
    );
  }
  // Side-effectful assignments double as re-bundle-proof sentinels. The v1
  // marker may already be baked into a re-bundled host — don't duplicate it.
  if (!source.includes(PATCH_MARKER)) {
    parts.push(`globalThis.__piDelegationPatch="${PATCH_MARKER}";`);
  }
  parts.push(`globalThis.__piDelegationDefs="${DEFS_MARKER}";`, "");
  return source.replace(/\n*$/, "\n") + parts.join("\n");
}

// A host that already carries inlined definitions of an older version cannot
// be patched over: appendDefinitions would inline a second copy of the modules
// next to the stale one. Resync means pristine base + patch.
const OLD_DEFS_CAPTURE = /pi-delegation-defs v(\d+)/;

function assertNoStaleDefs(source) {
  const found = source.match(OLD_DEFS_CAPTURE);
  if (found !== null && found[0] !== DEFS_MARKER) {
    throw new Error(
      `anchor drift: host carries inlined definitions ${found[0]} (expected ${DEFS_MARKER}) — restore pristine dist/host.js and re-run the patch`,
    );
  }
}

export function patchHost(source, watcherSource, shapesSource = "") {
  assertAnchors(source);
  assertNoStaleDefs(source);
  const seams = captureSeams(source);
  let out = tapSendThreadDeltas(editCloseSession(editEndBlock(editStartBlock(source))));
  if (!out.includes(DEFS_MARKER)) {
    out = appendDefinitions(out, watcherSource, shapesSource, seams);
  }
  return out;
}

function main(argv) {
  const hostPath = join(repoRoot, "dist/host.js");
  const watcherPath = join(repoRoot, "src/delegation-watcher.mjs");
  const shapesPath = join(repoRoot, "src/delegation-shapes.mjs");
  const source = readFileSync(hostPath, "utf8");

  if (argv.includes("--check")) {
    assertAnchors(source); // throws → non-zero exit on drift
    const missing = [];
    if (!source.includes(PATCH_MARKER)) missing.push(PATCH_MARKER);
    if (!source.includes(DEFS_MARKER)) missing.push(DEFS_MARKER);
    if (!source.includes(SENTINEL)) missing.push("delegation case edits");
    if (!source.includes(CASE_EDITS_VERSION)) missing.push(CASE_EDITS_VERSION);
    if (!source.includes(OBSERVE_MARKER)) missing.push("delta transport tap");
    if (!source.includes(SESSION_CLOSE_MARKER)) missing.push("close-session watcher disposal");
    if (!source.includes("__piDelegationSetHost")) missing.push("host wiring");
    if (missing.length > 0) {
      throw new Error(`patch check failed: missing ${missing.join(", ")} — restore pristine dist/host.js and re-run the patch`);
    }
    console.log(
      `ok: anchors unique, ${PATCH_MARKER}, ${DEFS_MARKER}, case edits ${CASE_EDITS_VERSION}, transport tap, close-session disposal, host wiring present`,
    );
    return;
  }

  const watcherSource = existsSync(watcherPath) ? readFileSync(watcherPath, "utf8") : "";
  const shapesSource = readFileSync(shapesPath, "utf8");
  const patched = patchHost(source, watcherSource, shapesSource);
  if (patched === source) {
    console.log(`unchanged: ${hostPath} already carries ${DEFS_MARKER}`);
    return;
  }
  const tmpPath = `${hostPath}.tmp`;
  writeFileSync(tmpPath, patched);
  renameSync(tmpPath, hostPath); // atomic replace
  console.log(`patched: ${hostPath} (${PATCH_MARKER} + ${DEFS_MARKER})`);
}

const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}