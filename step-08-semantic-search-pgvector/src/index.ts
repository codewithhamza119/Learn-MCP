// Step 08 — search by meaning (pgvector + bge-m3 design; deterministic
// fallback embedder when the AI binding/Neon are not provisioned — NOTES.md
// records the honest status and the measured eval).
import { handleMcp, health, unauthorized, protectedResourceMetadata, type ToolDef } from "./mcp.ts";
import { resolveIdentity, type AuthEnv, type Identity } from "./identity.ts";
import { searchPolicy, findProducts, addPolicyDocument, SIMILARITY_THRESHOLD } from "./policies.ts";
import type { AIBinding } from "./embed.ts";

export interface Env extends AuthEnv { AI?: AIBinding; HYPERDRIVE?: { connectionString: string } }

export function buildTools(identity: Identity, env: Env): ToolDef[] {
  return [
    { name: "whoami", title: "Who am I", description: "Signed-in user, company, role, embedding source and abstention threshold.", readOnly: true,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      handler: () => ({ ...identity, embeddingSource: env.AI ? "workers-ai-bge-m3" : "deterministic-fallback (AI binding not bound in this deploy)", threshold: SIMILARITY_THRESHOLD }) },
    { name: "search_sales_policy", title: "Search sales policy", description: "Search your company's sales policies by meaning. Returns up to three passages with document, line and similarity to cite — or abstained:true when the policies do not cover the question, in which case say so and do not guess.", readOnly: true,
      inputSchema: { type: "object", properties: { question: { type: "string", maxLength: 500 } }, required: ["question"], additionalProperties: false },
      handler: (a) => searchPolicy(identity, String(a.question ?? ""), env.AI) },
    { name: "find_products", title: "Find products by meaning", description: "Find your company's products from a description of the need, e.g. 'something for keeping vaccines cold'.", readOnly: true,
      inputSchema: { type: "object", properties: { query: { type: "string", maxLength: 500 } }, required: ["query"], additionalProperties: false },
      handler: (a) => findProducts(identity, String(a.query ?? ""), env.AI) },
    { name: "add_policy_document", title: "Add/replace policy document (admin)", description: "Admin only: replace one of your company's policy documents; each rule becomes one embedded passage.", readOnly: false,
      inputSchema: { type: "object", properties: { document: { type: "string", maxLength: 100 }, rules: { type: "array", minItems: 1, maxItems: 50, items: { type: "string", maxLength: 1000 } } }, required: ["document", "rules"], additionalProperties: false },
      handler: (a) => addPolicyDocument(identity, String(a.document ?? ""), Array.isArray(a.rules) ? a.rules.map(String) : [], env.AI) },
  ];
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") return health("learn-mcp-step-08-semantic-search", { embeddings: env.AI ? "workers-ai-bge-m3" : "deterministic-fallback", threshold: SIMILARITY_THRESHOLD });
    if (url.pathname === "/.well-known/oauth-protected-resource") return protectedResourceMetadata(url.origin, url.origin);
    if (url.pathname !== "/mcp") return Response.json({ error: "Not found. The MCP endpoint is /mcp." }, { status: 404 });
    const identity = resolveIdentity(request, env);
    if (!identity) return unauthorized(url.origin);
    return handleMcp(request, { name: "stockroom-policy-search", version: "1.0.0" }, buildTools(identity, env));
  },
};
