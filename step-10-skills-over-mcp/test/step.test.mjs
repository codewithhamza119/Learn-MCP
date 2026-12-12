import { test } from "node:test";
import assert from "node:assert/strict";
import { rpc, call, health } from "./helper.mjs";

test("health + initialize advertise skills extension", async () => {
  const h = await health(); assert.equal(h.ok, true);
  const init = await rpc("initialize");
  assert.ok(init.result.capabilities.extensions["io.modelcontextprotocol/skills"]);
});
test("skills/list: shared + own playbook, cacheScope private", async () => {
  const { result } = await rpc("skills/list", {}, { org: "org-a" });
  assert.equal(result.cacheScope, "private");
  assert.deepEqual(result.skills.map(s => s.name), ["monthly-sales-review", "company-playbook"]);
  assert.ok(result.skills.every(s => s.cacheScope === "private"));
});
test("tenant isolation: playbook differs per company, shared skill has no company data", async () => {
  await call("update_company_playbook", { monthlyTargetUsd: 11111, productTerms: "Org A secret terms" }, { org: "org-a", role: "admin" });
  const a = await rpc("skills/get", { name: "company-playbook" }, { org: "org-a" });
  const b = await rpc("skills/get", { name: "company-playbook" }, { org: "org-b" });
  assert.match(a.result.content, /Org A secret terms/);
  assert.doesNotMatch(b.result.content, /Org A secret terms/);
  assert.match(b.result.content, /org-b/);
  const shared = await rpc("skills/get", { name: "monthly-sales-review" }, { org: "org-b" });
  assert.doesNotMatch(shared.result.content, /Org A|11111/);
  assert.equal(a.result.cacheScope, "private");
});
test("resources/read serves own playbook only", async () => {
  const r = await rpc("resources/read", { uri: "skill://company-playbook" }, { org: "org-b" });
  assert.match(r.result.contents[0].text, /org-b/);
  assert.doesNotMatch(r.result.contents[0].text, /secret terms/);
});
test("staff cannot update playbook; version changes on update", async () => {
  const denied = await call("update_company_playbook", { monthlyTargetUsd: 1 }, { org: "org-a", role: "staff" });
  assert.equal(denied.isError, true);
  const before = (await rpc("skills/list", {}, { org: "org-a" })).result.skills[1].version;
  await call("update_company_playbook", { monthlyTargetUsd: 22222 }, { org: "org-a", role: "manager" });
  const after = (await rpc("skills/list", {}, { org: "org-a" })).result.skills[1].version;
  assert.notEqual(before, after);
});
test("sales_summary is company-scoped", async () => {
  const a = await call("sales_summary", { month: "2026-11" }, { org: "org-a" });
  assert.equal(a.data.orgId, "org-a"); assert.ok(a.data.totalUsd > 0);
});
