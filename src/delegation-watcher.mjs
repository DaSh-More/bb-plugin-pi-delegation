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
// Child items need a turn home: the BB delta assembler requires a turn for
// non-thread-attached items and rejects closes without one
// (provider-bridge-protocol/src/assembler/delta-assembler.ts). So while a run is
// live the watcher holds the turn open the way claude-code does for backgrounded
// tasks (holdTurnForBackgroundWork): the host's turn boundary is replaced by
// `turn.mainRun state:idle`, which keeps the delegation rendering as running
// (BB renders the items of a closed turn as "interrupted") while BB hands the
// thread's input back — the server dispatches queued messages on mainRun idle
// inside an open turn. The turn closes when the last run settles, and a host
// main run that starts in the held turn resumes it (claude-code resumeMainRun).
import { summaryFromRun, summaryFromResult } from "./delegation-shapes.mjs";

const DEFAULT_POLL_INTERVAL_MS = 1000;
// Thread-scoped delegation progress cadence, so the card keeps showing the live
// step count while the child is quiet.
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
  progressIntervalMs = DEFAULT_PROGRESS_INTERVAL_MS,
  // The host opens its turn before a background launch registers, so the
  // watcher is born inside a turn it never saw open (host wiring passes true).
  hostTurnOpen = false,
}) {
  if (typeof emit !== "function") throw new Error("createDelegationWatcher: emit must be a function");
  const fs = builtinFs();
  const runs = new Map(); // callId → run state
  let turnOpen = hostTurnOpen;
  // The open turn's main run is held idle by a live background run
  // (claude-code mainRunIdle): the turn stays open, only the input is free.
  let held = false;
  // Deltas the watcher sends itself come back through the transport tap; they
  // are observed here already and must not be read as host turn movement again.
  let emittingSelf = false;
  let disposed = false;
  let progressTimer = null;

  // claude-code holdTurnForBackgroundWork: the main run is over, the background
  // work is not. Keep the turn open (its items would render as "interrupted" in
  // a closed turn) and release only the input through mainRun idle — the server
  // dispatches queued messages on that state even inside an open turn.
  function holdMainRun() {
    if (held) return;
    send({ kind: "turn.mainRun", state: "idle" });
  }

  // claude-code resumeMainRun: a main run starts in the held turn (a user
  // follow-up mid-run) — the thread is busy again, in the same turn, until its
  // own boundary arrives.
  function resumeMainRun() {
    if (!held) return;
    send({ kind: "turn.mainRun", state: "running" });
  }

  // A run needs a turn home and the thread has none (idle thread, or the host
  // turn was already closed): open a background turn and hold it.
  function openBackgroundTurn() {
    send({ kind: "turn.open" });
    holdMainRun();
  }

  // The background work is down: release the turn we held so the thread can go
  // idle. A turn the host owns while its own main run runs is never released
  // here — its own boundary owns it (C1).
  function releaseHeldTurn(status) {
    if (disposed || !turnOpen || !held) return;
    send({ kind: "turn.boundary", status });
  }

  function observeDelta(delta) {
    if (!delta || typeof delta !== "object") return;
    if (delta.kind === "turn.open") {
      // Whoever opens the turn owns the main run now: a host turn started while
      // a child runs must not be closed by our stale hold — neither by settle
      // nor by the boundary of the turn it replaces.
      turnOpen = true;
      held = false;
      return;
    }
    if (delta.kind === "turn.mainRun") {
      held = delta.state === "idle";
      return;
    }
    if (
      delta.kind === "turn.boundary" ||
      delta.kind === "session.ended" ||
      delta.kind === "session.reset" ||
      // a provider error that settles the turn closes it in the assembler
      (delta.kind === "provider.error" && delta.settlesTurn === true)
    ) {
      turnOpen = false;
      held = false;
    }
  }

  function send(delta) {
    emittingSelf = true;
    try {
      emit(delta);
    } finally {
      emittingSelf = false;
    }
    observeDelta(delta);
  }

  // The bridge streams the host's own deltas through the same transport, so the
  // patched sendThreadDeltas hands every host batch here and sends the returned
  // one (scripts/patch-host.mjs). Returns the batch to forward: while a run is
  // live, a host turn boundary is replaced by mainRun idle
  // (holdTurnForBackgroundWork) instead of closing the turn.
  function observeHostDeltas(deltas) {
    if (disposed || !Array.isArray(deltas) || emittingSelf) return deltas;
    const forwarded = [];
    for (const delta of deltas) {
      if (!delta || typeof delta !== "object") {
        forwarded.push(delta);
        continue;
      }
      if (delta.kind === "turn.open") {
        resumeMainRun();
        observeDelta(delta);
        forwarded.push(delta);
        continue;
      }
      if (delta.kind === "turn.boundary" && runs.size > 0) {
        // The boundary proves the turn was open even when the watcher was
        // created after its turn.open (registration happens inside the spawning
        // tool call), so the hold does not depend on having seen it.
        turnOpen = true;
        holdMainRun(); // dropped: the turn stays open, only the input is freed
        continue;
      }
      forwarded.push(delta);
      observeDelta(delta);
    }
    return forwarded;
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
    if (needsTurn && !turnOpen) openBackgroundTurn();
    for (const delta of batch) send(delta);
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
      if (progressTimer !== null) clearInterval(progressTimer);
      progressTimer = null;
      // The held turn belongs to the runs, not to one of them: release it when
      // the delegation and its children are down and no sibling run still needs
      // it. Settling is reported on the batch's item.close, so a skipped
      // boundary leaves nothing dangling.
      releaseHeldTurn(status);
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
      if (progressTimer !== null) clearInterval(progressTimer);
      progressTimer = null;
      // A run that detached (its dir vanished) takes its held turn with it: an
      // orphan hold would leave the thread "running" with nothing to render.
      releaseHeldTurn("completed");
    }
    forgetRegistration(id);
  }

  function dispose() {
    disposed = true;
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

// The patch (sendThreadDeltas tap) assigns the return value back onto the batch
// it is about to send: the watcher drops the host turn boundary it holds and
// injects its own turn.mainRun deltas. Calls carry a third argument (the
// sentinel literal "pi-delegation-observe-v2") purely as an idempotency marker
// for the regex that injects the tap; JS ignores it.
export function __piDelegationObserveDeltas(threadId, deltas) {
  if (!Array.isArray(deltas)) return deltas;
  const watcher = watchersByThread.get(threadId);
  const forwarded = watcher ? watcher.observeHostDeltas(deltas) : deltas;
  // thread/stop ends the provider session; the run dirs outlive it, but nobody
  // is left to render their deltas, so the watchers go with the session.
  if (deltas.some((delta) => delta && delta.kind === "session.ended")) {
    __piDelegationDisposeThread(threadId);
  }
  return forwarded;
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
    // Registration runs inside the spawning tool call, i.e. inside an open host
    // turn: child items attach to that turn (no background turn — and no
    // mainRun idle while the parent's own run is still going).
    hostTurnOpen: true,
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