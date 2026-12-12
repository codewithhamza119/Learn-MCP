// Step 11: Per-user state with Durable Objects.
//
// A `UserState` Durable Object, one per signed-in user, named
// `org:<orgId>:user:<userId>` — derived from the verified credentials,
// never from tool input, so users (and companies) never share an object.
// It holds a draft order and a rate-limit counter; an alarm clears drafts
// untouched for a day. submit_draft writes the finished order (the Neon
// `create_order` write in production shape; isolate memory here, see
// NOTES.md) and clears the draft.
//
// Deployment honesty: the DO class below is real and wrangler.jsonc
// declares the binding + migration. The current live deploy went through
// the Workers Scripts API helper, which only sends plain-text bindings,
// so the live worker has NO USER_STATE binding yet — getStub() then falls
// back to an in-memory object with the exact same interface. A
// `wrangler deploy` attaches the real Durable Objects. /health reports
// which mode is live (`durableObjects: "bound" | "fallback-in-memory"`).

import {
  makeFetch, obj, S, N, str, num, newId, ToolError,
  type Ctx, type Env,
} from "./common.js";

interface DraftItem { sku: string; qty: number; unitPriceUsd: number }
interface Draft { items: DraftItem[]; updatedAt: number }
interface RateState { windowStart: number; count: number }

const DAY_MS = 24 * 60 * 60 * 1000;

interface DOStorage {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<boolean>;
  setAlarm?(when: number): Promise<void>;
}

/** The Durable Object class. One instance per org:user name. */
export class UserState {
  private storage: DOStorage;
  private mem = new Map<string, unknown>();

  constructor(state?: { storage?: DOStorage }, _env?: Env) {
    // Real DO runtime passes ctx.storage; the fallback passes nothing and
    // gets the same get/put/delete semantics over a Map.
    this.storage = state?.storage ?? {
      get: async <T>(k: string) => this.mem.get(k) as T | undefined,
      put: async (k, v) => { this.mem.set(k, v); },
      delete: async (k) => this.mem.delete(k),
    };
  }

  async alarm(): Promise<void> {
    const draft = await this.storage.get<Draft>("draft");
    if (draft && Date.now() - draft.updatedAt >= DAY_MS) {
      await this.storage.delete("draft");
    }
  }

  /** Internal RPC surface; the Worker calls this, clients never do. */
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    switch (url.pathname) {
      case "/draft/add": {
        const draft = (await this.storage.get<Draft>("draft")) ?? { items: [], updatedAt: Date.now() };
        const item = body as unknown as DraftItem;
        const existing = draft.items.find((i) => i.sku === item.sku);
        if (existing) existing.qty += item.qty;
        else draft.items.push(item);
        draft.updatedAt = Date.now();
        await this.storage.put("draft", draft);
        await this.storage.setAlarm?.(draft.updatedAt + DAY_MS);
        return Response.json(draft);
      }
      case "/draft/view": {
        const draft = (await this.storage.get<Draft>("draft")) ?? { items: [], updatedAt: 0 };
        return Response.json(draft);
      }
      case "/draft/clear": {
        await this.storage.delete("draft");
        return Response.json({ cleared: true });
      }
      case "/rate/check": {
        const limit = Number(body.limit ?? 30);
        const now = Date.now();
        const rate = (await this.storage.get<RateState>("rate")) ?? { windowStart: now, count: 0 };
        if (now - rate.windowStart >= 60_000) { rate.windowStart = now; rate.count = 0; }
        rate.count += 1;
        await this.storage.put("rate", rate);
        return Response.json({
          allowed: rate.count <= limit,
          count: rate.count,
          limit,
          retryAfterSeconds: rate.count <= limit ? 0 : Math.ceil((rate.windowStart + 60_000 - now) / 1000),
        });
      }
      default:
        return Response.json({ error: "unknown internal route" }, { status: 404 });
    }
  }
}

interface Stub { fetch(request: Request): Promise<Response> }
const fallbackStubs = new Map<string, UserState>();

export function stubName(ctx: Ctx): string {
  return `org:${ctx.orgId}:user:${ctx.userId}`;
}

function getStub(ctx: Ctx, env: Env): { stub: Stub; mode: "bound" | "fallback-in-memory" } {
  const ns = env.USER_STATE as
    | { idFromName(name: string): unknown; get(id: unknown): Stub }
    | undefined;
  if (ns && typeof ns.idFromName === "function") {
    return { stub: ns.get(ns.idFromName(stubName(ctx))), mode: "bound" };
  }
  let objState = fallbackStubs.get(stubName(ctx));
  if (!objState) { objState = new UserState(); fallbackStubs.set(stubName(ctx), objState); }
  return { stub: objState, mode: "fallback-in-memory" };
}

async function callStub(ctx: Ctx, env: Env, path: string, body: unknown) {
  const { stub, mode } = getStub(ctx, env);
  const res = await stub.fetch(new Request(`https://user-state${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body ?? {}),
  }));
  return { data: (await res.json()) as Record<string, unknown>, mode };
}

function rateLimit(env: Env): number {
  const v = Number(env.RATE_LIMIT_PER_MIN ?? 30);
  return Number.isFinite(v) && v > 0 ? v : 30;
}

async function checkRate(ctx: Ctx, env: Env): Promise<void> {
  const { data } = await callStub(ctx, env, "/rate/check", { limit: rateLimit(env) });
  if (!data.allowed) {
    throw new ToolError(
      `Rate limit reached: ${data.count}/${data.limit} write calls this minute. Retry after ${data.retryAfterSeconds}s.`,
    );
  }
}

// Finished orders (Neon `orders` table in production shape).
const orders = new Map<string, Record<string, unknown>>();

function draftTotal(draft: Draft): number {
  return Math.round(draft.items.reduce((a, i) => a + i.qty * i.unitPriceUsd, 0) * 100) / 100;
}

const fetchHandler = makeFetch({
  name: "stockroom-step-11-durable-objects",
  version: "1.0.0",
  tools: [
    {
      name: "add_to_draft",
      description: "Add an item to your personal draft order (held in your UserState Durable Object).",
      inputSchema: obj({ sku: S, qty: N, unitPriceUsd: N }, ["sku", "qty", "unitPriceUsd"]),
      handler: async (args, ctx, env) => {
        await checkRate(ctx, env);
        const qty = num(args, "qty");
        if (qty <= 0) throw new ToolError("qty must be positive");
        const { data, mode } = await callStub(ctx, env, "/draft/add", {
          sku: str(args, "sku"), qty, unitPriceUsd: num(args, "unitPriceUsd"),
        });
        const draft = data as unknown as Draft;
        return { draft, totalUsd: draftTotal(draft), stateMode: mode, objectName: stubName(ctx) };
      },
    },
    {
      name: "view_draft",
      description: "Show your current draft order.",
      inputSchema: obj({}),
      handler: async (_args, ctx, env) => {
        const { data, mode } = await callStub(ctx, env, "/draft/view", {});
        const draft = data as unknown as Draft;
        return { draft, totalUsd: draftTotal(draft), stateMode: mode, objectName: stubName(ctx) };
      },
    },
    {
      name: "clear_draft",
      description: "Discard your draft order.",
      inputSchema: obj({}),
      handler: async (_args, ctx, env) => {
        await checkRate(ctx, env);
        const { mode } = await callStub(ctx, env, "/draft/clear", {});
        return { cleared: true, stateMode: mode };
      },
    },
    {
      name: "submit_draft",
      description: "Turn your draft into a real order (create_order write) and clear the draft.",
      inputSchema: obj({ customerName: S }, ["customerName"]),
      handler: async (args, ctx, env) => {
        await checkRate(ctx, env);
        const { data, mode } = await callStub(ctx, env, "/draft/view", {});
        const draft = data as unknown as Draft;
        if (draft.items.length === 0) throw new ToolError("Draft is empty; add items first.");
        const order = {
          id: newId("ord"),
          orgId: ctx.orgId,
          createdBy: ctx.userId,
          customerName: str(args, "customerName"),
          items: draft.items,
          totalUsd: draftTotal(draft),
          createdAt: new Date().toISOString(),
        };
        orders.set(order.id, order);
        await callStub(ctx, env, "/draft/clear", {});
        return { order, stateMode: mode };
      },
    },
    {
      name: "create_order",
      description: "Create a one-item order directly. Write tools check your rate limit first.",
      inputSchema: obj({ customerName: S, sku: S, qty: N, unitPriceUsd: N },
        ["customerName", "sku", "qty", "unitPriceUsd"]),
      handler: async (args, ctx, env) => {
        await checkRate(ctx, env);
        const order = {
          id: newId("ord"), orgId: ctx.orgId, createdBy: ctx.userId,
          customerName: str(args, "customerName"),
          items: [{ sku: str(args, "sku"), qty: num(args, "qty"), unitPriceUsd: num(args, "unitPriceUsd") }],
          totalUsd: Math.round(num(args, "qty") * num(args, "unitPriceUsd") * 100) / 100,
          createdAt: new Date().toISOString(),
        };
        orders.set(order.id, order);
        return { order };
      },
    },
    {
      name: "list_my_orders",
      description: "Orders created by your company in this deployment.",
      inputSchema: obj({}),
      handler: (_args, ctx) => ({
        orders: [...orders.values()].filter((o) => o.orgId === ctx.orgId),
      }),
    },
  ],
  healthExtra: (env) => ({
    durableObjects: env.USER_STATE ? "bound" : "fallback-in-memory",
    rateLimitPerMin: rateLimit(env),
  }),
});

export default { fetch: fetchHandler };
export const __test = { orders, fallbackStubs, stubName, draftTotal };
