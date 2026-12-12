// Test helper: drives the Worker fetch handler exactly like an MCP client.
import worker from "./.bundle.mjs";
export { worker };
let nextId = 1;
export async function rpc(method, params = {}, { org = "org-a", user = "user-1", role = "manager", env = {} } = {}) {
  const res = await worker.fetch(new Request("https://test.local/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", "x-org-id": org, "x-user-id": user, "x-role": role },
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
  }), env);
  return res.json();
}
export async function call(name, args = {}, opts = {}) {
  const body = await rpc("tools/call", { name, arguments: args }, opts);
  const result = body.result;
  if (!result) throw new Error("no result: " + JSON.stringify(body));
  return { isError: result.isError, data: result.structuredContent, text: result.content?.[0]?.text };
}
export async function health(env = {}) {
  const res = await worker.fetch(new Request("https://test.local/health"), env);
  return res.json();
}
