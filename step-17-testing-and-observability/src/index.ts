// Step 17 — Testing, Evals and Observability.
//
// The same tenant-scoped records server shape as step 16, rebuilt around
// being able to prove and see what it does:
//
//  - Structured logging: every tool call emits ONE JSON line
//    {ts, event:"tool_call", traceId, tenant, user, tool, result, ms,
//    errorType?}. Secrets, API keys and record bodies are never logged;
//    redact() scrubs known secret-shaped fields before anything is emitted.
//  - Tracing: each HTTP request gets a traceId (from the x-trace-id header
//    if the caller sent one, else generated). It is returned in the
//    x-trace-id response header and stamped on every log line for that
//    request, so one call can be followed end to end.
//  - Metrics: in-memory counters per tool/result plus request totals,
//    exposed at /metrics (counts only, no tenant data). Per-isolate —
//    honest limits in OBSERVABILITY.md.
//  - Tests: unit (validation, redaction, metrics, rate limit), integration
//    (full MCP calls through the Worker fetch handler as two tenants), and
//    isolation (cross-tenant suite) in test/. Evals in evals/.
//  - ARCHITECTURE.md + scripts/check-architecture.sh enforce the module
//    boundaries this file is organised by (auth / store / tools / logging
//    sections; only the auth section reads secrets from env; no tool
//    schema takes a tenant or user id).
//
// Auth is the step-16 API-key pattern (demo keys when DEMO_MODE=true and
// no API_KEYS secret), kept small here because this step is about tests
// and observability, not new auth.

import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import { z } from "zod";

export type Scope = "read" | "write" | "admin";

export interface KeyEntry {
  tenant: string;
  user: string;
  scopes: Scope[];
}

export interface Env {
  API_KEYS?: string;
  DEMO_MODE?: string;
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

// --- Structured logging -------------------------------------------------------
// Section rule (ARCHITECTURE.md): only this section writes log lines, and
// every line goes through redact() first.

const SECRET_FIELD = /(key|secret|token|password|authorization|cookie)/i;

/** Deep-copy a value with secret-shaped fields replaced by "[redacted]". */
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

export interface LogLine {
  ts: string;
  event: string;
  traceId: string;
  [field: string]: unknown;
}

/** Ring buffer of recent log lines — what tests assert on; on Workers the
 *  same lines go to console.log, which is what Workers Logs collects. */
export const logBuffer: LogLine[] = [];

export function logEvent(event: string, traceId: string, fields: Record<string, unknown> = {}): LogLine {
  const line = redact({
    ts: new Date().toISOString(),
    event,
    traceId,
    ...fields,
  }) as LogLine;
  logBuffer.push(line);
  if (logBuffer.length > 1000) logBuffer.shift();
  console.log(JSON.stringify(line));
  return line;
}

// --- Metrics --------------------------------------------------------------------
// Counters only: tool name, result, counts, total ms. No tenant, no user,
// no payload — safe to expose at /metrics.

export interface ToolMetrics {
  calls: number;
  errors: number;
  totalMs: number;
}

export class Metrics {
  private perTool = new Map<string, ToolMetrics>();
  requests = 0;
  authRefused = 0;
  rateLimited = 0;

  recordTool(tool: string, ok: boolean, ms: number): void {
    const m = this.perTool.get(tool) ?? { calls: 0, errors: 0, totalMs: 0 };
    m.calls += 1;
    if (!ok) m.errors += 1;
    m.totalMs += ms;
    this.perTool.set(tool, m);
  }

  snapshot(): Record<string, unknown> {
    const tools: Record<string, ToolMetrics & { avgMs: number }> = {};
    for (const [tool, m] of this.perTool) {
      tools[tool] = { ...m, avgMs: m.calls ? Math.round((m.totalMs / m.calls) * 100) / 100 : 0 };
    }
    return {
      requests: this.requests,
      authRefused: this.authRefused,
      rateLimited: this.rateLimited,
      tools,
      note: "Per-isolate in-memory counters; reset when the isolate restarts. See OBSERVABILITY.md.",
    };
  }
}

export const metrics = new Metrics();

// --- Auth -----------------------------------------------------------------------
// Section rule (ARCHITECTURE.md): only this section reads env secrets.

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

// --- Store -----------------------------------------------------------------------
// Section rule (ARCHITECTURE.md): only this section builds store keys, and
// every key starts with the tenant from the verified principal.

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
  search(tenant: string, query: string): RecordItem[] {
    const q = query.trim().toLowerCase();
    return this.list(tenant).filter((r) =>
      [r.title, r.body].some((f) => f.toLowerCase().includes(q)));
  }
  count(tenant: string): number { return this.list(tenant).length; }
}

const store = new RecordStore();
export function getStore(): RecordStore { return store; }

// --- Validation -------------------------------------------------------------------

export class ToolError extends Error {}

const TITLE_MAX = 120;
const BODY_MAX = 4000;

const createRecordSchema = z.object({
  title: z.string().trim().min(1).max(TITLE_MAX),
  body: z.string().trim().min(1).max(BODY_MAX),
});

export function validateCreateRecord(args: unknown): { title: string; body: string } {
  const parsed = createRecordSchema.safeParse(args);
  if (!parsed.success) {
    throw new ToolError(
      parsed.error.issues
        .map((i) => (i.path.length ? `"${i.path.join(".")}": ${i.message}` : i.message))
        .join(" "),
    );
  }
  return parsed.data;
}

// --- Tools --------------------------------------------------------------------------
// Every tool runs through runTool(), which times it, logs one structured
// line, and updates metrics — observability cannot be forgotten per tool.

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
  traceId: string;
  store: RecordStore;
}

export async function runTool(
  ctx: ToolContext,
  tool: string,
  fn: () => Promise<ToolResult>,
): Promise<ToolResult> {
  const started = Date.now();
  try {
    const result = await fn();
    const ms = Date.now() - started;
    metrics.recordTool(tool, !result.isError, ms);
    logEvent("tool_call", ctx.traceId, {
      tenant: ctx.principal.tenant,
      user: ctx.principal.user,
      tool,
      result: result.isError ? "error" : "ok",
      ms,
    });
    return result;
  } catch (e) {
    const ms = Date.now() - started;
    metrics.recordTool(tool, false, ms);
    logEvent("tool_call", ctx.traceId, {
      tenant: ctx.principal.tenant,
      user: ctx.principal.user,
      tool,
      result: "error",
      ms,
      errorType: e instanceof Error ? e.name : "unknown",
    });
    if (e instanceof ToolError) return fail(e.message);
    throw e;
  }
}

function requireScope(ctx: ToolContext, scope: Scope, tool: string): ToolResult | null {
  if (ctx.principal.scopes.includes(scope)) return null;
  return fail(`Forbidden (403): your key has scopes [${ctx.principal.scopes.join(", ")}] but ${tool} needs "${scope}".`);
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
      { records: summaries, count: records.length },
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

export async function searchRecords(ctx: ToolContext, query: string): Promise<ToolResult> {
  return runTool(ctx, "search_records", async () => {
    const denied = requireScope(ctx, "read", "search_records");
    if (denied) return denied;
    if (!query.trim()) return fail('"query" must not be empty. Give a word to search for.');
    const hits = ctx.store.search(ctx.principal.tenant, query);
    return ok(
      hits.length === 0
        ? `No records match "${query}". Try list_records to see everything.`
        : `${hits.length} match(es) for "${query}":\n` + hits.map((r) => `- [${r.id}] ${r.title}`).join("\n"),
      { records: hits.map((r) => ({ id: r.id, title: r.title })), count: hits.length, query },
    );
  });
}

export async function createRecord(ctx: ToolContext, args: unknown): Promise<ToolResult> {
  return runTool(ctx, "create_record", async () => {
    const denied = requireScope(ctx, "write", "create_record");
    if (denied) return denied;
    const fields = validateCreateRecord(args);
    const record: RecordItem = {
      id: crypto.randomUUID().replace(/-/g, "").slice(0, 16),
      tenant: ctx.principal.tenant,
      title: fields.title,
      body: fields.body,
      createdBy: ctx.principal.user,
      createdAt: new Date().toISOString(),
    };
    ctx.store.put(record);
    return ok(`Saved record [${record.id}] "${record.title}".`, {
      record: { id: record.id, title: record.title, createdAt: record.createdAt },
    });
  });
}

export async function getStats(ctx: ToolContext): Promise<ToolResult> {
  return runTool(ctx, "get_stats", async () => {
    const denied = requireScope(ctx, "read", "get_stats");
    if (denied) return denied;
    const count = ctx.store.count(ctx.principal.tenant);
    return ok(`Your company has ${count} record(s).`, { tenant: ctx.principal.tenant, recordCount: count });
  });
}

const idSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, "id must be 1-64 letters, digits, - or _");

export function buildServer(ctx: ToolContext): McpServer {
  const server = new McpServer(
    { name: "learn-mcp-step-17-observability", version: "1.0.0" },
    { capabilities: { tools: {} } },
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
      description: "Read one of your company's records in full by its id. Use list_records or search_records first if you do not know the id.",
      inputSchema: { id: idSchema.describe("Record id from list_records.") },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) => getRecord(ctx, args.id),
  );
  server.registerTool(
    "search_records",
    {
      title: "Search your company's records",
      description: "Search your company's records by a word in the title or body. Use this when the user asks about a topic, customer or keyword.",
      inputSchema: { query: z.string().trim().min(1).max(100).describe("Word or phrase to search for.") },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) => searchRecords(ctx, args.query),
  );
  server.registerTool(
    "create_record",
    {
      title: "Create a record",
      description: "Create a record for your company when the user asks to save/note/record something. Needs the write scope.",
      inputSchema: {
        title: z.string().trim().min(1).max(TITLE_MAX).describe("Short headline."),
        body: z.string().trim().min(1).max(BODY_MAX).describe("Full record text."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (args) => createRecord(ctx, args),
  );
  server.registerTool(
    "get_stats",
    {
      title: "Record statistics",
      description: "How many records your company has. Use this when the user asks for counts or an overview.",
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => getStats(ctx),
  );

  return server;
}

// --- Worker entry ---------------------------------------------------------------------

const rateLimiter = new RateLimiter();

const handler = createMcpHandler((ctx) => {
  const extra = ctx.authInfo?.extra ?? {};
  return buildServer({
    principal: extra.principal as Principal,
    traceId: typeof extra.traceId === "string" ? extra.traceId : "unknown",
    store,
  });
});

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const traceId = request.headers.get("x-trace-id") ?? crypto.randomUUID();
    const started = Date.now();
    metrics.requests += 1;

    if (url.pathname === "/health") {
      return Response.json(
        { ok: true, service: "learn-mcp-step-17", version: "1.0.0" },
        { headers: { "x-trace-id": traceId } },
      );
    }
    if (url.pathname === "/metrics") {
      return Response.json(metrics.snapshot(), { headers: { "x-trace-id": traceId } });
    }
    if (url.pathname !== "/mcp") {
      return Response.json({ error: "Not found. The MCP endpoint is /mcp." }, { status: 404 });
    }
    const principal = authenticate(request, env);
    if (!principal) {
      metrics.authRefused += 1;
      logEvent("auth_refused", traceId, { status: 401, ms: Date.now() - started });
      return Response.json(
        { error: "Unauthorized. Send Authorization: Bearer <api-key>." },
        { status: 401, headers: { "WWW-Authenticate": 'Bearer realm="learn-mcp-step-17"', "x-trace-id": traceId } },
      );
    }
    const perMin = rateLimitPerMin(env.RATE_LIMIT_PER_MIN);
    if (!rateLimiter.allow(principal.tenant, perMin)) {
      metrics.rateLimited += 1;
      logEvent("rate_limited", traceId, { tenant: principal.tenant, perMin });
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
        extra: { principal, traceId },
      },
    });
    logEvent("mcp_request", traceId, {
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
