// Pure shape/summary helpers for the pi delegation bridge.
// Inlined into dist/host.js by scripts/patch-host.mjs — keep this module
// dependency-free (no imports) so the inlined copy stays self-contained.

const SUMMARY_LIMIT = 2000;
const LABEL_LIMIT = 60;

function cap(text) {
  return text.length > SUMMARY_LIMIT ? text.slice(0, SUMMARY_LIMIT) : text;
}

// task args → delegation shape (modelled on claude-code classifyDelegation)
export function delegationShapeFromArgs(toolCallId, args) {
  const a = args && typeof args === "object" ? args : {};
  return {
    type: "delegation",
    childRef: String(toolCallId),
    label: labelFromArgs(a),
    background: a.async !== false,
  };
}

function labelFromArgs(args) {
  if (typeof args.label === "string" && args.label.trim() !== "") return args.label;
  const task = typeof args.task === "string" ? args.task.trim() : "";
  if (task.length <= LABEL_LIMIT) return task || "subagent";
  const cut = task.slice(0, LABEL_LIMIT);
  const lastSpace = cut.lastIndexOf(" ");
  return (lastSpace > 0 ? cut.slice(0, lastSpace) : cut) + "…";
}

// Management calls on the subagent tool (guide/list/status/models/…) reuse
// the same tool name but spawn nothing, so they must stay a generic tool row
// instead of opening a delegation card. Real launches carry task/agent and no
// action.
export function delegationIsManagementCall(args) {
  return !!args && typeof args === "object" && args.action !== undefined;
}

// tool_execution_end result → run binding, or null when there is nothing to watch
export function runBindingFromResult(result) {
  if (!result || typeof result !== "object" || result.isError === true) return null;
  const d = result.details;
  if (!d || typeof d !== "object") return null;
  if (typeof d.runId !== "string" || typeof d.asyncDir !== "string") return null;
  return { runId: d.runId, asyncDir: d.asyncDir, mode: typeof d.mode === "string" ? d.mode : "" };
}

export function summaryFromResult(result) {
  if (typeof result === "string") return cap(result);
  if (!result || typeof result !== "object" || !Array.isArray(result.content)) return "";
  const text = result.content
    .filter((c) => c && c.type === "text" && typeof c.text === "string")
    .map((c) => c.text)
    .join("\n");
  return cap(text);
}

export function summaryFromRun(status, outputTail) {
  const tail = typeof outputTail === "string" ? outputTail : "";
  if (!status || typeof status !== "object") {
    return cap(tail || "subagent run finished (no status available)");
  }
  const head = `state: ${status.state ?? "unknown"}, turns: ${status.turnCount ?? "?"}`;
  return cap(tail ? `${head}\n${tail}` : head);
}
