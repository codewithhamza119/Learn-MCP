import { test } from "node:test";
import assert from "node:assert/strict";
import { call, health } from "./helper.mjs";

test("health reports fallback-runner honestly", async () => {
  const h = await health(); assert.equal(h.workflow, "fallback-runner");
});
test("report runs, waits for approval, publishes after approve", async () => {
  const start = await call("start_sales_report", { year: 2026 }, { org: "org-a", user: "mgr1" });
  assert.equal(start.data.mode, "fallback-runner");
  const st = await call("get_report_status", { runId: start.data.runId }, { org: "org-a" });
  assert.equal(st.data.status, "awaiting_approval");
  const ap = await call("approve_report", { runId: start.data.runId }, { org: "org-a", user: "mgr1", role: "manager" });
  assert.equal(ap.data.status, "published");
  const done = await call("get_report_status", { runId: start.data.runId }, { org: "org-a" });
  assert.equal(done.data.report.published, true);
  assert.equal(done.data.report.months.length, 12);
  assert.ok(done.data.report.totalUsd > 0);
});
test("tenant isolation: another company cannot see or approve the run", async () => {
  const start = await call("start_sales_report", { year: 2026 }, { org: "org-a", user: "mgr1" });
  const other = await call("get_report_status", { runId: start.data.runId }, { org: "org-b" });
  assert.equal(other.isError, true);
  const ap = await call("approve_report", { runId: start.data.runId }, { org: "org-b", role: "manager" });
  assert.equal(ap.isError, true);
});
test("staff cannot approve", async () => {
  const start = await call("start_sales_report", { year: 2025 }, { org: "org-a", user: "mgr1" });
  const ap = await call("approve_report", { runId: start.data.runId }, { org: "org-a", role: "staff" });
  assert.equal(ap.isError, true);
});
test("authority at publish time: approver demoted between approval and publish => not published", async () => {
  const start = await call("start_sales_report", { year: 2026 }, { org: "org-demote", user: "boss" });
  // Demote the approver BEFORE the publish step re-checks authority.
  await call("set_user_role", { userId: "boss", role: "staff" }, { org: "org-demote", user: "admin1", role: "admin" });
  const ap = await call("approve_report", { runId: start.data.runId }, { org: "org-demote", user: "boss", role: "manager" });
  assert.equal(ap.data.status, "failed");
  assert.match(ap.data.error, /no longer has publish authority/);
  const st = await call("get_report_status", { runId: start.data.runId }, { org: "org-demote" });
  assert.equal(st.data.report, null);
});
