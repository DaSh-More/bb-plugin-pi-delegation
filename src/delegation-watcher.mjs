// Host-side watcher for pi-subagents background runs.
// Inlined into dist/host.js by scripts/patch-host.mjs — the inlined copies of
// this module and ./delegation-shapes.mjs share one bundle scope (the patch
// strips both `export` and `import` lines and emits shapes first), so the only
// import allowed here is the shapes module. Node builtins are resolved through
// process.getBuiltinModule to stay import-free on the bundle side.
//
// register(binding, callId): binding = {runId, asyncDir, mode?, shape?,
// caseVersion?} — the patch passes the run binding from the async receipt plus
// the open delegation shape (label/background for progress and close deltas).
//
// It consumes the run dir that pi-subagents writes for a background run
// (`docs/observability.md`): events.jsonl is the child's own pi event stream,
// status.json/process-terminal.json the lifecycle artifacts, output-0.log the
// child transcript. Child tool executions become `item.open`/`item.close`
// deltas nested under the delegation item (`key.parentRef` = the spawning tool
// call id); the delegation itself gets thread-scoped progress and a final
// thread-scoped close carrying summaryFromRun(status, output tail).
//
// Late child items (the spawning turn already ended) need a turn home: the BB
// delta assembler requires a turn for non-thread-attached items and rejects
// closes without one (provider-bridge-protocol/src/assembler/delta-assembler.ts),
// so the watcher opens a synthetic background turn around child activity — the
// same pattern claude-code uses for backgrounded tasks
// (buildClaudeTaskOpenDeltas). That turn is held only while child events flow
// and closed after turnQuietMs of silence, so a background run never keeps the
// thread busy: the delegation card stays visible through thread-scoped progress
// deltas instead (BB renders items of a closed turn as "interrupted").
import { summaryFromRun, summaryFromResult } from "./delegation-shapes.mjs";

const DEFAULT_POLL_INTERVAL_MS = 1000;
// Silence after which the synthetic turn is closed; reopened by the next child
// event batch. Keeps background runs from holding the thread "running" while
// the child is quiet (e.g. a long bash call).
const DEFAULT_TURN_QUIET_MS = 5000;
// Thread-scoped delegation progress cadence, so the card keeps showing the run
// while its steps render as interrupted in a closed turn.
const DEFAULT_PROGRESS_INTERVAL_MS = 10000;
const OUTPUT_TAIL_BYTES = 2000;
// pi-subagents: a run is terminal whenever it is not queued/running/paused
// (src/runs/background/active-run-index.js: isTerminalAsyncState).
const LIVE_RUN_STATES = new Set(["queued", "running", "paused"]);
const EVENTS_FILE = "events.jsonl";
const STATUS_FILE = "status.json";
const PROCESS_TERMINAL_FILE = "process-terminal.json";
const OUTPUT_FILE = "output-0.log";

function builtinFs() {
  const proc = globalThis.process;
  if (proc && typeof proc.getBuiltinModule === "function") return proc.getBuiltinModule("node:fs");
  throw new Error("pi-delegation watcher: node:fs is unavailable in this runtime");
}

// Async launches pass `details.asyncDir`; the run dir may not exist yet.
function readNewEvents(fs, run) {
  const path = `${run.asyncDir}/${EVENTS_FILE}`;
  let size;
  try {
    size = fs.statSync(path).size;
  } catch {
    return [];
  }
  if (size <= run.offset) return [];
  let chunk;
  try {
    const fd = fs.openSync(path, "r");
    try {
      const buffer = Buffer.alloc(size - run.offset);
      const read = fs.readSync(fd, buffer, 0, buffer.length, run.offset);
      chunk = buffer.subarray(0, read).toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return [];
  }
  // Only whole lines count: a trailing partial line waits for the next tick,
  // so the byte cursor never lands inside an event.
  const lastNewline = chunk.lastIndexOf("\n");
  if (lastNewline < 0) return [];
  run.offset += Buffer.byteLength(chunk.slice(0, lastNewline + 1), "utf8");
  const events = [];
  for (const line of chunk.slice(0, lastNewline).split("\n")) {
    if (line.trim() === "") continue;
    try {
      events.push(JSON.parse(line));
    } catch {
      // a torn write: skip the line, keep the stream
    }
  }
  return events;
}

function readJsonFile(fs, dir, name) {
  try {
    return JSON.parse(fs.readFileSync(`${dir}/${name}`, "utf8"));
  } catch {
    return undefined;
  }
}

function readOutputTail(fs, run) {
  const path = `${run.asyncDir}/${OUTPUT_FILE}`;
  try {
    const size = fs.statSync(path).size;
    if (size === 0) return "";
    const length = Math.min(size, OUTPUT_TAIL_BYTES);
    const fd = fs.openSync(path, "r");
    try {
      const buffer = Buffer.alloc(length);
      const read = fs.readSync(fd, buffer, 0, length, size - length);
      return buffer.subarray(0, read).toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return "";
  }
}

function dirExists(fs, dir) {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

// process-terminal.json is pi-subagents' proof that the runner process is gone
// (src/runs/background/process-terminal.ts): a non-zero runner exit or a kill
// signal means the run died, whatever status.json last said.
function runnerCrashed(fs, run) {
  const proof = readJsonFile(fs, run.asyncDir, PROCESS_TERMINAL_FILE);
  if (!proof || proof.state !== "observed" || !Array.isArray(proof.instances)) return false;
  return proof.instances.some(
    (instance) =>
      instance &&
      instance.kind === "runner" &&
      ((typeof instance.exitCode === "number" && instance.exitCode !== 0) ||
        (typeof instance.signal === "string" && instance.signal !== "")),
  );
}

function runStateOf(status) {
  return status && typeof status === "object" && typeof status.state === "string"
    ? status.state
    : undefined;
}

// Child tool calls go through the bundle's own classifier (the patch injects
// its minified name); the default mirrors the spec's minimal mapping so unit
// tests stay self-contained.
function defaultClassify(toolName, args) {
  const a = args && typeof args === "object" ? args : {};
  if (toolName === "bash" && typeof a.command === "string") {
    return { type: "command", command: a.command, cwd: typeof a.cwd === "string" ? a.cwd : "." };
  }
  if ((toolName === "edit" || toolName === "write") && typeof a.path === "string") {
    return {
      type: "fileChange",
      changes: [
        {
          path: a.path,
          kind: toolName === "write" ? "add" : "update",
          ...(typeof a.newText === "string" ? { newText: a.newText } : {}),
          ...(typeof a.oldText === "string" ? { oldText: a.oldText } : {}),
        },
      ],
    };
  }
  return { type: "tool", tool: toolName, args };
}

function delegationStatusOf(status) {
  return status === "complete" ? "completed" : "failed";
}

export function createDelegationWatcher({
  emit,
  classify = defaultClassify,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  turnQuietMs = DEFAULT_TURN_QUIET_MS,
  progressIntervalMs = DEFAULT_PROGRESS_INTERVAL_MS,
}) {
  if (typeof emit !== "function") throw new Error("createDelegationWatcher: emit must be a function");
  const fs = builtinFs();
  const runs = new Map(); // callId → run state
  let turnOpen = false;
  let disposed = false;
  let syntheticTurnPending = false;
  let suppressSyntheticTurn = false;
  let quietTimer = null;
  let progressTimer = null;

  // A live run needs a turn home for its child items: opens attach to the
  // current-or-last turn, closes need an open turn. Whenever the spawning turn
  // closes (or the watcher needs a turn while the thread is idle), the watcher
  // takes over a synthetic background turn and releases it again once the run
  // goes quiet or settles (closeQuietTurn/settle).
  function openSyntheticTurn() {
    send({ kind: "turn.open" });
    for (const run of runs.values()) run.syntheticTurn = true;
    touchQuietWindow();
  }

  function touchQuietWindow() {
    if (quietTimer !== null) clearTimeout(quietTimer);
    quietTimer = setTimeout(closeQuietTurn, turnQuietMs);
    quietTimer.unref?.();
  }

  function clearQuietWindow() {
    if (quietTimer === null) return;
    clearTimeout(quietTimer);
    quietTimer = null;
  }

  // A quiet child (long tool call) must not keep the thread busy: close the
  // turn and let thread-scoped progress carry the delegation until the next
  // child event batch reopens it.
  function closeQuietTurn() {
    quietTimer = null;
    if (disposed || !turnOpen) return;
    if (![...runs.values()].some((run) => run.syntheticTurn)) return; // a host turn
    suppressSyntheticTurn = true;
    send({ kind: "turn.boundary", status: "completed" });
    suppressSyntheticTurn = false;
  }

  // The host turn boundary is observed while the transport is still sending
  // that very batch, so the synthetic turn has to be requested after it lands —
  // otherwise turn.open would reuse the turn that is about to close.
  function scheduleSyntheticTurn() {
    if (syntheticTurnPending) return;
    syntheticTurnPending = true;
    queueMicrotask(() => {
      syntheticTurnPending = false;
      if (disposed || runs.size === 0 || turnOpen) return;
      openSyntheticTurn();
    });
  }

  function observeDelta(delta) {
    if (!delta || typeof delta !== "object") return;
    if (delta.kind === "turn.open") {
      turnOpen = true;
      // Whoever opens the turn owns it now: a host turn started while a child
      // runs (a user follow-up mid-run) must not be closed by our stale run
      // flags — neither by the quiet window nor by settle. openSyntheticTurn
      // re-arms the flags and the quiet window after its own turn.open lands.
      for (const run of runs.values()) run.syntheticTurn = false;
      clearQuietWindow();
      return;
    }
    if (delta.kind === "turn.boundary" || delta.kind === "session.ended" || delta.kind === "session.reset") {
      turnOpen = false;
      // whatever closes the open turn also closes ours
      for (const run of runs.values()) run.syntheticTurn = false;
      if (delta.kind === "turn.boundary" && !suppressSyntheticTurn) scheduleSyntheticTurn();
    }
  }

  function send(delta) {
    emit(delta);
    observeDelta(delta);
  }

  // The bridge streams the host's own deltas through the same path, so the
  // patched sendThreadDeltas forwards them here: it keeps turnOpen honest for
  // parent turns the watcher never emits itself.
  function observeHostDeltas(deltas) {
    if (disposed || !Array.isArray(deltas)) return;
    for (const delta of deltas) observeDelta(delta);
  }

  function shapeFor(event) {
    try {
      const shape = classify(event.toolName, event.args);
      if (shape && typeof shape === "object" && typeof shape.type === "string") return shape;
    } catch {
      // fall through to the default classifier
    }
    return defaultClassify(event.toolName, event.args);
  }

  function delegationShape(run) {
    const shape = run.shape && typeof run.shape === "object" ? run.shape : {};
    return {
      type: "delegation",
      childRef: run.callId,
      label: typeof shape.label === "string" ? shape.label : "subagent",
      background: true,
    };
  }

  function childKey(run, childCallId) {
    return { providerItemId: `${run.runId}:${childCallId}`, parentRef: run.callId };
  }

  function openChild(run, event, batch) {
    const childCallId = typeof event.toolCallId === "string" ? event.toolCallId : null;
    if (childCallId === null || typeof event.toolName !== "string") return;
    const key = childKey(run, childCallId);
    const item = shapeFor(event);
    run.openChildren.set(childCallId, { key, item });
    batch.push({ kind: "item.open", key, item, attach: "currentOrLast" });
  }

  function closeChild(run, event, batch, status) {
    const childCallId = typeof event.toolCallId === "string" ? event.toolCallId : null;
    if (childCallId === null) return;
    const started = run.openChildren.get(childCallId);
    if (!started) return; // never opened here: no delta to close
    run.openChildren.delete(childCallId);
    const failed = status === "failed" || (event.result && event.result.isError === true);
    batch.push({
      kind: "item.close",
      key: started.key,
      status: failed ? "failed" : "completed",
      ...(failed ? { exitCode: 1 } : {}),
      resultText: summaryFromResult(event.result),
      item: started.item,
    });
  }

  function progressDelta(run) {
    return {
      kind: "item.progress",
      key: { providerItemId: run.callId },
      snapshot: {
        ...delegationShape(run),
        summary: `${run.stepsDone} step${run.stepsDone === 1 ? "" : "s"} done${
          run.openChildren.size > 0 ? `, ${run.openChildren.size} running` : ""
        }`,
      },
    };
  }

  function emitLiveProgress() {
    if (disposed) return;
    for (const run of runs.values()) {
      if (!run.done) send(progressDelta(run));
    }
  }

  function stopWatching(run) {
    if (run.timer !== null) clearInterval(run.timer);
    run.timer = null;
    try {
      run.watcher?.close();
    } catch {
      // already closed
    }
    run.watcher = null;
  }

  function forgetRegistration(callId) {
    const registrations = globalThis.__piDelegationRegistrations;
    if (registrations instanceof Map) registrations.delete(callId);
  }

  function emitBatch(run, batch) {
    const needsTurn = batch.some(
      (delta) => (delta.kind === "item.open" || delta.kind === "item.close") && delta.key?.parentRef !== undefined,
    );
    if (needsTurn && !turnOpen) openSyntheticTurn();
    for (const delta of batch) send(delta);
    if (needsTurn && turnOpen && [...runs.values()].some((other) => other.syntheticTurn)) touchQuietWindow();
  }

  function appendRunClose(run, status, batch) {
    for (const [childCallId] of run.openChildren) {
      // a child still running when the run settles never gets its own end event
      closeChild(run, { toolCallId: childCallId }, batch, status);
    }
    const runStatus = readJsonFile(fs, run.asyncDir, STATUS_FILE);
    const summary = summaryFromRun(runStatus, readOutputTail(fs, run));
    batch.push({
      kind: "item.close",
      key: { providerItemId: run.callId },
      status,
      item: { ...delegationShape(run), summary },
    });
  }

  function settle(run, status) {
    stopWatching(run);
    run.done = true;
    runs.delete(run.callId);
    forgetRegistration(run.callId);
    if (runs.size === 0) {
      clearQuietWindow();
      if (progressTimer !== null) clearInterval(progressTimer);
      progressTimer = null;
    }
    // The synthetic turn belongs to the runs, not to one of them: close it when
    // the delegation and its children are down and no sibling run still needs
    // it. A host turn is never closed here. Settling is reported on the batch's
    // item.close, so a skipped boundary leaves nothing dangling.
    if (run.syntheticTurn && turnOpen && runs.size === 0) {
      send({ kind: "turn.boundary", status });
      run.syntheticTurn = false;
    }
  }

  function tick(run) {
    if (disposed || run.done) return;
    // pi-subagents retention removes finished run dirs. A dir that was there
    // when the run was registered (or turned up later) and is gone now means
    // no further events are coming: detach quietly, the run dir owns the run.
    if (!dirExists(fs, run.asyncDir)) {
      if (run.dirSeen) unregister(run.callId);
      return;
    }
    run.dirSeen = true;
    const batch = [];
    let terminal;
    try {
      for (const event of readNewEvents(fs, run)) {
        if (!event || typeof event !== "object") continue;
        switch (event.type) {
          case "tool_execution_start":
            openChild(run, event, batch);
            break;
          case "tool_execution_end":
            closeChild(run, event, batch);
            run.stepsDone += 1;
            break;
          case "subagent.run.completed":
            terminal ??= delegationStatusOf(event.status);
            break;
          default:
            break; // child texts/thinking/progress are not streamed
        }
      }
      if (terminal === undefined) {
        const state = runStateOf(readJsonFile(fs, run.asyncDir, STATUS_FILE));
        if (state !== undefined && !LIVE_RUN_STATES.has(state)) terminal = delegationStatusOf(state);
      }
      // The crash proof covers a status that still claims live; it must never
      // overrule a completion event that already landed (runner killed in the
      // narrow window between the child's own completion and the next tick).
      if (terminal === undefined && runnerCrashed(fs, run)) terminal = "failed";
    } catch {
      return; // transient run-dir IO: retry on the next tick
    }
    if (batch.length > 0) {
      emitBatch(run, [{ ...progressDelta(run) }, ...batch]);
    }
    if (terminal !== undefined) {
      const closeBatch = [];
      appendRunClose(run, terminal, closeBatch);
      emitBatch(run, closeBatch);
      settle(run, terminal);
    }
  }

  function watchRun(run) {
    run.timer = setInterval(() => tick(run), pollIntervalMs);
    run.timer.unref?.();
    try {
      run.watcher = fs.watch(run.asyncDir, () => tick(run));
      run.watcher.unref?.();
      run.watcher.on?.("error", () => {
        try {
          run.watcher?.close();
        } catch {
          // already closed
        }
        run.watcher = null; // polling keeps the watcher alive
      });
    } catch {
      run.watcher = null; // dir not there yet: the poll interval covers it
    }
    tick(run);
  }

  function register(binding, callId) {
    if (disposed || !binding || typeof binding !== "object") return;
    if (typeof binding.runId !== "string" || typeof binding.asyncDir !== "string") return;
    const id = String(callId);
    if (runs.has(id)) return;
    const run = {
      callId: id,
      runId: binding.runId,
      asyncDir: binding.asyncDir,
      shape: binding.shape,
      offset: 0,
      openChildren: new Map(),
      stepsDone: 0,
      dirSeen: dirExists(fs, binding.asyncDir),
      syntheticTurn: false,
      done: false,
      timer: null,
      watcher: null,
    };
    runs.set(id, run);
    const registrations = (globalThis.__piDelegationRegistrations ??= new Map());
    registrations.set(id, {
      runId: run.runId,
      asyncDir: run.asyncDir,
      mode: typeof binding.mode === "string" ? binding.mode : "",
      toolCallId: id,
      caseVersion: typeof binding.caseVersion === "string" ? binding.caseVersion : "",
      registeredAt: Date.now(),
    });
    if (progressTimer === null) {
      progressTimer = setInterval(emitLiveProgress, progressIntervalMs);
      progressTimer.unref?.();
    }
    watchRun(run);
  }

  function unregister(callId) {
    const id = String(callId);
    const run = runs.get(id);
    if (run) {
      stopWatching(run);
      run.done = true;
      runs.delete(id);
    }
    if (runs.size === 0) {
      clearQuietWindow();
      if (progressTimer !== null) clearInterval(progressTimer);
      progressTimer = null;
    }
    forgetRegistration(id);
  }

  function dispose() {
    disposed = true;
    clearQuietWindow();
    if (progressTimer !== null) clearInterval(progressTimer);
    progressTimer = null;
    for (const run of [...runs.values()]) unregister(run.callId);
  }

  return { register, unregister, dispose, observeHostDeltas };
}

// --- host wiring -----------------------------------------------------------
// The patch points sendThreadDeltas (delta transport to the bridge) at
// __piDelegationObserveDeltas and calls __piDelegationSetHost with the
// bundle's own delta sender and tool classifier, so the watcher reuses the
// host's translation vocabulary instead of reimplementing it.

const watchersByThread = new Map();
let hostHooks = null;

export function __piDelegationSetHost(hooks) {
  hostHooks = hooks;
}

export function __piDelegationObserveDeltas(threadId, deltas) {
  if (!Array.isArray(deltas)) return;
  watchersByThread.get(threadId)?.observeHostDeltas(deltas);
  // thread/stop ends the provider session; the run dirs outlive it, but nobody
  // is left to render their deltas, so the watchers go with the session.
  if (deltas.some((delta) => delta && delta.kind === "session.ended")) {
    __piDelegationDisposeThread(threadId);
  }
}

function watcherFor(threadId) {
  const existing = watchersByThread.get(threadId);
  if (existing) return existing;
  if (!hostHooks || typeof hostHooks.sendThreadDeltas !== "function") {
    // Without the transport the watcher could only collect deltas nobody sees.
    throw new Error(
      "pi-delegation: host wiring missing (expected __piDelegationSetHost from scripts/patch-host.mjs) — restore pristine dist/host.js and re-run the patch",
    );
  }
  const watcher = createDelegationWatcher({
    emit: (delta) => hostHooks.sendThreadDeltas(threadId, [delta]),
    classify: (toolName, args) => hostHooks.classify(toolName, args),
  });
  watchersByThread.set(threadId, watcher);
  return watcher;
}

// Called from the patched tool_execution_end case block for a background
// subagent launch whose receipt carries a run binding.
export function __piDelegationRegister(binding, toolCallId, threadId, caseVersion) {
  if (typeof threadId !== "string" || threadId === "") return;
  watcherFor(threadId).register({ ...binding, caseVersion }, toolCallId);
}

// The patch calls this from the host's closeThreadSession (thread/stop with
// either intent, thread/discard, session replacement, graceful shutdown), which
// is the one place a provider session for a thread goes away. session.ended
// above only covers the interrupt intent.
// The patch calls this with a second argument (the sentinel literal
// "pi-delegation-session-close-v1") purely as an idempotency marker for the
// regex that injects the call; JS ignores the extra argument by design.
export function __piDelegationDisposeThread(threadId) {
  const watcher = watchersByThread.get(threadId);
  if (!watcher) return;
  watcher.dispose();
  watchersByThread.delete(threadId);
}