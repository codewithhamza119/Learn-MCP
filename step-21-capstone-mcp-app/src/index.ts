// Stockroom Inventory — Cloudflare Worker entry.
//
// The MCP handler is created ONCE at module level with a factory that builds
// a fresh McpServer per request. Per-request data (org + role) travels in
// `authInfo.extra`, which the fetch wrapper fills in after validating the
// request's API key — nothing about a request is kept in module scope.
// The only module-level state is `memoryStore` (the local-dev database,
// analogous to a connection pool) and the static widget HTML.
//
// Auth (v1, API-key per company): clients send
//   Authorization: Bearer <company-api-key>
// or, for clients whose form cannot send a header (ChatGPT's custom MCP
// form offers OAuth or no auth only), the same key as `?api_key=` on the
// /mcp URL. `STOCKROOM_API_KEYS` (Worker secret, JSON map key -> orgId, or
// key -> {org, role}) lists the keys. With no keys configured, the demo org
// serves in manager role (local dev only); header `x-stockroom-role:
// staff` switches the demo to the staff view.
// Better Auth + D1 sign-in is the documented step-4 upgrade (see NOTES.md).

import { createMcpHandler } from "@modelcontextprotocol/server";
import {
  buildServer,
  createStore,
  extractApiKey,
  resolveOrg,
  type Env,
} from "./server.js";
import { MemoryStore, DEMO_ORG_ID, DEMO_ORG_NAME, type OrgContext, type Store } from "./store.js";
import { RateLimiter, rateLimitPerMin } from "./rate-limit.js";
import dashboardHtml from "./widgets/dist/dashboard.html";
import adjustStockHtml from "./widgets/dist/adjust-stock.html";
import lowStockHtml from "./widgets/dist/low-stock.html";
import poCardHtml from "./widgets/dist/po-card.html";

const widgets = {
  dashboard: dashboardHtml,
  "adjust-stock": adjustStockHtml,
  "low-stock": lowStockHtml,
  "po-card": poCardHtml,
};

// Local-dev database. Neon (DATABASE_URL set) is stateless — the DB holds
// the state — so only the memory store needs to live at module level.
const memoryStore = new MemoryStore();

// Per-company rate limiter (isolate memory; see src/rate-limit.ts for the
// honest limits of this approach and the Durable Object upgrade path).
const rateLimiter = new RateLimiter();

function orgFromAuth(ctx: { authInfo?: { extra?: Record<string, unknown> } }): OrgContext {
  const extra = ctx.authInfo?.extra ?? {};
  const orgId = typeof extra.orgId === "string" ? extra.orgId : DEMO_ORG_ID;
  const orgName = typeof extra.orgName === "string" ? extra.orgName : DEMO_ORG_NAME;
  const role = extra.role === "manager" ? "manager" : "staff";
  return { orgId, orgName, role };
}

function storeFromAuth(ctx: { authInfo?: { extra?: Record<string, unknown> } }): Store {
  const dbUrl = ctx.authInfo?.extra?.databaseUrl;
  if (typeof dbUrl === "string" && dbUrl.length > 0) return createStore({ DATABASE_URL: dbUrl });
  return memoryStore;
}

const handler = createMcpHandler((ctx) => buildServer(orgFromAuth(ctx), storeFromAuth(ctx), widgets));

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      return Response.json({ ok: true, service: "stockroom-inventory", version: "1.0.0" });
    }
    if (url.pathname !== "/mcp") {
      return Response.json({ error: "Not found. The MCP endpoint is /mcp." }, { status: 404 });
    }
    const org = resolveOrg(request, env);
    if (!org) {
      return Response.json(
        { error: "Unauthorized. Send Authorization: Bearer <company-api-key>." },
        { status: 401, headers: { "WWW-Authenticate": 'Bearer realm="stockroom"' } },
      );
    }
    // Per-company rate limit (fixed window, 120 req/min default — see
    // src/rate-limit.ts). Checked after auth so the limit keys on the
    // verified company, never on an unauthenticated caller.
    const perMin = rateLimitPerMin(env.STOCKROOM_RATE_LIMIT_PER_MIN);
    if (!rateLimiter.allow(org.orgId, perMin)) {
      console.log(JSON.stringify({ ts: new Date().toISOString(), event: "rate_limited", org: org.orgId, perMin }));
      return Response.json(
        { error: `Too many requests for ${org.orgId}. Limit is ${perMin} requests per minute — retry after 60 seconds.` },
        { status: 429, headers: { "Retry-After": "60" } },
      );
    }
    // First boot / first request for an org: create the Neon schema (idempotent
    // DDL mirroring db/migrations/001 + 002) and the org row. No-op for the
    // in-memory store, and cached per isolate inside NeonStore, so warm
    // requests pay nothing. A failure here must not break the MCP handshake:
    // log it and let the request through; the tool calls will surface the
    // database error, and the next request retries.
    try {
      await createStore(env).ensureOrg(org);
    } catch (e) {
      console.log(JSON.stringify({ ts: new Date().toISOString(), event: "ensure_org_failed", org: org.orgId, error: e instanceof Error ? e.message : "unknown" }));
    }
    // Structured log (one JSON line per request; no secrets, no payloads).
    // Read live with `npx wrangler tail`. See NOTES.md (step 17).
    const started = Date.now();
    try {
      const res = await handler.fetch(request, {
        authInfo: {
          token: extractApiKey(request) || "demo",
          clientId: org.orgId,
          scopes: [org.role],
          extra: { orgId: org.orgId, orgName: org.orgName, role: org.role, databaseUrl: env.DATABASE_URL ?? "" },
        },
      });
      console.log(JSON.stringify({ ts: new Date().toISOString(), event: "mcp_request", org: org.orgId, role: org.role, status: res.status, ms: Date.now() - started }));
      return res;
    } catch (e) {
      console.log(JSON.stringify({ ts: new Date().toISOString(), event: "mcp_request", org: org.orgId, role: org.role, status: 500, ms: Date.now() - started, error: e instanceof Error ? e.message : "unknown" }));
      throw e;
    }
  },
};
