// Step 17 unit tests: one function at a time, no MCP transport.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  redact,
  logEvent,
  logBuffer,
  Metrics,
  RateLimiter,
  rateLimitPerMin,
  RecordStore,
  validateCreateRecord,
  ToolError,
  authenticate,
  timingSafeEqual,
} from "../dist/index.mjs";

test("redact scrubs secret-shaped fields at any depth, keeps the rest", () => {
  const out = redact({
    tool: "create_record",
    apiKey: "demo-acme-admin",
    nested: { confirmationSecret: "shh", title: "visible" },
    list: [{ token: "abc" }, { count: 3 }],
  });
  assert.equal(out.tool, "create_record");
  assert.equal(out.apiKey, "[redacted]");
  assert.equal(out.nested.confirmationSecret, "[redacted]");
  assert.equal(out.nested.title, "visible");
  assert.equal(out.list[0].token, "[redacted]");
  assert.equal(out.list[1].count, 3);
});

test("logEvent emits one structured line with traceId and redaction applied", () => {
  const before = logBuffer.length;
  const line = logEvent("tool_call", "trace-123", { tool: "list_records", result: "ok", ms: 4, apiKey: "nope" });
  assert.equal(logBuffer.length, before + 1);
  assert.equal(line.traceId, "trace-123");
  assert.equal(line.event, "tool_call");
  assert.equal(line.apiKey, "[redacted]");
  assert.ok(line.ts);
  // The emitted JSON must never contain the secret value.
  assert.doesNotMatch(JSON.stringify(line), /nope/);
});

test("metrics count calls, errors and average duration; snapshot has no tenant data", () => {
  const m = new Metrics();
  m.recordTool("list_records", true, 10);
  m.recordTool("list_records", false, 20);
  m.recordTool("create_record", true, 30);
  const snap = m.snapshot();
  assert.equal(snap.tools.list_records.calls, 2);
  assert.equal(snap.tools.list_records.errors, 1);
  assert.equal(snap.tools.list_records.avgMs, 15);
  assert.doesNotMatch(JSON.stringify(snap), /org_acme|demo-/);
});

test("rate limiter: window, per-tenant isolation, reset", () => {
  let now = 0;
  const limiter = new RateLimiter(() => now);
  assert.equal(limiter.allow("org_acme", 1), true);
  assert.equal(limiter.allow("org_acme", 1), false);
  assert.equal(limiter.allow("org_globex", 1), true);
  now += 60_000;
  assert.equal(limiter.allow("org_acme", 1), true);
  assert.equal(rateLimitPerMin(undefined), 120);
  assert.equal(rateLimitPerMin("5"), 5);
  assert.equal(rateLimitPerMin("999999"), 10_000);
});

test("store: tenant-scoped keys, search only within tenant", () => {
  const store = new RecordStore();
  const base = { body: "price list", createdBy: "ali", createdAt: new Date().toISOString() };
  store.put({ ...base, id: "a1", tenant: "org_acme", title: "Acme prices" });
  store.put({ ...base, id: "g1", tenant: "org_globex", title: "Globex prices" });
  assert.equal(store.count("org_acme"), 1);
  assert.equal(store.get("org_globex", "a1"), null);
  assert.equal(store.search("org_acme", "price").length, 1);
  assert.equal(store.search("org_acme", "globex").length, 0);
});

test("validation: required fields and length limits with field names", () => {
  assert.deepEqual(validateCreateRecord({ title: " t ", body: " b " }), { title: "t", body: "b" });
  assert.throws(() => validateCreateRecord({ body: "b" }), ToolError);
  assert.throws(() => validateCreateRecord({ title: "x".repeat(121), body: "b" }), /title/);
  assert.throws(() => validateCreateRecord({ title: "t", body: "x".repeat(4001) }), /body/);
});

test("auth: demo keys, unknown keys, timing-safe compare", () => {
  const env = { DEMO_MODE: "true" };
  const req = (key) => new Request("http://x/mcp", { headers: key ? { authorization: `Bearer ${key}` } : {} });
  assert.equal(authenticate(req("demo-acme-admin"), env).tenant, "org_acme");
  assert.equal(authenticate(req("wrong"), env), null);
  assert.equal(authenticate(req(null), env), null);
  assert.equal(authenticate(req("demo-acme-admin"), {}), null);
  assert.equal(timingSafeEqual("abc", "abc"), true);
  assert.equal(timingSafeEqual("abc", "abd"), false);
  assert.equal(timingSafeEqual("abc", "abcd"), false);
});
