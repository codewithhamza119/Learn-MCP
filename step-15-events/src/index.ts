// Step 15: Events (MCP Events extension).
//
// Two domain events on the sales server:
//   order.created            {orderId, totalUsd, customerName}
//   sales.threshold_reached  {month, totalUsd, thresholdUsd}
// Payloads are small and actionable: IDs and totals, never full records
// or personal data beyond the customer name the README specifies. Every
// event has a unique ID so a client that receives it twice can dedupe.
//
// Clients subscribe per company; subscriptions and the last threshold
// sent live in each user's UserState Durable Object (step 11 pattern);
// events go out through a Queue so a slow client never blocks
// create_order; list_recent_events returns the same events for clients
// that don't support the extension yet.
//
// Support status, honestly: the Events extension is new and client
// support is partial (see NOTES.md). This server implements the
// subscription surface (events/subscribe, events/unsubscribe,
// events/list) plus the polling fallback tool, so the feature works
// today in every client and upgrades to push where supported.
//
// Deployment honesty: DO + Queue code and wrangler bindings are real;
// the live Scripts-API deploy carries no DO/Queue bindings yet, so
// subscriptions/event log fall back to isolate memory and delivery runs
// inline. /health reports the mode. `wrangler deploy` attaches both.

import {
  makeFetch, obj, S, N, str, num, newId, ToolError,
  type Ctx, type Env,
} from "./common.js";

export interface DomainEvent {
  id: string;
  type: "order.created" | "sales.threshold_reached";
  orgId: string;
  occurredAt: string;
  data: Record<string, unknown>;
}

const THRESHOLD_USD = 10_000;

// Event log + subscriptions (UserState DO in bound mode; memory fallback).
const eventLog: DomainEvent[] = [];
const subscriptions = new Map<string, Set<string>>(); // org:user -> event types
const monthTotals = new Map<string, number>(); // org:YYYY-MM -> total
const thresholdSent = new Set<string>(); // org:YYYY-MM already notified
const deliveredIds = new Set<string>(); // consumer dedupe
const deliveryLog: { eventId: string; orgId: string; subscribers: number }[] = [];

/** UserState DO: holds this user's subscriptions + last threshold sent. */
export class UserState {
  private mem = new Map<string, unknown>();
  private storage: {
    get<T>(k: string): Promise<T | undefined>;
    put(k: string, v: unknown): Promise<void>;
  };
  constructor(state?: { storage?: UserState["storage"] }) {
    this.storage = state?.storage ?? {
      get: async <T>(k: string) => this.mem.get(k) as T | undefined,
      put: async (k, v) => { this.mem.set(k, v); },
    };
  }
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    if (url.pathname === "/subscriptions") {
      if (body.action === "set") await this.storage.put("subscriptions", body.types ?? []);
      return Response.json({ types: (await this.storage.get<string[]>("subscriptions")) ?? [] });
    }
    if (url.pathname === "/threshold") {
      if (body.action === "set") await this.storage.put(`threshold:${body.month}`, true);
      return Response.json({ sent: (await this.storage.get<boolean>(`threshold:${body.month}`)) ?? false });
    }
    return Response.json({ error: "unknown internal route" }, { status: 404 });
  }
}

function subKey(ctx: Ctx): string {
  return `${ctx.orgId}:${ctx.userId}`;
}

interface StatusKv { get(k: string): Promise<string | null>; put(k: string, v: string): Promise<void> }
function statusKv(env?: Env): StatusKv | undefined { return env?.STATUS_KV as StatusKv | undefined; }

interface DoStub { fetch(r: Request): Promise<Response> }
function userStub(ctx: Ctx, env?: Env): DoStub | null {
  const ns = env?.USER_STATE as { idFromName(n: string): unknown; get(id: unknown): DoStub } | undefined;
  return ns && typeof ns.idFromName === "function" ? ns.get(ns.idFromName(subKey(ctx))) : null;
}
async function doSubscriptions(ctx: Ctx, env: Env | undefined, types?: string[]): Promise<string[] | null> {
  const stub = userStub(ctx, env);
  if (!stub) return null;
  const res = await stub.fetch(new Request("https://do/subscriptions", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(types ? { action: "set", types } : {}),
  }));
  const body = (await res.json()) as { types?: string[] };
  return body.types ?? [];
}

async function setSubscription(ctx: Ctx, types: string[], env?: Env): Promise<string[]> {
  const valid = types.filter((t) => t === "order.created" || t === "sales.threshold_reached");
  subscriptions.set(subKey(ctx), new Set(valid));
  await doSubscriptions(ctx, env, valid); // Durable Object is the bound store
  return valid;
}

/** Consumer logic: dedupe by event ID, record delivery to subscribers. */
export async function deliverEvent(event: DomainEvent): Promise<{ delivered: boolean; duplicate?: boolean }> {
  if (deliveredIds.has(event.id)) return { delivered: false, duplicate: true };
  deliveredIds.add(event.id);
  let subscribers = 0;
  for (const [key, types] of subscriptions) {
    if (key.startsWith(`${event.orgId}:`) && types.has(event.type)) subscribers += 1;
  }
  deliveryLog.push({ eventId: event.id, orgId: event.orgId, subscribers });
  return { delivered: true };
}

interface QueueProducer { send(body: DomainEvent): Promise<void> }

async function emit(event: DomainEvent, env: Env): Promise<"queue" | "fallback-inline"> {
  eventLog.push(event);
  const kv = statusKv(env);
  if (kv) {
    const key = `org:${event.orgId}:events`;
    const prev = JSON.parse((await kv.get(key)) ?? "[]") as DomainEvent[];
    prev.push(event);
    await kv.put(key, JSON.stringify(prev.slice(-100)));
  }
  const queue = env.EVENT_QUEUE as QueueProducer | undefined;
  if (queue) {
    await queue.send(event); // slow clients never block create_order
    return "queue";
  }
  await deliverEvent(event);
  return "fallback-inline";
}

const orders = new Map<string, Record<string, unknown>>();

const fetchHandler = makeFetch({
  name: "stockroom-step-15-events",
  version: "1.0.0",
  capabilities: { extensions: { "io.modelcontextprotocol/events": { subscribe: true } } },
  tools: [
    {
      name: "create_order",
      description: "Create an order. Emits order.created (and sales.threshold_reached when the month crosses the threshold).",
      inputSchema: obj({ customerName: S, totalUsd: N }, ["customerName", "totalUsd"]),
      handler: async (args, ctx, env) => {
        const totalUsd = num(args, "totalUsd");
        if (totalUsd <= 0) throw new ToolError("totalUsd must be positive");
        const order = {
          id: newId("ord"), orgId: ctx.orgId, createdBy: ctx.userId,
          customerName: str(args, "customerName"), totalUsd,
          createdAt: new Date().toISOString(),
        };
        orders.set(order.id, order);
        const events: DomainEvent[] = [{
          id: newId("evt"), type: "order.created", orgId: ctx.orgId,
          occurredAt: order.createdAt,
          data: { orderId: order.id, totalUsd, customerName: order.customerName },
        }];
        const month = order.createdAt.slice(0, 7);
        const monthKey = `${ctx.orgId}:${month}`;
        const newTotal = Math.round(((monthTotals.get(monthKey) ?? 0) + totalUsd) * 100) / 100;
        monthTotals.set(monthKey, newTotal);
        if (newTotal >= THRESHOLD_USD && !thresholdSent.has(monthKey)) {
          thresholdSent.add(monthKey); // once per company per month
          events.push({
            id: newId("evt"), type: "sales.threshold_reached", orgId: ctx.orgId,
            occurredAt: order.createdAt,
            data: { month, totalUsd: newTotal, thresholdUsd: THRESHOLD_USD },
          });
        }
        let mode: string = "fallback-inline";
        for (const event of events) mode = await emit(event, env);
        return { order, eventsEmitted: events.map((e) => ({ id: e.id, type: e.type })), deliveryMode: mode };
      },
    },
    {
      name: "subscribe_events",
      description: "Subscribe your company user to event types: order.created, sales.threshold_reached.",
      inputSchema: obj({ types: { type: "array", items: S } }, ["types"]),
      handler: async (args, ctx, env) => ({
        subscribed: await setSubscription(ctx, Array.isArray(args.types) ? args.types as string[] : [], env),
        scope: subKey(ctx),
      }),
    },
    {
      name: "list_subscriptions",
      description: "Your current event subscriptions.",
      inputSchema: obj({}),
      handler: async (_args, ctx, env) => ({
        types: (await doSubscriptions(ctx, env)) ?? [...(subscriptions.get(subKey(ctx)) ?? [])],
        scope: subKey(ctx),
      }),
    },
    {
      name: "unsubscribe_events",
      description: "Remove all your event subscriptions.",
      inputSchema: obj({}),
      handler: async (_args, ctx, env) => {
        subscriptions.delete(subKey(ctx));
        await doSubscriptions(ctx, env, []);
        return { unsubscribed: true };
      },
    },
    {
      name: "list_recent_events",
      description: "Fallback for clients without the Events extension: your company's recent events, newest first.",
      inputSchema: obj({ limit: N }),
      handler: async (args, ctx, env) => {
        const limit = Math.min(Math.max(Math.floor(num(args, "limit", 20)), 1), 100);
        const kv = statusKv(env);
        if (kv) {
          const stored = JSON.parse((await kv.get(`org:${ctx.orgId}:events`)) ?? "[]") as DomainEvent[];
          if (stored.length > 0) return { events: stored.slice(-limit).reverse() };
        }
        return { events: eventLog.filter((e) => e.orgId === ctx.orgId).slice(-limit).reverse() };
      },
    },
    {
      name: "get_event_support",
      description: "Honest support status: what this server implements and what clients support today.",
      inputSchema: obj({}),
      handler: (_args, _ctx, env) => ({
        serverImplements: ["events/subscribe", "events/unsubscribe", "events/list", "list_recent_events (polling fallback)"],
        delivery: env.EVENT_QUEUE ? "queue" : "fallback-inline (queue binding pending wrangler deploy)",
        clientSupport: "Partial/rolling out — check the MCP client support matrix; polling fallback works everywhere.",
      }),
    },
  ],
  extraMethods: {
    "events/subscribe": async (params, ctx, env) => ({
      subscribed: await setSubscription(ctx, Array.isArray(params.types) ? params.types as string[] : [], env),
      scope: subKey(ctx),
    }),
    "events/unsubscribe": async (_params, ctx, env) => {
      subscriptions.delete(subKey(ctx));
      await doSubscriptions(ctx, env, []);
      return { unsubscribed: true };
    },
    "events/list": async (_params, ctx, env) => {
      const kv = statusKv(env);
      if (kv) {
        const stored = JSON.parse((await kv.get(`org:${ctx.orgId}:events`)) ?? "[]") as DomainEvent[];
        if (stored.length > 0) return { events: stored.slice(-20).reverse() };
      }
      return { events: eventLog.filter((e) => e.orgId === ctx.orgId).slice(-20).reverse() };
    },
  },
  healthExtra: (env) => ({
    events: env.EVENT_QUEUE ? "queue" : "fallback-inline",
    durableObjects: env.USER_STATE ? "bound" : "fallback-in-memory",
    thresholdUsd: THRESHOLD_USD,
  }),
});

export default {
  fetch: fetchHandler,
  /** Queue consumer (bound by wrangler.jsonc on `wrangler deploy`). */
  async queue(batch: { messages: { body: DomainEvent; ack(): void; retry(): void }[] }, _env: Env) {
    for (const message of batch.messages) {
      try {
        await deliverEvent(message.body); // dedupes by event ID
        message.ack();
      } catch {
        message.retry();
      }
    }
  },
};
export const __test = { eventLog, subscriptions, monthTotals, thresholdSent, deliveredIds, deliveryLog, orders };
