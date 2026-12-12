import { test } from "node:test";
import assert from "node:assert/strict";
import { rpc, call, health } from "./helper.mjs";

test("health + initialize advertise tasks", async () => {
  const h = await health(); assert.equal(h.workflow, "fallback-runner");
  const init = await rpc("initialize");
  assert.ok(init.result.capabilities.tasks);
});
test("task lifecycle: working/input_required -> approve -> completed via tasks/get", async () => {
  const created = await call("create_report_task", { year: 2026 }, { org: "org-a", user: "u1" });
  assert.equal(created.data.status, "input_required");
  assert.ok(created.data.progress > 0 && created.data.progress < 100);
  const got = await rpc("tasks/get", { taskId: created.data.taskId }, { org: "org-a" });
  assert.equal(got.result.status, "input_required");
  const ap = await call("approve_task", { taskId: created.data.taskId }, { org: "org-a", role: "manager" });
  assert.equal(ap.data.status, "completed");
  assert.equal(ap.data.progress, 100);
  assert.equal(ap.data.result.published, true);
});
test("tenant isolation: tasks/get and cancel refuse another company", async () => {
  const created = await call("create_report_task", { year: 2026 }, { org: "org-a", user: "u1" });
  const got = await rpc("tasks/get", { taskId: created.data.taskId }, { org: "org-b" });
  assert.ok(got.error);
  const cancel = await rpc("tasks/cancel", { taskId: created.data.taskId }, { org: "org-b" });
  assert.ok(cancel.error);
  const list = await rpc("tasks/list", {}, { org: "org-b" });
  assert.equal(list.result.tasks.length, 0);
});
test("cancel terminates a waiting task", async () => {
  const created = await call("create_report_task", { year: 2026 }, { org: "org-c", user: "u1" });
  const cancelled = await rpc("tasks/cancel", { taskId: created.data.taskId }, { org: "org-c" });
  assert.equal(cancelled.result.status, "cancelled");
});
test("authority: user removed while input_required => task cancelled, not continued", async () => {
  const created = await call("create_report_task", { year: 2026 }, { org: "org-d", user: "victim" });
  assert.equal(created.data.status, "input_required");
  const res = await call("set_membership_status", { userId: "victim", active: false }, { org: "org-d", role: "admin" });
  assert.equal(res.data.tasksCancelled, 1);
  const got = await rpc("tasks/get", { taskId: created.data.taskId }, { org: "org-d" });
  assert.equal(got.result.status, "cancelled");
  assert.equal(got.result.result, null);
});
test("fallback tools + widget resource exist", async () => {
  const start = await call("start_sales_report", { year: 2026 }, { org: "org-e", user: "u1" });
  const st = await call("get_report_status", { runId: start.data.runId }, { org: "org-e" });
  assert.equal(st.data.taskId, start.data.runId);
  const widget = await rpc("resources/read", { uri: "ui://task-status" }, { org: "org-e" });
  assert.match(widget.result.contents[0].text, /Task Status/);
});
