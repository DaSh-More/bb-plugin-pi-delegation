import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  __piDelegationObserveDeltas,
  __piDelegationRegister,
  __piDelegationSetHost,
  createDelegationWatcher,
} from "../src/delegation-watcher.mjs";

// Watcher fixtures: real pi-subagents run-dir layout (status.json +
// events.jsonl + output-0.log) in throwaway temp dirs. Event lines mirror the
// child session events captured from pi-subagents 0.90 (see
// docs/observability.md: "The runner mirrors session events into events.jsonl").
const POLL_MS = 15;

function makeRunDir() {
  const root = mkdtempSync(join(tmpdir(), "pi-delegation-watch-"));
  const dir = join(root, "run");
  mkdirSync(dir, { recursive: true });
  return { root, dir };
}

function appendEvents(dir, events) {
  appendFileSync(
    join(dir, "events.jsonl"),
    events.map((event) => JSON.stringify(event)).join("\n") + "\n",
  );
}

function writeStatus(dir, status) {
  writeFileSync(join(dir, "status.json"), JSON.stringify(status));
}

function toolStart(toolCallId, toolName, args) {
  return { type: "tool_execution_start", toolCallId, toolName, args };
}

function toolEnd(toolCallId, toolName, result) {
  return { type: "tool_execution_end", toolCallId, toolName, result };
}

function textResult(text, isError = false) {
  return { content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) };
}

function makeWatcher(overrides = {}) {
  const deltas = [];
  const watcher = createDelegationWatcher({
    emit: (delta) => deltas.push(delta),
    pollIntervalMs: POLL_MS,
    ...overrides,
  });
  return { watcher, deltas };
}

function delegationBinding(runId, asyncDir, label = "Read five files") {
  return {
    runId,
    asyncDir,
    mode: "single",
    shape: { type: "delegation", childRef: "call-bg", label, background: true },
  };
}

async function waitFor(predicate, message, timeoutMs = 2000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(message);
}

function deltasOfKind(deltas, kind, predicate = () => true) {
  return deltas.filter((delta) => delta.kind === kind && predicate(delta));
}

function delegationCloseOf(deltas) {
  return deltasOfKind(deltas, "item.close", (delta) => delta.key.providerItemId === "call-bg");
}

// pi-subagents writes process-terminal.json once the runner process is gone
// (src/runs/background/process-terminal.ts): a non-zero runner exit means the
// run died, whatever the status file last said.
function writeProcessTerminal(dir, exitCode) {
  writeFileSync(
    join(dir, "process-terminal.json"),
    JSON.stringify({
      version: 1,
      state: "observed",
      runId: "run-x",
      runnerProcessInstanceId: "runner-1",
      observedAt: Date.now(),
      instances: [{ kind: "runner", processInstanceId: "runner-1", closeObservedAt: Date.now(), exitCode, signal: null }],
    }),
  );
}

// A live run owns a synthetic turn from register to terminal, so delta lists
// start with turn.open; item-level assertions filter it out.
function itemDeltas(deltas) {
  return deltas.filter((delta) => delta.kind.startsWith("item."));
}

test("child tool events open and close nested items with the run-prefixed key", async () => {
  const { root, dir } = makeRunDir();
  const { watcher, deltas } = makeWatcher();
  try {
    watcher.register(delegationBinding("run-a", dir), "call-bg");
    appendEvents(dir, [toolStart("call_1", "bash", { command: "ls" })]);
    await waitFor(() => deltasOfKind(deltas, "item.open").length === 1, "child item.open missing");

    const opened = deltasOfKind(deltas, "item.open")[0];
    assert.deepEqual(opened.key, { providerItemId: "run-a:call_1", parentRef: "call-bg" });
    assert.equal(opened.attach, "currentOrLast");
    assert.deepEqual(opened.item, { type: "command", command: "ls", cwd: "." });

    appendEvents(dir, [toolEnd("call_1", "bash", textResult("a\nb"))]);
    await waitFor(() => deltasOfKind(deltas, "item.close").length === 1, "child item.close missing");
    const closed = deltasOfKind(deltas, "item.close")[0];
    assert.deepEqual(closed.key, { providerItemId: "run-a:call_1", parentRef: "call-bg" });
    assert.equal(closed.status, "completed");
    assert.equal(closed.resultText, "a\nb");
    assert.equal(closed.item.type, "command");
  } finally {
    watcher.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test("late child items open in a synthetic background turn closed at run terminal", async () => {
  const { root, dir } = makeRunDir();
  const { watcher, deltas } = makeWatcher();
  try {
    watcher.register(delegationBinding("run-b", dir), "call-bg");
    appendEvents(dir, [toolStart("call_1", "read", { path: "a.md" })]);
    await waitFor(() => deltasOfKind(deltas, "item.open").length === 1, "child item.open missing");
    // Thread idle (no host turn): the items need a turn home, so the watcher
    // opens a synthetic one first (claude-code background-task pattern).
    assert.equal(deltas[0].kind, "turn.open", `expected turn.open first, got ${deltas[0].kind}`);

    appendEvents(dir, [
      toolEnd("call_1", "read", textResult("done")),
      { type: "subagent.run.completed", status: "complete", runId: "run-b" },
    ]);
    writeStatus(dir, { runId: "run-b", state: "complete", turnCount: 3 });
    writeFileSync(join(dir, "output-0.log"), "final child report\n");

    await waitFor(
      () => deltas.some((delta) => delta.kind === "turn.boundary"),
      "synthetic turn never closed",
    );
    const boundary = deltas.at(-1);
    assert.deepEqual(boundary, { kind: "turn.boundary", status: "completed" });
    const delegationClose = deltasOfKind(
      deltas,
      "item.close",
      (delta) => delta.key.providerItemId === "call-bg",
    );
    assert.equal(delegationClose.length, 1, "delegation close missing");
    assert.equal(delegationClose[0].status, "completed");
    assert.equal(delegationClose[0].item.type, "delegation");
    assert.equal(delegationClose[0].item.background, true);
    assert.match(delegationClose[0].item.summary, /state: complete, turns: 3/);
    assert.match(delegationClose[0].item.summary, /final child report/);
  } finally {
    watcher.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test("an open host turn is reused and left open (no synthetic turn)", async () => {
  const { root, dir } = makeRunDir();
  const { watcher, deltas } = makeWatcher();
  try {
    watcher.observeHostDeltas([{ kind: "turn.open" }]);
    deltas.length = 0;
    watcher.register(delegationBinding("run-c", dir), "call-bg");
    appendEvents(dir, [
      toolStart("call_1", "bash", { command: "ls" }),
      toolEnd("call_1", "bash", textResult("ok")),
      { type: "subagent.run.completed", status: "complete", runId: "run-c" },
    ]);
    await waitFor(
      () => deltasOfKind(deltas, "item.close", (delta) => delta.key.providerItemId === "call-bg").length === 1,
      "delegation close missing",
    );
    assert.equal(deltasOfKind(deltas, "turn.open").length, 0, "must not open a turn while one is open");
    assert.equal(deltasOfKind(deltas, "turn.boundary").length, 0, "must not close a host turn");
  } finally {
    watcher.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test("the host turn boundary hands the live run a synthetic turn of its own", async () => {
  const { root, dir } = makeRunDir();
  const { watcher, deltas } = makeWatcher();
  try {
    watcher.observeHostDeltas([{ kind: "turn.open" }]);
    deltas.length = 0;
    watcher.register(delegationBinding("run-l", dir), "call-bg");
    assert.equal(deltasOfKind(deltas, "turn.open").length, 0, "must reuse the open host turn");
    watcher.observeHostDeltas([{ kind: "turn.boundary", status: "completed" }]);
    assert.equal(
      deltasOfKind(deltas, "turn.open").length,
      0,
      "the reclaimed turn must not overtake the boundary that closed it",
    );
    await waitFor(
      () => deltasOfKind(deltas, "turn.open").length === 1,
      "a live run must reclaim a turn when the spawning turn closes",
    );
    appendEvents(dir, [
      toolStart("call_1", "bash", { command: "ls" }),
      toolEnd("call_1", "bash", textResult("ok")),
      { type: "subagent.run.completed", status: "complete", runId: "run-l" },
    ]);
    await waitFor(
      () => deltasOfKind(deltas, "turn.boundary").length === 1,
      "the reclaimed turn was never closed at terminal",
    );
    assert.equal(deltasOfKind(deltas, "turn.boundary")[0].status, "completed");
  } finally {
    watcher.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test("a quiet child releases the synthetic turn while progress keeps the card live", async () => {
  const { root, dir } = makeRunDir();
  const { watcher, deltas } = makeWatcher({ turnQuietMs: 40, progressIntervalMs: 25 });
  try {
    watcher.register(delegationBinding("run-m", dir), "call-bg");
    appendEvents(dir, [toolStart("call_1", "bash", { command: "sleep 40" })]);
    await waitFor(() => deltasOfKind(deltas, "item.open").length === 1, "child item.open missing");
    await waitFor(
      () => deltasOfKind(deltas, "turn.boundary").length === 1,
      "the quiet window never released the synthetic turn",
    );
    // one close only: the boundary must not be followed by a self-reopened turn
    assert.equal(deltasOfKind(deltas, "turn.open").length, 1, "the quiet close reopened the turn");
    const progressAfterQuiet = deltasOfKind(deltas, "item.progress").length;
    await waitFor(
      () => deltasOfKind(deltas, "item.progress").length > progressAfterQuiet,
      "thread-scoped progress stopped during the quiet gap",
    );
    assert.equal(
      deltasOfKind(deltas, "item.progress").at(-1).key.providerItemId,
      "call-bg",
      "progress must stay thread-scoped on the delegation",
    );

    appendEvents(dir, [
      toolEnd("call_1", "bash", textResult("ready")),
      { type: "subagent.run.completed", status: "complete", runId: "run-m" },
    ]);
    await waitFor(
      () => deltasOfKind(deltas, "item.close", (delta) => delta.key.providerItemId === "call-bg").length === 1,
      "delegation close missing after the quiet gap",
    );
    const opens = deltasOfKind(deltas, "turn.open").length;
    const closes = deltasOfKind(deltas, "turn.boundary").length;
    assert.equal(opens, closes, `unbalanced synthetic turns: ${opens} open / ${closes} closed`);
  } finally {
    watcher.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test("byte cursor never re-emits already read events", async () => {
  const { root, dir } = makeRunDir();
  const { watcher, deltas } = makeWatcher();
  try {
    watcher.register(delegationBinding("run-d", dir), "call-bg");
    appendEvents(dir, [toolStart("call_1", "bash", { command: "ls" })]);
    await waitFor(() => deltasOfKind(deltas, "item.open").length === 1, "child item.open missing");
    // unrelated child events must not disturb the cursor or replay old lines
    appendEvents(dir, [
      { type: "message_start", subagentSource: "child" },
      { type: "message_end", subagentSource: "child" },
    ]);
    await new Promise((resolve) => setTimeout(resolve, POLL_MS * 4));
    assert.equal(deltasOfKind(deltas, "item.open").length, 1, "old events re-emitted");
    assert.equal(deltasOfKind(deltas, "item.close").length, 0, "unexpected child close");

    appendEvents(dir, [toolEnd("call_1", "bash", textResult("ok"))]);
    await waitFor(() => deltasOfKind(deltas, "item.close").length === 1, "child item.close missing");
    assert.equal(deltasOfKind(deltas, "item.open").length, 1, "child open duplicated");
  } finally {
    watcher.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test("terminal closes leftovers and stops watching (no further deltas)", async () => {
  const { root, dir } = makeRunDir();
  const { watcher, deltas } = makeWatcher();
  try {
    watcher.register(delegationBinding("run-e", dir), "call-bg");
    appendEvents(dir, [toolStart("call_1", "bash", { command: "sleep 99" })]);
    await waitFor(() => deltasOfKind(deltas, "item.open").length === 1, "child item.open missing");
    appendEvents(dir, [{ type: "subagent.run.completed", status: "failed", runId: "run-e" }]);
    await waitFor(
      () =>
        deltasOfKind(deltas, "item.close", (delta) => delta.key.providerItemId === "call-bg").length === 1,
      "delegation close missing",
    );
    const leftovers = deltasOfKind(
      deltas,
      "item.close",
      (delta) => delta.key.providerItemId === "run-e:call_1",
    );
    assert.equal(leftovers.length, 1, "unclosed child item must be closed at terminal");
    assert.equal(leftovers[0].status, "failed");
    assert.equal(
      deltasOfKind(deltas, "item.close", (delta) => delta.key.providerItemId === "call-bg")[0].status,
      "failed",
    );

    const seen = deltas.length;
    appendEvents(dir, [toolStart("call_2", "bash", { command: "ls" })]);
    await new Promise((resolve) => setTimeout(resolve, POLL_MS * 4));
    assert.equal(deltas.length, seen, "watcher kept emitting after the terminal event");
  } finally {
    watcher.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test("status.json stopped state closes the delegation as failed and removes the registration", async () => {
  const { root, dir } = makeRunDir();
  const { watcher, deltas } = makeWatcher();
  try {
    const registrations = (globalThis.__piDelegationRegistrations ??= new Map());
    watcher.register(delegationBinding("run-f", dir), "call-bg");
    assert.ok(registrations.has("call-bg"), "registration must be tracked while running");
    appendEvents(dir, [toolStart("call_1", "bash", { command: "ls" })]);
    await waitFor(() => deltasOfKind(deltas, "item.open").length === 1, "child item.open missing");

    writeStatus(dir, { runId: "run-f", state: "stopped", turnCount: 1 });
    await waitFor(
      () => delegationCloseOf(deltas).length === 1,
      "status.json terminal never closed the delegation",
    );
    const close = delegationCloseOf(deltas)[0];
    assert.equal(close.status, "failed", "a stopped run is not a completed delegation");
    assert.equal(close.item.type, "delegation");
    assert.match(close.item.summary, /state: stopped, turns: 1/);
    assert.equal(registrations.has("call-bg"), false, "registration leaked after terminal");
  } finally {
    watcher.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test("status.json failed state closes the delegation as failed with a summary", async () => {
  const { root, dir } = makeRunDir();
  const { watcher, deltas } = makeWatcher();
  try {
    watcher.register(delegationBinding("run-p", dir), "call-bg");
    appendEvents(dir, [toolStart("call_1", "bash", { command: "sleep 9" })]);
    await waitFor(() => deltasOfKind(deltas, "item.open").length === 1, "child item.open missing");

    writeFileSync(join(dir, "output-0.log"), "child crashed on step 2\n");
    writeStatus(dir, { runId: "run-p", state: "failed", turnCount: 2 });
    await waitFor(() => delegationCloseOf(deltas).length === 1, "status.json failed never closed the delegation");
    const close = delegationCloseOf(deltas)[0];
    assert.equal(close.status, "failed");
    assert.match(close.item.summary, /state: failed, turns: 2/);
    assert.match(close.item.summary, /child crashed on step 2/);
    assert.equal(deltasOfKind(deltas, "item.close", (delta) => delta.key.providerItemId === "run-p:call_1").length, 1);
  } finally {
    watcher.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test("process-terminal.json with a non-zero runner exit fails the delegation", async () => {
  const { root, dir } = makeRunDir();
  const { watcher, deltas } = makeWatcher();
  try {
    watcher.register(delegationBinding("run-q", dir), "call-bg");
    appendEvents(dir, [toolStart("call_1", "bash", { command: "sleep 9" })]);
    await waitFor(() => deltasOfKind(deltas, "item.open").length === 1, "child item.open missing");
    // the status file still claims the run is live: only the dead runner proves otherwise
    writeStatus(dir, { runId: "run-q", state: "running", turnCount: 1 });

    writeProcessTerminal(dir, 0);
    await new Promise((resolve) => setTimeout(resolve, POLL_MS * 4));
    assert.equal(delegationCloseOf(deltas).length, 0, "a clean runner exit is not a terminal by itself");

    writeProcessTerminal(dir, 2);
    await waitFor(() => delegationCloseOf(deltas).length === 1, "non-zero runner exit never closed the delegation");
    const close = delegationCloseOf(deltas)[0];
    assert.equal(close.status, "failed");
    assert.match(close.item.summary, /state: running, turns: 1/);
  } finally {
    watcher.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test("parallel runs keep their own parentRef and provider id prefixes", async () => {
  const runA = makeRunDir();
  const runB = makeRunDir();
  const { watcher, deltas } = makeWatcher();
  try {
    watcher.register(delegationBinding("run-a", runA.dir), "call-a");
    watcher.register(delegationBinding("run-b", runB.dir), "call-b");
    appendEvents(runA.dir, [toolStart("call_1", "bash", { command: "a" })]);
    appendEvents(runB.dir, [toolStart("call_1", "bash", { command: "b" })]);
    await waitFor(() => deltasOfKind(deltas, "item.open").length === 2, "both child opens missing");
    const opens = deltasOfKind(deltas, "item.open");
    assert.deepEqual(
      opens.map((delta) => delta.key).sort((left, right) => left.parentRef.localeCompare(right.parentRef)),
      [
        { providerItemId: "run-a:call_1", parentRef: "call-a" },
        { providerItemId: "run-b:call_1", parentRef: "call-b" },
      ],
    );
    assert.deepEqual(
      opens.map((delta) => delta.item.command).sort(),
      ["a", "b"],
    );
  } finally {
    watcher.dispose();
    rmSync(runA.root, { recursive: true, force: true });
    rmSync(runB.root, { recursive: true, force: true });
  }
});

test("unregister and dispose stop emission", async () => {
  const first = makeRunDir();
  const second = makeRunDir();
  const { watcher, deltas } = makeWatcher();
  try {
    watcher.register(delegationBinding("run-g", first.dir), "call-bg");
    watcher.unregister("call-bg");
    appendEvents(first.dir, [toolStart("call_1", "bash", { command: "ls" })]);
    await new Promise((resolve) => setTimeout(resolve, POLL_MS * 4));
    assert.deepEqual(itemDeltas(deltas), [], "unregistered run must not emit");

    watcher.register(delegationBinding("run-h", second.dir), "call-bg");
    watcher.dispose();
    appendEvents(second.dir, [toolStart("call_1", "bash", { command: "ls" })]);
    await new Promise((resolve) => setTimeout(resolve, POLL_MS * 4));
    assert.deepEqual(itemDeltas(deltas), [], "disposed watcher must not emit");
  } finally {
    watcher.dispose();
    rmSync(first.root, { recursive: true, force: true });
    rmSync(second.root, { recursive: true, force: true });
  }
});

test("delegation progress is thread-scoped and texts/thinking are ignored", async () => {
  const { root, dir } = makeRunDir();
  const { watcher, deltas } = makeWatcher();
  try {
    watcher.register(delegationBinding("run-i", dir), "call-bg");
    appendEvents(dir, [
      { type: "message_start", subagentSource: "child" },
      { type: "message_update", subagentSource: "child" },
      toolStart("call_1", "bash", { command: "ls" }),
    ]);
    await waitFor(() => deltasOfKind(deltas, "item.progress").length === 1, "progress missing");
    const progress = deltasOfKind(deltas, "item.progress")[0];
    assert.deepEqual(progress.key, { providerItemId: "call-bg" });
    assert.equal(progress.snapshot.type, "delegation");
    assert.equal(progress.snapshot.childRef, "call-bg");
    assert.equal(progress.snapshot.background, true);
    assert.equal(deltasOfKind(deltas, "item.textDelta").length, 0, "child text must not stream");
  } finally {
    watcher.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test("missing run dir is tolerated until it appears", async () => {
  const { root, dir } = makeRunDir();
  const missing = join(root, "not-yet");
  const { watcher, deltas } = makeWatcher();
  try {
    watcher.register(delegationBinding("run-j", missing), "call-bg");
    await new Promise((resolve) => setTimeout(resolve, POLL_MS * 3));
    assert.deepEqual(itemDeltas(deltas), [], "missing dir must not emit");
    mkdirSync(missing);
    appendEvents(missing, [toolStart("call_1", "bash", { command: "ls" })]);
    await waitFor(() => deltasOfKind(deltas, "item.open").length === 1, "watcher did not recover");
  } finally {
    watcher.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test("a run dir removed after register detaches the watcher without a delta or a throw", async () => {
  const { root, dir } = makeRunDir();
  const { watcher, deltas } = makeWatcher();
  try {
    const registrations = (globalThis.__piDelegationRegistrations ??= new Map());
    watcher.register(delegationBinding("run-r", dir), "call-bg");
    appendEvents(dir, [toolStart("call_1", "bash", { command: "ls" })]);
    await waitFor(() => deltasOfKind(deltas, "item.open").length === 1, "child item.open missing");
    const seen = deltas.length;

    // pi-subagents retention removed the finished run dir out from under us
    rmSync(dir, { recursive: true, force: true });
    await waitFor(() => !registrations.has("call-bg"), "watcher kept polling a deleted run dir");
    assert.deepEqual(deltas.slice(seen), [], "detaching must not emit anything");
    assert.doesNotThrow(() => watcher.dispose());
  } finally {
    watcher.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test("host wiring: registration tracks the thread and session.ended disposes it", async () => {
  const { root, dir } = makeRunDir();
  const deltas = [];
  __piDelegationSetHost({
    sendThreadDeltas: (_threadId, batch) => deltas.push(...batch),
    classify: (toolName, args) => ({ type: "tool", tool: toolName, args }),
  });
  try {
    const registrations = (globalThis.__piDelegationRegistrations ??= new Map());
    __piDelegationRegister(
      { ...delegationBinding("run-n", dir), caseVersion: "test-v" },
      "call-bg",
      "thr_wired",
      "test-v",
    );
    assert.ok(registrations.has("call-bg"), "registration entry missing");
    assert.equal(registrations.get("call-bg").caseVersion, "test-v");
    appendEvents(dir, [toolStart("call_1", "bash", { command: "ls" })]);
    await waitFor(() => deltas.length > 0, "wired watcher emitted nothing");

    __piDelegationObserveDeltas("thr_wired", [{ kind: "session.ended" }]);
    assert.equal(registrations.has("call-bg"), false, "session.ended must drop the registration");
    const seen = deltas.length;
    appendEvents(dir, [toolEnd("call_1", "bash", textResult("ok"))]);
    await new Promise((resolve) => setTimeout(resolve, POLL_MS * 4));
    assert.equal(deltas.length, seen, "disposed thread watcher kept emitting");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("partial trailing line is not parsed until its newline arrives", async () => {
  const { root, dir } = makeRunDir();
  const { watcher, deltas } = makeWatcher();
  try {
    watcher.register(delegationBinding("run-k", dir), "call-bg");
    const line = JSON.stringify(toolStart("call_1", "bash", { command: "ls" }));
    appendFileSync(join(dir, "events.jsonl"), line.slice(0, 20));
    await new Promise((resolve) => setTimeout(resolve, POLL_MS * 4));
    assert.deepEqual(itemDeltas(deltas), [], "partial line must not be parsed");
    appendFileSync(join(dir, "events.jsonl"), `${line.slice(20)}\n`);
    await waitFor(() => deltasOfKind(deltas, "item.open").length === 1, "completed line never parsed");
  } finally {
    watcher.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});
// C1: a follow-up turn the user opens while the child still runs is a host
// turn. Stale syntheticTurn flags would let the quiet window (and settle)
// close that live turn, truncating the parent's tool flow.
test("the quiet window never closes a host turn opened after the synthetic turn", async () => {
  const { root, dir } = makeRunDir();
  const { watcher, deltas } = makeWatcher({ turnQuietMs: 40, progressIntervalMs: 25 });
  try {
    appendEvents(dir, [toolStart("call_1", "bash", { command: "sleep 40" })]);
    watcher.register(delegationBinding("run-s", dir), "call-bg");
    assert.equal(deltasOfKind(deltas, "turn.open").length, 1, "synthetic turn missing");
    // the user sends a follow-up: the host opens its own turn mid-run
    watcher.observeHostDeltas([{ kind: "turn.open" }]);
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.deepEqual(
      deltasOfKind(deltas, "turn.boundary"),
      [],
      "the quiet window closed the parent's live turn",
    );
    // the child is still ours: its items keep opening in the host turn
    appendEvents(dir, [toolEnd("call_1", "bash", textResult("ready"))]);
    await waitFor(() => deltasOfKind(deltas, "item.close").length === 1, "child item.close missing");
    assert.deepEqual(deltasOfKind(deltas, "turn.open").length, 1, "no second synthetic turn needed");
  } finally {
    watcher.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test("settling a run after the host opened a turn leaves that turn open", async () => {
  const { root, dir } = makeRunDir();
  const { watcher, deltas } = makeWatcher();
  try {
    appendEvents(dir, [toolStart("call_1", "bash", { command: "sleep 9" })]);
    watcher.register(delegationBinding("run-t", dir), "call-bg");
    assert.equal(deltasOfKind(deltas, "turn.open").length, 1, "synthetic turn missing");
    watcher.observeHostDeltas([{ kind: "turn.open" }]);
    appendEvents(dir, [
      { type: "subagent.run.completed", status: "complete", runId: "run-t" },
    ]);
    writeStatus(dir, { runId: "run-t", state: "complete", turnCount: 1 });
    await waitFor(() => delegationCloseOf(deltas).length === 1, "delegation close missing");
    assert.equal(delegationCloseOf(deltas)[0].status, "completed");
    assert.deepEqual(
      deltasOfKind(deltas, "turn.boundary"),
      [],
      "settle reported a boundary into the parent's live turn",
    );
  } finally {
    watcher.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

// M1: the crash proof exists to catch a stale live status, not to overrule a
// completion event that already landed.
test("a completed event is not overridden by a later-dead runner", async () => {
  const { root, dir } = makeRunDir();
  const { watcher, deltas } = makeWatcher();
  try {
    appendEvents(dir, [toolStart("call_1", "bash", { command: "sleep 9" })]);
    watcher.register(delegationBinding("run-u", dir), "call-bg");
    await waitFor(() => deltasOfKind(deltas, "item.open").length === 1, "child item.open missing");
    // the runner is killed after the child reported completion and before the
    // next tick reads both artifacts (no await between the writes: one tick)
    writeProcessTerminal(dir, 2);
    appendEvents(dir, [
      toolEnd("call_1", "bash", textResult("done")),
      { type: "subagent.run.completed", status: "complete", runId: "run-u" },
    ]);
    writeStatus(dir, { runId: "run-u", state: "complete", turnCount: 1 });
    await waitFor(() => delegationCloseOf(deltas).length === 1, "delegation close missing");
    assert.equal(
      delegationCloseOf(deltas)[0].status,
      "completed",
      "the crash proof overrode a genuine completion",
    );
  } finally {
    watcher.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});
