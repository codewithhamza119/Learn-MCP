// Step 05 — relational design on Neon: staging flat table -> 3NF, read-only
// schema/business-question tools, scoped to the caller's company.
import { handleMcp, health, unauthorized, protectedResourceMetadata, ToolError, type ToolDef } from "./mcp.ts";
import { resolveIdentity, type AuthEnv, type Identity } from "./identity.ts";
import { QUESTIONS, getQuestion, SCHEMA, compareDesigns } from "./questions.ts";
import { neonQuery, findUnscopedQuery } from "./neon.ts";
import { DB, FLAT_ROWS } from "./sales-data.ts";

export interface Env extends AuthEnv { HYPERDRIVE?: { connectionString: string } }

export function buildTools(identity: Identity, env: Env): ToolDef[] {
  const source = env.DATABASE_URL ? "neon" : "in-memory demo (DATABASE_URL not set)";
  return [
    { name: "whoami", title: "Who am I", description: "Signed-in user, company and role from the token.", readOnly: true,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      handler: () => ({ ...identity, dataSource: source }) },
    { name: "describe_schema", title: "Describe schema", description: "Tables, columns and keys of the 3NF sales design, with row counts for your company.", readOnly: true,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      handler: async () => {
        if (env.DATABASE_URL) {
          const rows = await neonQuery(env.DATABASE_URL,
            "SELECT (SELECT COUNT(*) FROM customers WHERE org_id=$1) AS customers, (SELECT COUNT(*) FROM products WHERE org_id=$1) AS products, (SELECT COUNT(*) FROM orders WHERE org_id=$1) AS orders",
            [identity.orgId]);
          return { ...SCHEMA, orgId: identity.orgId, counts: rows[0], dataSource: source };
        }
        return { ...SCHEMA, orgId: identity.orgId, dataSource: source,
          counts: { customers: DB.customers.filter((c) => c.orgId === identity.orgId).length,
            products: DB.products.filter((p) => p.orgId === identity.orgId).length,
            orders: DB.orders.filter((o) => o.orgId === identity.orgId).length,
            flatRows: FLAT_ROWS.filter((r) => r.orgId === identity.orgId).length } };
      } },
    { name: "answer_business_question", title: "Answer a business question", description: `Run one of ten fixed, parameterized, company-scoped questions: ${QUESTIONS.map((q) => q.id).join(", ")}.`, readOnly: true,
      inputSchema: { type: "object", properties: { question: { type: "string", enum: QUESTIONS.map((q) => q.id) } }, required: ["question"], additionalProperties: false },
      handler: async (a) => {
        const q = getQuestion(String(a.question ?? ""));
        if (env.DATABASE_URL) {
          const rows = await neonQuery(env.DATABASE_URL, q.sql, [identity.orgId]);
          return { question: q.id, title: q.title, orgId: identity.orgId, dataSource: source, rows };
        }
        return { question: q.id, title: q.title, orgId: identity.orgId, dataSource: source, answer: q.run(identity.orgId) };
      } },
    { name: "compare_designs", title: "Compare flat vs normalized", description: "Same question on the flat staging table vs the 3NF tables, plus the update/insert/delete anomalies the flat design causes.", readOnly: true,
      inputSchema: { type: "object", properties: { question: { type: "string", enum: QUESTIONS.map((q) => q.id) } }, required: ["question"], additionalProperties: false },
      handler: (a) => compareDesigns(identity.orgId, String(a.question ?? "")) },
  ];
}

// Fail fast at module load if any question SQL loses its tenant filter.
const unscoped = findUnscopedQuery(QUESTIONS.map((q) => q.sql));
if (unscoped) throw new Error(`Unscoped query refused: ${unscoped}`);

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") return health("learn-mcp-step-05-relational", { dataSource: env.DATABASE_URL ? "neon" : "in-memory demo" });
    if (url.pathname === "/.well-known/oauth-protected-resource") return protectedResourceMetadata(url.origin, url.origin);
    if (url.pathname !== "/mcp") return Response.json({ error: "Not found. The MCP endpoint is /mcp." }, { status: 404 });
    const identity = resolveIdentity(request, env);
    if (!identity) return unauthorized(url.origin);
    return handleMcp(request, { name: "stockroom-sales-relational", version: "1.0.0" }, buildTools(identity, env));
  },
};
