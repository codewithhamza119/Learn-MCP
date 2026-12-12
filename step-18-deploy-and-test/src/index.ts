// Step 18 — Deploying and Testing on claude.ai, Claude Desktop, ChatGPT.
//
// The records server from steps 16–17, packaged for production release:
//
//  - Environments: wrangler.jsonc defines staging
//    (learn-mcp-step-18-staging) and production (learn-mcp-step-18) as
//    separate Workers with separate vars; no data or settings are shared
//    between them. The ENVIRONMENT var is reported by /health and by the
//    get_server_info tool so a client test can prove which environment
//    answered.
//  - Versioning: SERVER_VERSION + CHANGELOG below; /health reports both
//    version and environment, so a release can be verified (and a
//    rollback confirmed) with one curl. See DEPLOY.md.
//  - Auth: step-16 API-key pattern (tenant from the key, scopes per
//    tool, demo keys only when DEMO_MODE=true and no API_KEYS secret).
//  - Tenant isolation: records keyed tenant:id; the cross-tenant suite
//    in test/ must pass against staging before a production release
//    (DEPLOY.md release checklist).
//  - Observability: one structured JSON log line per tool call with a
//    traceId (step 17 pattern), so post-release watching uses the same
//    signals in both environments.
//
// Cross-client status is documented honestly in CLIENT-TEST-PLAN.md:
// the HTTP/MCP surface is verified by curl + tests; the claude.ai /
// Claude Desktop / ChatGPT passes need the account holder's browser and
// are pending, not claimed.

import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import { z } from "zod";

export const SERVER_VERSION = "1.0.0";
export const CHANGELOG: { version: string; date: string; notes: string }[] = [
  {
    version: "1.0.0",
    date: "2026-12-12",
    notes: "Step 18 release: staging + production environments, health/version reporting, tenant-scoped records with API-key auth.",
  },
];

export type Scope = "read" | "write" | "admin";

export interface KeyEntry {
  tenant: string;
  user: string;
  scopes: Scope[];
}

export interface Env {
  API_KEYS?: string;
  DEMO_MODE?: string;
  ENVIRONMENT?: string; // "staging" | "production" (wrangler vars)
  RATE_LIMIT_PER_MIN?: string;
}

export interface Principal {
  tenant: string;
  user: string;
  scopes: Scope[];
}

export const DEMO_KEYS: Record<string, KeyEntry> = {
  "demo-acme-admin": { tenant: "org_acme", user: "ali", scopes: ["read", "write", "admin"] },
  "demo-acme-reader": { tenant: "org_acme", user: "sara", scopes: ["read"] },
  "demo-globex-admin": { tenant: "org_globex", user: "omar", scopes: ["read", "write", "admin"] },
};

export function environmentOf(env: Env): string {
  return env.ENVIRONMENT === "staging" ? "staging" : "production";
}

// --- Structured logging (step 17 pattern) -------------------------------------

const SECRET_FIELD = /(key|secret|token|password|authorization|cookie)/i;
export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_FIELD.test(k) ? "[redacted]" : redact(v);
    }
    return out;
  }
  return value;
}

export function logEvent(event: string, traceId: string, fields: Record<string, unknown> = {}): void {
  console.log(JSON.stringify(redact({ ts: new Date().toISOString(), event, traceId, ...fields })));
}

// --- Auth -----------------------------------------------------------------------

export function timingSafeEqual(a: string, b: string): boolean {
  const aBytes = new TextEncoder().encode(a);
  const bBytes = new TextEncoder().encode(b);
  let diff = aBytes.length ^ bBytes.length;
  const len = Math.max(aBytes.length, bBytes.length, 1);
  for (let i = 0; i < len; i++) {
    diff |= (aBytes[i % Math.max(aBytes.length, 1)] ?? 0) ^ (bBytes[i % Math.max(bBytes.length, 1)] ?? 0);
  }
  return diff === 0 && aBytes.length === bBytes.length;
}

export function authenticate(req: Request, env: Env): Principal | null {
  const presented =
    req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ??
    (() => { try { return new URL(req.url).searchParams.get("api_key") ?? ""; } catch { return ""; } })();
  if (!presented) return null;
  let registry: Record<string, KeyEntry> = {};
  if (env.API_KEYS) {
    try { registry = JSON.parse(env.API_KEYS) as Record<string, KeyEntry>; } catch { registry = {}; }
  } else if (env.DEMO_MODE === "true") {
    registry = DEMO_KEYS;
  }
  for (const [key, entry] of Object.entries(registry)) {
    if (timingSafeEqual(presented, key)) {
      return { tenant: entry.tenant, user: entry.user, scopes: entry.scopes };
    }
  }
  return null;
}

// --- Rate limiting ---------------------------------------------------------------

export class RateLimiter {
  private windows = new Map<string, { window: number; count: number }>();
  constructor(private now: () => number = () => Date.now()) {}
  allow(key: string, perMin: number): boolean {
    const window = Math.floor(this.now() / 60_000);
    const bucket = this.windows.get(key);
    if (!bucket || bucket.window !== window) {
      this.windows.set(key, { window, count: 1 });
      return true;
    }
    if (bucket.count >= perMin) return false;
    bucket.count += 1;
    return true;
  }
}

export function rateLimitPerMin(raw: string | undefined): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 120;
  return Math.min(10_000, Math.max(1, Math.floor(n)));
}

// --- Store (tenant-scoped; per-environment because each environment is a
// --- separate Worker with its own isolate memory) --------------------------------

export interface RecordItem {
  id: string;
  tenant: string;
  title: string;
  body: string;
  createdBy: string;
  createdAt: string;
}

export class RecordStore {
  private records = new Map<string, RecordItem>();
  private key(tenant: string, id: string): string { return `${tenant}:${id}`; }
  list(tenant: string): RecordItem[] {
    return [...this.records.values()]
      .filter((r) => r.tenant === tenant)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  get(tenant: string, id: string): RecordItem | null {
    return this.records.get(this.key(tenant, id)) ?? null;
  }
  put(record: RecordItem): void { this.records.set(this.key(record.tenant, record.id), record); }
  count(tenant: string): number { return this.list(tenant).length; }
}

const store = new RecordStore();
export function getStore(): RecordStore { return store; }

// --- Tools --------------------------------------------------------------------------

type ToolResult = {
  content: { type: "text"; text: string }[];
  structuredContent: Record<string, unknown>;
  isError?: boolean;
};
function ok(text: string, structured: Record<string, unknown>): ToolResult {
  return { content: [{ type: "text", text }], structuredContent: structured };
}
function fail(message: string): ToolResult {
  return { content: [{ type: "text", text: message }], structuredContent: { error: message }, isError: true };
}

export interface ToolContext {
  principal: Principal;
  environment: string;
  traceId: string;
  store: RecordStore;
}

async function runTool(ctx: ToolContext, tool: string, fn: () => Promise<ToolResult>): Promise<ToolResult> {
  const started = Date.now();
  const result = await fn();
  logEvent("tool_call", ctx.traceId, {
    environment: ctx.environment,
    tenant: ctx.principal.tenant,
    user: ctx.principal.user,
    tool,
    result: result.isError ? "error" : "ok",
    ms: Date.now() - started,
  });
  return result;
}

function requireScope(ctx: ToolContext, scope: Scope, tool: string): ToolResult | null {
  if (ctx.principal.scopes.includes(scope)) return null;
  return fail(`Forbidden (403): your key has scopes [${ctx.principal.scopes.join(", ")}] but ${tool} needs "${scope}".`);
}

export async function getServerInfo(ctx: ToolContext): Promise<ToolResult> {
  return runTool(ctx, "get_server_info", async () => {
    const info = {
      service: "learn-mcp-step-18",
      version: SERVER_VERSION,
      environment: ctx.environment,
      tenant: ctx.principal.tenant,
      user: ctx.principal.user,
      scopes: ctx.principal.scopes,
      changelog: CHANGELOG,
    };
    return ok(
      `learn-mcp-step-18 v${SERVER_VERSION} (${ctx.environment}), signed in as ${ctx.principal.user} ` +
      `of ${ctx.principal.tenant} with scopes [${ctx.principal.scopes.join(", ")}].`,
      info,
    );
  });
}

export async function listRecords(ctx: ToolContext): Promise<ToolResult> {
  return runTool(ctx, "list_records", async () => {
    const denied = requireScope(ctx, "read", "list_records");
    if (denied) return denied;
    const records = ctx.store.list(ctx.principal.tenant);
    const summaries = records.map((r) => ({ id: r.id, title: r.title, createdAt: r.createdAt }));
    return ok(
      records.length === 0
        ? "No records for your company yet. Use create_record to add one."
        : `${records.length} record(s):\n` + summaries.map((s) => `- [${s.id}] ${s.title}`).join("\n"),
      { records: summaries, count: records.length, environment: ctx.environment },
    );
  });
}

export async function getRecord(ctx: ToolContext, id: string): Promise<ToolResult> {
  return runTool(ctx, "get_record", async () => {
    const denied = requireScope(ctx, "read", "get_record");
    if (denied) return denied;
    const record = ctx.store.get(ctx.principal.tenant, id);
    if (!record) return fail(`No record with id "${id}" for your company. Call list_records to see your records.`);
    return ok(`${record.title} [${record.id}]\n\n${record.body}`, {
      record: { id: record.id, title: record.title, body: record.body, createdBy: record.createdBy, createdAt: record.createdAt },
    });
  });
}

const createRecordSchema = z.object({
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(4000),
});

export async function createRecord(ctx: ToolContext, args: unknown): Promise<ToolResult> {
  return runTool(ctx, "create_record", async () => {
    const denied = requireScope(ctx, "write", "create_record");
    if (denied) return denied;
    const parsed = createRecordSchema.safeParse(args);
    if (!parsed.success) {
      return fail(parsed.error.issues.map((i) => `"${i.path.join(".")}": ${i.message}`).join(" "));
    }
    const record: RecordItem = {
      id: crypto.randomUUID().replace(/-/g, "").slice(0, 16),
      tenant: ctx.principal.tenant,
      title: parsed.data.title,
      body: parsed.data.body,
      createdBy: ctx.principal.user,
      createdAt: new Date().toISOString(),
    };
    ctx.store.put(record);
    return ok(`Saved record [${record.id}] "${record.title}" (${ctx.environment}).`, {
      record: { id: record.id, title: record.title, createdAt: record.createdAt },
      environment: ctx.environment,
    });
  });
}

const idSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, "id must be 1-64 letters, digits, - or _");

export function buildServer(ctx: ToolContext): McpServer {
  const server = new McpServer(
    { name: "learn-mcp-step-18-deploy", version: SERVER_VERSION },
    { capabilities: { tools: {} } },
  );

  server.registerTool(
    "get_server_info",
    {
      title: "Server version and environment",
      description:
        "Show this server's version, environment (staging or production), and who you are signed in as. " +
        "Use this to confirm which deployment answered during client testing.",
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => getServerInfo(ctx),
  );
  server.registerTool(
    "list_records",
    {
      title: "List your company's records",
      description: "List records belonging to your company (from your API key), newest first.",
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => listRecords(ctx),
  );
  server.registerTool(
    "get_record",
    {
      title: "Read one record",
      description: "Read one of your company's records in full by its id.",
      inputSchema: { id: idSchema.describe("Record id from list_records.") },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) => getRecord(ctx, args.id),
  );
  server.registerTool(
    "create_record",
    {
      title: "Create a record",
      description: "Create a record for your company when the user asks to save/note/record something. Needs the write scope.",
      inputSchema: {
        title: z.string().trim().min(1).max(120).describe("Short headline."),
        body: z.string().trim().min(1).max(4000).describe("Full record text."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (args) => createRecord(ctx, args),
  );

  return server;
}

// --- Worker entry ---------------------------------------------------------------------

const rateLimiter = new RateLimiter();

const handler = createMcpHandler((ctx) => {
  const extra = ctx.authInfo?.extra ?? {};
  return buildServer({
    principal: extra.principal as Principal,
    environment: typeof extra.environment === "string" ? extra.environment : "production",
    traceId: typeof extra.traceId === "string" ? extra.traceId : "unknown",
    store,
  });
});

export function healthBody(env: Env): Record<string, unknown> {
  return {
    ok: true,
    service: "learn-mcp-step-18",
    version: SERVER_VERSION,
    environment: environmentOf(env),
    auth: env.API_KEYS ? "api-keys" : env.DEMO_MODE === "true" ? "demo-keys" : "none-configured",
  };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const traceId = request.headers.get("x-trace-id") ?? crypto.randomUUID();
    const environment = environmentOf(env);
    const started = Date.now();

    if (url.pathname === "/health") {
      return Response.json(healthBody(env), { headers: { "x-trace-id": traceId } });
    }
    if (url.pathname !== "/mcp") {
      return Response.json({ error: "Not found. The MCP endpoint is /mcp." }, { status: 404 });
    }
    const principal = authenticate(request, env);
    if (!principal) {
      logEvent("auth_refused", traceId, { environment, status: 401, ms: Date.now() - started });
      return Response.json(
        { error: "Unauthorized. Send Authorization: Bearer <api-key>." },
        { status: 401, headers: { "WWW-Authenticate": 'Bearer realm="learn-mcp-step-18"', "x-trace-id": traceId } },
      );
    }
    const perMin = rateLimitPerMin(env.RATE_LIMIT_PER_MIN);
    if (!rateLimiter.allow(principal.tenant, perMin)) {
      logEvent("rate_limited", traceId, { environment, tenant: principal.tenant, perMin });
      return Response.json(
        { error: `Too many requests. Limit is ${perMin} per minute — retry after 60 seconds.` },
        { status: 429, headers: { "Retry-After": "60", "x-trace-id": traceId } },
      );
    }
    const res = await handler.fetch(request, {
      authInfo: {
        token: "",
        clientId: principal.tenant,
        scopes: principal.scopes,
        extra: { principal, environment, traceId },
      },
    });
    logEvent("mcp_request", traceId, {
      environment,
      tenant: principal.tenant,
      user: principal.user,
      status: res.status,
      ms: Date.now() - started,
    });
    const headers = new Headers(res.headers);
    headers.set("x-trace-id", traceId);
    return new Response(res.body, { status: res.status, headers });
  },
};
