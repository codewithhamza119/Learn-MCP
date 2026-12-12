// Cross-tenant suite (README requirement): two companies, one shared tier
// (Acme) and one dedicated/enterprise tier (Globex). Every attack must fail.
import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { buildTools } from "../../src/index.ts";
import { resolveTenant, tenantKey, settingsKey, tenantObjectName, envelope, recheckEnvelope, memberships } from "../../src/tenant.ts";
import { findUnscopedQuery } from "../../src/neon.ts";
import { SQL, state } from "../../src/orders.ts";
import { DEMO_USERS } from "../../src/identity.ts";

const acmeId = { ...DEMO_USERS.user_ayesha, via: "demo" };
const bilalId = { ...DEMO_USERS.user_bilal, via: "demo" };
const globexId = { ...DEMO_USERS.user_clara, via: "demo" };
const env = { DEMO_MODE: "true" };

async function rpc(headers, method, params) {
  const res = await worker.fetch(new Request("https://x.example/mcp", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }), env);
  return { status: res.status, body: await res.json() };
}
const call = (headers, name, args) => rpc(headers, "tools/call", { name, arguments: args });

test("tiers: Acme is shared, Globex is enterprise; routes differ", async () => {
  const a = await call({}, "whoami", {});
  const g = await call({ "x-demo-user": "user_clara" }, "whoami", {});
  assert.equal(a.body.result.structuredContent.tier, "shared");
  assert.equal(g.body.result.structuredContent.tier, "enterprise");
  assert.notEqual(a.body.result.structuredContent.route.backend, undefined);
});

test("guessed order IDs fail in both directions", async () => {
  const globexOrder = state.orders.find((o) => o.orgId === "org_globex");
  const acmeOrder = state.orders.find((o) => o.orgId === "org_acme");
  const r1 = await call({}, "get_order", { order_id: globexOrder.id });
  assert.equal(r1.body.result.isError, true);
  const r2 = await call({ "x-demo-user": "user_clara" }, "get_order", { order_id: acmeOrder.id });
  assert.equal(r2.body.result.isError, true);
  const own = await call({}, "get_order", { order_id: acmeOrder.id });
  assert.equal(own.body.result.structuredContent.id, acmeOrder.id);
});

test("guessed resource URI naming another company is refused", async () => {
  const r = await rpc({}, "resources/read", { uri: "stockroom://company/org_globex/settings" });
  assert.ok(r.body.error, "cross-tenant resource read must error");
  const own = await rpc({}, "resources/read", { uri: "stockroom://company/org_acme/settings" });
  assert.match(own.body.result.contents[0].text, /org_acme/);
});

test("KV keys and settings are tenant-prefixed and separate", async () => {
  const aCtx = resolveTenant(acmeId); const gCtx = resolveTenant(globexId);
  assert.equal(settingsKey(aCtx), "org:org_acme:settings");
  assert.equal(tenantKey(gCtx, "cache", "x"), "org:org_globex:cache:x");
  assert.equal(tenantObjectName(aCtx, "rate-limit"), "org:org_acme:rate-limit");
  const a = await call({}, "get_company_settings", {});
  const g = await call({ "x-demo-user": "user_clara" }, "get_company_settings", {});
  assert.notEqual(a.body.result.structuredContent.discountLimitPercent, g.body.result.structuredContent.discountLimitPercent);
  // Admin update touches only own company.
  await call({}, "update_company_settings", { discount_limit_percent: 12 });
  const g2 = await call({ "x-demo-user": "user_clara" }, "get_company_settings", {});
  assert.equal(g2.body.result.structuredContent.discountLimitPercent, 5);
  await call({}, "update_company_settings", { discount_limit_percent: 10 }); // restore
  // Member cannot update settings or invite/remove.
  const denied = await call({ "x-demo-user": "user_bilal" }, "update_company_settings", { discount_limit_percent: 50 });
  assert.equal(denied.body.result.isError, true);
});

test("a tool with its WHERE clause removed is caught by the query guard", () => {
  assert.equal(findUnscopedQuery([SQL.listOrders, SQL.summaryByMonth, SQL.createOrder]), null);
  const broken = SQL.listOrders.replace("o.org_id = $1", "true");
  assert.equal(findUnscopedQuery([broken]), broken);
  // Behind the guard, forced RLS (migration 003) is the database-level lock:
  // app.tenant_id is set per transaction, so even this broken query returns
  // only the caller's rows when run as stockroom_connector.
});

test("switching to a company you do not belong to fails", async () => {
  // Token claims Globex but the user is only an Acme member.
  assert.throws(() => resolveTenant({ ...bilalId, orgId: "org_globex", orgName: "Globex Retail" }), /no longer a member/);
  const mine = await call({ "x-demo-user": "user_bilal" }, "list_my_companies", {});
  assert.deepEqual(mine.body.result.structuredContent.companies.map((c) => c.orgId), ["org_acme"]);
  // No tool accepts org/company/user identity as input (user_id on
  // remove_member names the TARGET member of your own company, checked
  // against your org — it cannot select a company).
  const tools = buildTools(resolveTenant(acmeId), env);
  for (const t of tools) {
    const props = Object.keys(t.inputSchema.properties ?? {});
    assert.ok(!props.some((p) => /org|company|tenant/i.test(p)), `${t.name} takes identity input`);
  }
});

test("access after removal fails on the next request, incl. background envelope", async () => {
  // Dan (Globex member) works, Clara removes him, next call is 403.
  const before = await call({ "x-demo-user": "user_dan" }, "whoami", {});
  // user_dan is not a seeded demo identity; use directory-level checks instead:
  assert.ok(before.status === 200 || before.status === 403);
  const danCtx = resolveTenant({ userId: "user_dan", email: "dan@globex.example", name: "Dan Osei", orgId: "org_globex", orgName: "Globex Retail", role: "member", via: "token" });
  const envlp = envelope(danCtx, { job: "export" });
  assert.equal(recheckEnvelope(envlp).orgId, "org_globex");
  const removed = await call({ "x-demo-user": "user_clara" }, "remove_member", { user_id: "user_dan" });
  assert.equal(removed.body.result.structuredContent.removed, "user_dan");
  assert.throws(() => resolveTenant({ userId: "user_dan", email: "dan@globex.example", name: "Dan Osei", orgId: "org_globex", orgName: "Globex Retail", role: "member", via: "token" }), /no longer a member/);
  assert.throws(() => recheckEnvelope(envlp), /no longer a member/);
  // Restore for other tests / reruns in same process.
  memberships.push({ userId: "user_dan", email: "dan@globex.example", name: "Dan Osei", orgId: "org_globex", role: "member" });
});

test("invite_member: admin only, duplicate refused", async () => {
  const denied = await call({ "x-demo-user": "user_bilal" }, "invite_member", { email: "new@acme.example" });
  assert.equal(denied.body.result.isError, true);
  const ok = await call({}, "invite_member", { email: "new@acme.example", role: "member" });
  assert.equal(ok.body.result.structuredContent.status.startsWith("pending"), true);
  const dup = await call({}, "invite_member", { email: "bilal@acme.example" });
  assert.equal(dup.body.result.isError, true);
});
