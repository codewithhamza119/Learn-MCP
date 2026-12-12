import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveIdentity, MembershipDirectory } from "../src/auth.ts";
import { NotesStore, noteKey } from "../src/notes.ts";
import worker from "../src/index.ts";

const req = (headers = {}) => new Request("https://x.example/mcp", { method: "POST", headers });
const demoEnv = { DEMO_MODE: "true" };

test("demo identity defaults to seeded admin; header picks another demo user", () => {
  assert.equal(resolveIdentity(req(), demoEnv).userId, "user_ayesha");
  const bilal = resolveIdentity(req({ "x-demo-user": "user_bilal" }), demoEnv);
  assert.equal(bilal.role, "member"); assert.equal(bilal.orgId, "org_acme");
});

test("first sign-in creates a personal company and makes the user admin", () => {
  const dir = new MembershipDirectory();
  const id = resolveIdentity(req({ "x-demo-user": "user_new" }), demoEnv, dir);
  assert.equal(id.createdPersonalOrg, true);
  assert.equal(id.role, "admin");
  assert.match(id.orgId, /^org_personal_/);
  const again = resolveIdentity(req({ "x-demo-user": "user_new" }), demoEnv, dir);
  assert.equal(again.createdPersonalOrg, false);
  assert.equal(again.orgId, id.orgId);
});

test("with AUTH_TOKENS set, no/invalid token is refused and demo headers are ignored", () => {
  const env = { DEMO_MODE: "true", AUTH_TOKENS: JSON.stringify({ "tok-123": { userId: "user_clara", email: "clara@globex.example", name: "Clara Diaz" } }) };
  assert.equal(resolveIdentity(req({ "x-demo-user": "user_ayesha" }), env), null);
  assert.equal(resolveIdentity(req({ authorization: "Bearer wrong" }), env), null);
  const ok = resolveIdentity(req({ authorization: "Bearer tok-123", "x-demo-user": "user_ayesha" }), env);
  assert.equal(ok.userId, "user_clara"); assert.equal(ok.orgId, "org_globex"); assert.equal(ok.via, "token");
});

test("notes are scoped per org+user: guessed ids from another user/company fail", async () => {
  const store = new NotesStore();
  const ayesha = resolveIdentity(req(), demoEnv);
  const bilal = resolveIdentity(req({ "x-demo-user": "user_bilal" }), demoEnv);
  const clara = resolveIdentity(req({ "x-demo-user": "user_clara" }), demoEnv);
  const note = await store.create(ayesha, "Pricing", "Acme private");
  assert.equal(noteKey(ayesha.orgId, ayesha.userId, note.id), `org:org_acme:user:user_ayesha:note:${note.id}`);
  assert.equal((await store.list(ayesha)).length >= 1, true);
  assert.equal((await store.list(bilal)).some((n) => n.id === note.id), false);
  await assert.rejects(() => store.get(bilal, note.id), /No note/);
  await assert.rejects(() => store.get(clara, note.id), /No note/);
  await assert.rejects(() => store.delete(clara, note.id), /No note/);
  const updated = await store.update(ayesha, note.id, { body: "v2" });
  assert.equal(updated.body, "v2");
  await store.delete(ayesha, note.id);
  await assert.rejects(() => store.get(ayesha, note.id), /No note/);
});

async function rpc(headers, method, params) {
  const res = await worker.fetch(new Request("https://x.example/mcp", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }), demoEnv);
  return { status: res.status, body: await res.json() };
}

test("MCP: initialize, tools/list, admin-only list_company_members enforced", async () => {
  const init = await rpc({}, "initialize", { protocolVersion: "2025-03-26" });
  assert.equal(init.body.result.serverInfo.name, "stockroom-notes-auth");
  const tools = await rpc({}, "tools/list", {});
  const names = tools.body.result.tools.map((t) => t.name);
  for (const n of ["whoami", "create_note", "list_notes", "get_note", "update_note", "delete_note", "list_company_members"]) assert.ok(names.includes(n), n);
  // No tool accepts org/user id as input.
  for (const t of tools.body.result.tools) {
    const props = Object.keys(t.inputSchema.properties ?? {});
    assert.ok(!props.some((p) => /org|user|company/i.test(p)), `${t.name} must not take identity input`);
  }
  const asMember = await rpc({ "x-demo-user": "user_bilal" }, "tools/call", { name: "list_company_members", arguments: {} });
  assert.equal(asMember.body.result.isError, true);
  const asAdmin = await rpc({}, "tools/call", { name: "list_company_members", arguments: {} });
  assert.equal(asAdmin.body.result.structuredContent.members.length, 2);
});

test("401 + protected-resource discovery when tokens configured and missing", async () => {
  const env = { DEMO_MODE: "false", AUTH_TOKENS: "{}" };
  const res = await worker.fetch(new Request("https://x.example/mcp", { method: "POST", body: "{}" }), env);
  assert.equal(res.status, 401);
  assert.match(res.headers.get("www-authenticate"), /oauth-protected-resource/);
  const meta = await worker.fetch(new Request("https://x.example/.well-known/oauth-protected-resource"), env);
  const body = await meta.json();
  assert.equal(body.resource, "https://x.example/mcp");
  assert.ok(body.authorization_servers.length >= 1);
});
