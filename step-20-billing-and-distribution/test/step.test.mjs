import { test } from "node:test";
import assert from "node:assert/strict";
import { call, health, worker } from "./helper.mjs";
import { handleStripeEvent } from "./.bundle.mjs";

test("health: stripe not configured, said plainly", async () => {
  const h = await health();
  assert.match(h.stripe, /not-configured/);
  assert.equal(h.usageCounter, "fallback-in-memory");
});
test("plans + get_my_plan show usage", async () => {
  const plans = await call("list_plans", {}, { org: "org-a" });
  assert.deepEqual(plans.data.plans.map(p => p.id), ["free", "pro", "business"]);
  await call("sales_summary", {}, { org: "org-a" });
  const mine = await call("get_my_plan", {}, { org: "org-a" });
  assert.equal(mine.data.plan.id, "free");
  assert.equal(mine.data.usageThisMonth, 1);
  assert.equal(mine.data.stripeConfigured, false);
});
test("checkout fallback is honest: no fake link, plan unchanged; staff refused", async () => {
  const staff = await call("create_checkout_session", { planId: "pro" }, { org: "org-a", role: "staff" });
  assert.equal(staff.isError, true);
  const admin = await call("create_checkout_session", { planId: "pro" }, { org: "org-a", role: "admin" });
  assert.equal(admin.data.configured, false);
  assert.equal(admin.data.checkoutUrl, null);
  assert.match(admin.data.note, /No payment has been taken/);
  const mine = await call("get_my_plan", {}, { org: "org-a" });
  assert.equal(mine.data.plan.id, "free");
});
test("limit enforcement per company; other company unaffected", async () => {
  for (let i = 0; i < 100; i++) {
    const r = await call("sales_summary", {}, { org: "org-count" });
    assert.equal(r.isError, false);
  }
  const blocked = await call("sales_summary", {}, { org: "org-count" });
  assert.equal(blocked.isError, true);
  assert.match(blocked.text, /Monthly limit reached/);
  // Exempt tools still work so the company can upgrade; other company unaffected.
  const a = await call("get_my_plan", {}, { org: "org-count" });
  assert.equal(a.data.usageThisMonth, 100);
  const b = await call("sales_summary", {}, { org: "org-other" });
  assert.equal(b.isError, false);
});
test("webhook events: upgrade own company only, duplicates + out-of-order ignored, cancel stops queued work", async () => {
  const evt = { id: "evt_1", type: "checkout.session.completed", created: 1000,
    data: { object: { metadata: { orgId: "org-up", planId: "pro" } } } };
  assert.equal(handleStripeEvent(evt).handled, true);
  assert.equal(handleStripeEvent(evt).handled, false); // duplicate
  const mine = await call("get_my_plan", {}, { org: "org-up" });
  assert.equal(mine.data.plan.id, "pro");
  const other = await call("get_my_plan", {}, { org: "org-not-up" });
  assert.equal(other.data.plan.id, "free"); // session for one company cannot change another
  const stale = { id: "evt_0", type: "checkout.session.completed", created: 500,
    data: { object: { metadata: { orgId: "org-up", planId: "business" } } } };
  assert.equal(handleStripeEvent(stale).handled, false); // out of order
  const cancel = { id: "evt_2", type: "customer.subscription.deleted", created: 2000,
    data: { object: { metadata: { orgId: "org-up" } } } };
  assert.equal(handleStripeEvent(cancel).handled, true);
  const after = await call("get_my_plan", {}, { org: "org-up" });
  assert.equal(after.data.plan.id, "free");
});
test("webhook route refuses unverified events when secret unset (501), bad signature 400", async () => {
  const res = await worker.fetch(new Request("https://test.local/webhooks/stripe", {
    method: "POST", body: "{}" }), {});
  assert.equal(res.status, 501);
  const res2 = await worker.fetch(new Request("https://test.local/webhooks/stripe", {
    method: "POST", headers: { "stripe-signature": "t=1,v1=deadbeef" }, body: "{}" }),
    { STRIPE_WEBHOOK_SECRET: "whsec_test" });
  assert.equal(res2.status, 400);
});
test("costly action asks confirmation first", async () => {
  const ask = await call("request_costly_action", { action: "buy ads" }, { org: "org-a" });
  assert.equal(ask.data.confirmationRequired, true);
  const done = await call("request_costly_action", { action: "buy ads", confirm: true }, { org: "org-a" });
  assert.equal(done.data.done, true);
});
