// Shared MCP core for this step (self-contained copy; every step folder
// carries its own). Stateless JSON-RPC 2.0 over POST /mcp, protocol
// 2025-06-18 shape: initialize / ping / tools/list / tools/call /
// resources/list / resources/read / prompts/list / prompts/get, plus
// step-specific extension methods registered via `extraMethods`.
//
// Tenant rule (the whole point of the bootcamp): the company and user come
// from the request's credentials, NEVER from tool arguments. With
// STOCKROOM_API_KEYS set (JSON map: key -> {org, user, role}) a Bearer key
// is required. Without it, demo headers x-org-id / x-user-id / x-role are
// honoured so the step can be exercised locally and in tests; that demo
// mode is NOT production auth (see NOTES.md).

export interface Ctx {
  orgId: string;
  userId: string;
  role: "admin" | "manager" | "staff";
}

export interface Env {
  STOCKROOM_API_KEYS?: string;
  [key: string]: unknown;
}

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: (args: Record<string, unknown>, ctx: Ctx, env: Env) => Promise<unknown> | unknown;
}

export interface ResourceDef {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
  read: (ctx: Ctx, env: Env) => Promise<string> | string;
}

export interface ServerDef {
  name: string;
  version: string;
  tools: ToolDef[];
  resources?: ResourceDef[];
  /** Extension JSON-RPC methods, e.g. "skills/list". Return value is the result. */
  extraMethods?: Record<
    string,
    (params: Record<string, unknown>, ctx: Ctx, env: Env) => Promise<unknown> | unknown
  >;
  capabilities?: Record<string, unknown>;
  /** Runs before every tools/call; throw ToolError to refuse the call. */
  beforeToolCall?: (tool: string, ctx: Ctx, env: Env) => Promise<void> | void;
  /** Extra non-MCP routes (e.g. a webhook). Return null to fall through. */
  extraRoutes?: (request: Request, env: Env) => Promise<Response | null> | Response | null;
  healthExtra?: (env: Env) => Record<string, unknown>;
}

export class ToolError extends Error {}

export function requireRole(ctx: Ctx, ...roles: Ctx["role"][]): void {
  if (!roles.includes(ctx.role)) {
    throw new ToolError(`Forbidden: this needs role ${roles.join(" or ")}; you are ${ctx.role}.`);
  }
}

export function str(args: Record<string, unknown>, key: string, required = true): string {
  const v = args[key];
  if (typeof v === "string" && v.length > 0) return v;
  if (required) throw new ToolError(`Missing required string argument: ${key}`);
  return "";
}

export function num(args: Record<string, unknown>, key: string, fallback?: number): number {
  const v = args[key];
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (fallback !== undefined) return fallback;
  throw new ToolError(`Missing required number argument: ${key}`);
}

export function resolveCtx(request: Request, env: Env): Ctx | null {
  const keysRaw = typeof env.STOCKROOM_API_KEYS === "string" ? env.STOCKROOM_API_KEYS : "";
  if (keysRaw) {
    let keys: Record<string, { org: string; user?: string; role?: string }>;
    try {
      keys = JSON.parse(keysRaw);
    } catch {
      return null;
    }
    const auth = request.headers.get("authorization") ?? "";
    const key = auth.startsWith("Bearer ") ? auth.slice(7) : new URL(request.url).searchParams.get("api_key") ?? "";
    const entry = keys[key];
    if (!entry) return null;
    return {
      orgId: entry.org,
      userId: entry.user ?? "user-1",
      role: entry.role === "admin" || entry.role === "manager" ? entry.role : "staff",
    };
  }
  const roleRaw = request.headers.get("x-role") ?? "manager";
  return {
    orgId: request.headers.get("x-org-id") ?? "demo-org",
    userId: request.headers.get("x-user-id") ?? "demo-user",
    role: roleRaw === "admin" || roleRaw === "staff" ? roleRaw : "manager",
  };
}

function rpcResult(id: unknown, result: unknown): Response {
  return Response.json({ jsonrpc: "2.0", id, result });
}
function rpcError(id: unknown, code: number, message: string): Response {
  return Response.json({ jsonrpc: "2.0", id, error: { code, message } });
}

export function makeFetch(def: ServerDef) {
  return async function fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      return Response.json({
        ok: true,
        service: def.name,
        version: def.version,
        tools: def.tools.map((t) => t.name),
        ...(def.healthExtra ? def.healthExtra(env) : {}),
      });
    }
    if (def.extraRoutes) {
      const res = await def.extraRoutes(request, env);
      if (res) return res;
    }
    if (url.pathname !== "/mcp") {
      return Response.json({ error: "Not found. The MCP endpoint is /mcp." }, { status: 404 });
    }
    if (request.method !== "POST") {
      return Response.json({ error: "POST JSON-RPC to /mcp." }, { status: 405 });
    }
    const ctx = resolveCtx(request, env);
    if (!ctx) {
      return Response.json(
        { error: "Unauthorized. Send Authorization: Bearer <company-api-key>." },
        { status: 401, headers: { "WWW-Authenticate": 'Bearer realm="stockroom"' } },
      );
    }
    let body: { id?: unknown; method?: string; params?: Record<string, unknown> };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return rpcError(null, -32700, "Parse error");
    }
    const { id, method } = body;
    const params = body.params ?? {};
    if (id === undefined || id === null) return new Response(null, { status: 202 }); // notification
    try {
      switch (method) {
        case "initialize":
          return rpcResult(id, {
            protocolVersion: "2025-06-18",
            capabilities: {
              tools: { listChanged: false },
              resources: { listChanged: false },
              prompts: { listChanged: false },
              ...(def.capabilities ?? {}),
            },
            serverInfo: { name: def.name, version: def.version },
          });
        case "ping":
          return rpcResult(id, {});
        case "tools/list":
          return rpcResult(id, {
            tools: def.tools.map((t) => ({
              name: t.name,
              description: t.description,
              inputSchema: t.inputSchema,
            })),
          });
        case "tools/call": {
          const name = String(params.name ?? "");
          const tool = def.tools.find((t) => t.name === name);
          if (!tool) return rpcError(id, -32602, `Unknown tool: ${name}`);
          const args = (params.arguments ?? {}) as Record<string, unknown>;
          try {
            if (def.beforeToolCall) await def.beforeToolCall(name, ctx, env);
            const out = await tool.handler(args, ctx, env);
            return rpcResult(id, {
              content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
              structuredContent: out,
              isError: false,
            });
          } catch (e) {
            return rpcResult(id, {
              content: [{ type: "text", text: e instanceof Error ? e.message : "Tool failed" }],
              isError: true,
            });
          }
        }
        case "resources/list":
          return rpcResult(id, {
            resources: (def.resources ?? []).map(({ uri, name, description, mimeType }) => ({
              uri,
              name,
              description,
              mimeType,
            })),
          });
        case "resources/read": {
          const uri = String(params.uri ?? "");
          const res = (def.resources ?? []).find((r) => r.uri === uri);
          if (!res) return rpcError(id, -32602, `Unknown resource: ${uri}`);
          const text = await res.read(ctx, env);
          return rpcResult(id, { contents: [{ uri, mimeType: res.mimeType, text }] });
        }
        case "prompts/list":
          return rpcResult(id, { prompts: [] });
        default: {
          const extra = def.extraMethods?.[method ?? ""];
          if (extra) return rpcResult(id, await extra(params, ctx, env));
          return rpcError(id, -32601, `Method not found: ${method}`);
        }
      }
    } catch (e) {
      return rpcError(id, -32603, e instanceof Error ? e.message : "Internal error");
    }
  };
}

export const obj = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
export const S = { type: "string" };
export const N = { type: "number" };
export const B = { type: "boolean" };

/** Tiny deterministic hash for content versioning (not cryptographic). */
export function hashText(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) >>> 0;
  return h.toString(16).padStart(8, "0");
}

export function newId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
}

/** Self-describing fallback handles: base64url JSON embedded in an ID so
 *  status/approve calls survive isolate changes when no Durable Object /
 *  Workflow / Queue binding is attached yet. The payload is NOT signed;
 *  handlers must still check it against the caller's verified company.
 *  When the real binding is deployed, platform IDs replace these. */
export function encodeHandle(payload: Record<string, unknown>): string {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function decodeHandle<T>(handle: string): T | null {
  try {
    const b64 = handle.replace(/-/g, "+").replace(/_/g, "/");
    const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes)) as T;
  } catch {
    return null;
  }
}
