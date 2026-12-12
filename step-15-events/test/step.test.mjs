import { test } from "node:test";
import assert from "node:assert/strict";
import { rpc, call, health } from "./helper.mjs";
import { deliverEvent } from "./.bundle.mjs";

test("health reports fallback modes honestly", async () => {
  const h = await health();
  assert.equal(h.events, "fallback-inline");
  assert.equal(h.durableObjects, "fallback-in-memory");
});
test("create_order emits order.created with minimal payload + unique id", async () => {
  await call("subscribe_events", { types: ["order.created", "sales.threshold_reached"] }, { org: "org-a", user: "u1" });
  const r = await call("create_order", { customerName: "Acme", totalUsd: 250 }, { org: "org-a", user: "u1" });
  assert.equal(r.data.eventsEmitted[0].type, "order.created");
  const recent = await call("list_recent_events", {}, { org: "org-a" });
  const evt = recent.data.events.find(e => e.id === r.data.eventsEmitted[0].id);
  assert.deepEqual(Object.keys(evt.data).sort(), ["customerName", "orderId", "totalUsd"]);
});
test("threshold event fires once per company per month", async () => {
  const r1 = await call("create_order", { customerName: "Big", totalUsd: 20000 }, { org: "org-thr", user: "u1" });
  assert.ok(r1.data.eventsEmitted.some(e => e.type === "sales.threshold_reached"));
  const r2 = await call("create_order", { customerName: "Big2", totalUsd: 20000 }, { org: "org-thr", user: "u1" });
  assert.ok(!r2.data.eventsEmitted.some(e => e.type === "sales.threshold_reached"));
});
test("tenant isolation: events and subscriptions never cross companies", async () => {
  await call("create_order", { customerName: "SecretCo", totalUsd: 999 }, { org: "org-secret", user: "u1" });
  const other = await call("list_recent_events", {}, { org: "org-b" });
  assert.ok(!other.data.events.some(e => e.orgId === "org-secret"));
  const subs = await call("list_subscriptions", {}, { org: "org-b", user: "u1" });
  assert.deepEqual(subs.data.types, []);
  const viaRpc = await rpc("events/list", {}, { org: "org-b" });
  assert.ok(!viaRpc.result.events.some(e => e.orgId === "org-secret"));
});
test("events/subscribe extension method works; dedupe by event id", async () => {
  const sub = await rpc("events/subscribe", { types: ["order.created"] }, { org: "org-x", user: "u1" });
  assert.deepEqual(sub.result.subscribed, ["order.created"]);
  const evt = { id: "evt_dup_test", type: "order.created", orgId: "org-x", occurredAt: new Date().toISOString(), data: {} };
  assert.equal((await deliverEvent(evt)).delivered, true);
  const dup = await deliverEvent(evt);
  assert.equal(dup.delivered, false); assert.equal(dup.duplicate, true);
});
test("support status is honest", async () => {
  const s = await call("get_event_support", {}, { org: "org-a" });
  assert.match(s.data.clientSupport, /Partial/);
  assert.match(s.data.delivery, /fallback/);
});
