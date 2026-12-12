// Step 17 integration + isolation tests: call the Worker the way a client
// does — JSON-RPC over HTTP to /mcp, signed in as two different tenants.
// This is the cross-tenant suite CI runs on every push.
import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { logBuffer, metrics } from "../dist/index.mjs";

const ENV = { DEMO_MODE: "true", RATE_LIMIT_PER_MIN: "1000" };

async function mcp(key, method, params = {}, extraHeaders = {}) {
  const res = await worker.fetch(
    new Request("http://x/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(key ? { authorization: `Bearer ${key}` } : {}),
        ...extraHeaders,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
    ENV,
  );
  const text = await res.text();
  // Streamable HTTP may answer as SSE ("data: {...}") or plain JSON.
  const jsonText = text.startsWith("event:") ? text.split("\n").find((l) => l.startsWith("data:")).slice(5) : text;
  return { status: res.status, headers: res.headers, body: jsonText ? JSON.parse(jsonText) : null };
}

const call = (key, name, args = {}, headers) =>
  mcp(key, "tools/call", { name, arguments: args }, headers);

test("integration: tools/list shows the five tools with annotations", async () => {
  const { status, body } = await mcp("demo-acme-admin", "tools/list");
  assert.equal(status, 200);
  const names = body.result.tools.map((t) => t.name).sort();
  assert.deepEqual(names, ["create_record", "get_record", "get_stats", "list_records", "search_records"]);
  const list = body.result.tools.find((t) => t.name === "list_records");
  assert.equal(list.annotations.readOnlyHint, true);
});

test("integration: create -> search -> get -> stats over MCP", async () => {
  const created = await call("demo-acme-admin", "create_record", {
    title: "Integration note",
    body: "Karachi Foods wants the Friday price list",
  });
  const id = created.body.result.structuredContent.record.id;
  assert.ok(id);

  const found = await call("demo-acme-admin", "search_records", { query: "karachi" });
  assert.ok(found.body.result.structuredContent.records.some((r) => r.id === id));

  const got = await call("demo-acme-admin", "get_record", { id });
  assert.match(got.body.result.content[0].text, /Friday price list/);

  const stats = await call("demo-acme-admin", "get_stats");
  assert.ok(stats.body.result.structuredContent.recordCount >= 1);
});

test("isolation: globex cannot see acme's records over MCP", async () => {
  const created = await call("demo-acme-admin", "create_record", {
    title: "Acme only",
    body: "acme margin secret",
  });
  const id = created.body.result.structuredContent.record.id;

  const stolen = await call("demo-globex-admin", "get_record", { id });
  assert.equal(stolen.body.result.isError, true);
  assert.doesNotMatch(JSON.stringify(stolen.body), /margin secret/);

  const globexList = await call("demo-globex-admin", "list_records");
  assert.ok(!globexList.body.result.structuredContent.records.some((r) => r.id === id));

  const globexSearch = await call("demo-globex-admin", "search_records", { query: "acme margin" });
  assert.equal(globexSearch.body.result.structuredContent.count, 0);
});

test("integration: read-only key is refused writes; no key is 401", async () => {
  const denied = await call("demo-acme-reader", "create_record", { title: "x", body: "y" });
  assert.equal(denied.body.result.isError, true);
  assert.match(denied.body.result.content[0].text, /403/);

  const noKey = await mcp(null, "tools/list");
  assert.equal(noKey.status, 401);
});

test("observability: traceId flows header -> log lines; metrics move", async () => {
  const before = metrics.snapshot().tools.list_records?.calls ?? 0;
  const res = await call("demo-acme-admin", "list_records", {}, { "x-trace-id": "trace-test-42" });
  assert.equal(res.headers.get("x-trace-id"), "trace-test-42");

  const lines = logBuffer.filter((l) => l.traceId === "trace-test-42");
  assert.ok(lines.some((l) => l.event === "tool_call" && l.tool === "list_records" && l.result === "ok"));
  assert.ok(lines.some((l) => l.event === "mcp_request" && l.status === 200));
  // No log line may contain a key or a record body.
  const all = JSON.stringify(logBuffer);
  assert.doesNotMatch(all, /demo-acme-admin/);
  assert.doesNotMatch(all, /margin secret/);

  const after = metrics.snapshot().tools.list_records.calls;
  assert.equal(after, before + 1);
});

test("health and metrics endpoints answer without auth and leak nothing", async () => {
  const health = await worker.fetch(new Request("http://x/health"), ENV);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).ok, true);

  const res = await worker.fetch(new Request("http://x/metrics"), ENV);
  assert.equal(res.status, 200);
  const snap = await res.json();
  assert.ok(snap.requests >= 1);
  assert.doesNotMatch(JSON.stringify(snap), /org_acme|demo-/);
});
