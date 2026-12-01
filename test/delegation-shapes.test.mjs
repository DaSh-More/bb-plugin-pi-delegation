import { test } from "node:test";
import assert from "node:assert/strict";
import {
  delegationShapeFromArgs,
  runBindingFromResult,
  summaryFromResult,
  summaryFromRun,
  delegationIsManagementCall,
} from "../src/delegation-shapes.mjs";

test("delegationShapeFromArgs: explicit label + async", () => {
  const shape = delegationShapeFromArgs("call-1", {
    task: "посчитай файлы",
    label: "Счёт",
    async: true,
  });
  assert.deepEqual(shape, {
    type: "delegation",
    childRef: "call-1",
    label: "Счёт",
    background: true,
  });
});

test("delegationShapeFromArgs: label falls back to first 60 chars of task at word boundary", () => {
  const task =
    "очень длинное описание задачи которое точно не помещается в шестьдесят символов";
  const shape = delegationShapeFromArgs("call-2", { task });
  assert.ok(shape.label.length <= 60, `label too long: ${shape.label.length}`);
  assert.ok(task.startsWith(shape.label.replace(/…$/, "")));
  assert.ok(!/\s…$/.test(shape.label));
  assert.ok(!shape.label.slice(0, -1).endsWith(" "), "trimmed at word boundary");
});

test("delegationShapeFromArgs: short task used as label verbatim", () => {
  const shape = delegationShapeFromArgs("call-3", { task: "посчитай файлы" });
  assert.equal(shape.label, "посчитай файлы");
});

test("delegationShapeFromArgs: async:false → background false; missing async → background true", () => {
  assert.equal(delegationShapeFromArgs("c", { task: "x", async: false }).background, false);
  assert.equal(delegationShapeFromArgs("c", { task: "x", async: true }).background, true);
  assert.equal(delegationShapeFromArgs("c", { task: "x" }).background, true);
});

test("runBindingFromResult: extracts runId/asyncDir/mode from details", () => {
  const binding = runBindingFromResult({
    content: [{ type: "text", text: "Async: worker [abc]" }],
    details: { mode: "single", runId: "abc", asyncDir: "/tmp/x/abc", asyncId: "abc" },
  });
  assert.deepEqual(binding, { runId: "abc", asyncDir: "/tmp/x/abc", mode: "single" });
});

test("runBindingFromResult: no details → null", () => {
  assert.equal(runBindingFromResult({ content: [{ type: "text", text: "done" }] }), null);
});

test("runBindingFromResult: error result → null", () => {
  assert.equal(
    runBindingFromResult({
      isError: true,
      content: [{ type: "text", text: "boom" }],
      details: { runId: "abc", asyncDir: "/tmp/x/abc", mode: "single" },
    }),
    null,
  );
  assert.equal(runBindingFromResult(null), null);
  assert.equal(runBindingFromResult("text"), null);
});

test("summaryFromResult: joins text content, caps at 2000 chars", () => {
  assert.equal(
    summaryFromResult({ content: [{ type: "text", text: "hello " }, { type: "text", text: "world" }] }),
    "hello \nworld",
  );
  assert.equal(summaryFromResult({ content: [{ type: "image", data: "x" }] }), "");
  const long = summaryFromResult({ content: [{ type: "text", text: "a".repeat(5000) }] });
  assert.equal(long.length, 2000);
});

test("summaryFromRun: includes status head and output tail", () => {
  const s = summaryFromRun({ state: "completed", turnCount: 3 }, "хвост лога");
  assert.ok(s.includes("хвост лога"));
  assert.ok(s.includes("completed"));
  assert.ok(s.length <= 2000);
});

test("summaryFromRun: null status → non-empty placeholder", () => {
  const s = summaryFromRun(null, "");
  assert.ok(typeof s === "string" && s.length > 0);
});

test("delegationIsManagementCall: subagent actions keep the generic tool row", () => {
  assert.equal(delegationIsManagementCall({ action: "guide" }), true);
  assert.equal(delegationIsManagementCall({ action: "status" }), true);
  assert.equal(delegationIsManagementCall({ action: "list" }), true);
  assert.equal(delegationIsManagementCall({ action: "models" }), true);
});

test("delegationIsManagementCall: real launches (task/agent, no action) delegate", () => {
  assert.equal(delegationIsManagementCall({ task: "read five files", agent: "worker" }), false);
  assert.equal(delegationIsManagementCall({ task: "x" }), false);
  assert.equal(delegationIsManagementCall({}), false);
  assert.equal(delegationIsManagementCall(null), false);
});
