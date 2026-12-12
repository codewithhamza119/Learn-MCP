// Step 18 tests: environments, health/version reporting, tenant isolation
// (the suite that must pass against staging before a production release),
// and the MCP surface a client sees. Run against the deployed bundle.
import { test } from "node:test";
import assert from "node:assert/strict";
import worker, {
  healthBody,
  environmentOf,
  getServerInfo,
  RecordStore,
  SERVER_VERSION,
  CHANGELOG,
} from "../dist/index.mjs";

const PROD = { DEMO_MODE: "true", ENVIRONMENT: "production", RATE_LIMIT_PER_MIN: "1000" };
const STAGING = { DEMO_MODE: "true", ENVIRONMENT: "staging", RATE_LIMIT_PER_MIN: "1000" };

async function mcp(env, key, method, params = {}) {
  const res = await worker.fetch(
    new Request("http://x/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(key ? { authorization: `Bearer ${key}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
    env,
  );
  const text = await res.text();
  const jsonText = text.startsWith("event:") ? text.split("\n").find((l) => l.startsWith("data:")).slice(5) : text;
  return { status: res.status, body: jsonText ? JSON.parse(jsonText) : null };
}
const call = (env, key, name, args = {}) => mcp(env, key, "tools/call", { name, arguments: args });

test("health reports version + environment per environment", async () => {
  const prod = await (await worker.fetch(new Request("http://x/health"), PROD)).json();
  assert.equal(prod.ok, true);
  assert.equal(prod.version, SERVER_VERSION);
  assert.equal(prod.environment, "production");

  const staging = await (await worker.fetch(new Request("http://x/health"), STAGING)).json();
  assert.equal(staging.environment, "staging");
  assert.equal(environmentOf({}), "production"); // safe default
  assert.equal(healthBody({}).auth, "none-configured");
});

test("changelog has an entry for the current version", () => {
  assert.ok(CHANGELOG.some((c) => c.version === SERVER_VERSION));
});

test("get_server_info proves which environment answered", async () => {
  const ctx = {
    principal: { tenant: "org_acme", user: "ali", scopes: ["read"] },
    environment: "staging",
    traceId: "t",
    store: new RecordStore(),
  };
  const info = await getServerInfo(ctx);
  assert.equal(info.structuredContent.environment, "staging");
  assert.equal(info.structuredContent.version, SERVER_VERSION);
});

test("integration: tools/list + create/list over MCP (production env)", async () => {
  const { status, body } = await mcp(PROD, "demo-acme-admin", "tools/list");
  assert.equal(status, 200);
  assert.deepEqual(
    body.result.tools.map((t) => t.name).sort(),
    ["create_record", "get_record", "get_server_info", "list_records"],
  );
  const created = await call(PROD, "demo-acme-admin", "create_record", { title: "Release check", body: "v1 live" });
  assert.equal(created.body.result.structuredContent.environment, "production");
  const listed = await call(PROD, "demo-acme-admin", "list_records");
  assert.ok(listed.body.result.structuredContent.count >= 1);
});

test("isolation: cross-tenant read refused; reader cannot write; no key 401", async () => {
  const created = await call(PROD, "demo-acme-admin", "create_record", { title: "Acme only", body: "secret margin" });
  const id = created.body.result.structuredContent.record.id;

  const stolen = await call(PROD, "demo-globex-admin", "get_record", { id });
  assert.equal(stolen.body.result.isError, true);
  assert.doesNotMatch(JSON.stringify(stolen.body), /secret margin/);

  const denied = await call(PROD, "demo-acme-reader", "create_record", { title: "x", body: "y" });
  assert.equal(denied.body.result.isError, true);

  const noKey = await mcp(PROD, null, "tools/list");
  assert.equal(noKey.status, 401);
});

test("staging and production report different environments for the same call", async () => {
  const stagingInfo = await call(STAGING, "demo-acme-admin", "get_server_info");
  assert.equal(stagingInfo.body.result.structuredContent.environment, "staging");
  const prodInfo = await call(PROD, "demo-acme-admin", "get_server_info");
  assert.equal(prodInfo.body.result.structuredContent.environment, "production");
});
