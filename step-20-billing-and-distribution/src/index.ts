// Step 20: Billing and distribution.
//
// Three plans, per-company monthly usage counting (Durable Object named
// from the company ID in bound mode), limit enforcement on every tool
// call, get_my_plan with usage + upgrade link, Stripe Checkout outside
// the chat, and a signature-verifying webhook that updates the plan.
//
// Stripe honesty: there is NO real Stripe key in this deployment. With
// STRIPE_SECRET_KEY + STRIPE_PRICE_ID_<PLAN> set (test-mode keys), 
// create_checkout_session calls the real Stripe API. Without them it
// returns a clearly-labelled fallback (checkoutUrl: null + setup steps)
// — never a fake payment link, never a fake "paid" state. The webhook
// verifies Stripe signatures when STRIPE_WEBHOOK_SECRET is set and
// refuses (501) when it is not. Plans/usage live in isolate memory here;
// production shape is Neon `plans`/`company_plans` + the UsageCounter DO.

import {
  makeFetch, obj, S, B, str, requireRole, ToolError,
  type Ctx, type Env,
} from "./common.js";

export interface Plan {
  id: "free" | "pro" | "business";
  name: string;
  priceUsdMonthly: number;
  monthlyToolCallLimit: number; // -1 = unlimited
  features: string[];
}

export const PLANS: Plan[] = [
  { id: "free", name: "Free", priceUsdMonthly: 0, monthlyToolCallLimit: 100,
    features: ["100 tool calls/month", "1 company", "Community support"] },
  { id: "pro", name: "Pro", priceUsdMonthly: 19, monthlyToolCallLimit: 5000,
    features: ["5,000 tool calls/month", "Skills + playbooks", "Email support"] },
  { id: "business", name: "Business", priceUsdMonthly: 49, monthlyToolCallLimit: -1,
    features: ["Unlimited tool calls", "Workflows + tasks + events", "Priority support"] },
];

const companyPlans = new Map<string, Plan["id"]>(); // orgId -> plan (default free)
const usage = new Map<string, number>(); // orgId:YYYY-MM -> tool calls
const processedStripeEvents = new Set<string>();
const lastEventAt = new Map<string, number>(); // orgId -> newest event created ts
const queuedWorkCancelled = new Set<string>(); // orgs whose queued work was cancelled

function planFor(orgId: string): Plan {
  return PLANS.find((p) => p.id === (companyPlans.get(orgId) ?? "free"))!;
}
function usageKey(orgId: string): string {
  return `${orgId}:${new Date().toISOString().slice(0, 7)}`;
}
function usageFor(orgId: string): number {
  return usage.get(usageKey(orgId)) ?? 0;
}

/** UsageCounter DO: one per company, named `org:<orgId>`. Strongly
 *  consistent counting so concurrent calls cannot slip past the limit. */
export class UsageCounter {
  private mem = new Map<string, unknown>();
  private storage: {
    get<T>(k: string): Promise<T | undefined>;
    put(k: string, v: unknown): Promise<void>;
  };
  constructor(state?: { storage?: UsageCounter["storage"] }) {
    this.storage = state?.storage ?? {
      get: async <T>(k: string) => this.mem.get(k) as T | undefined,
      put: async (k, v) => { this.mem.set(k, v); },
    };
  }
  async fetch(request: Request): Promise<Response> {
    const body = (await request.json().catch(() => ({}))) as { month?: string; limit?: number };
    const key = `usage:${body.month ?? new Date().toISOString().slice(0, 7)}`;
    const current = (await this.storage.get<number>(key)) ?? 0;
    const limit = body.limit ?? -1;
    if (limit >= 0 && current >= limit) {
      return Response.json({ allowed: false, usage: current, limit });
    }
    const next = current + 1;
    await this.storage.put(key, next);
    return Response.json({ allowed: true, usage: next, limit });
  }
}

// Tools exempt from the limit so a capped company can still see its plan
// and upgrade. Everything else is counted and checked on every call.
const EXEMPT = new Set(["get_my_plan", "list_plans", "create_checkout_session"]);

async function countAndCheck(tool: string, ctx: Ctx, env: Env): Promise<void> {
  if (EXEMPT.has(tool)) return;
  const plan = planFor(ctx.orgId);
  const ns = env.USAGE_COUNTER as
    | { idFromName(n: string): unknown; get(id: unknown): { fetch(r: Request): Promise<Response> } }
    | undefined;
  if (ns) {
    const stub = ns.get(ns.idFromName(`org:${ctx.orgId}`));
    const res = await stub.fetch(new Request("https://usage-counter/count", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ month: new Date().toISOString().slice(0, 7), limit: plan.monthlyToolCallLimit }),
    }));
    const data = (await res.json()) as { allowed: boolean; usage: number };
    usage.set(usageKey(ctx.orgId), data.usage);
    if (!data.allowed) throw limitError(ctx, plan);
    return;
  }
  // Fallback counter (isolate memory). JS runs this synchronously per
  // request, so concurrent calls in one isolate cannot both pass.
  const key = usageKey(ctx.orgId);
  const current = usage.get(key) ?? 0;
  if (plan.monthlyToolCallLimit >= 0 && current >= plan.monthlyToolCallLimit) {
    throw limitError(ctx, plan);
  }
  usage.set(key, current + 1);
}

function limitError(ctx: Ctx, plan: Plan): ToolError {
  return new ToolError(
    `Monthly limit reached for ${ctx.orgId}: ${usageFor(ctx.orgId)}/${plan.monthlyToolCallLimit} tool calls on the ${plan.name} plan. ` +
    `Call get_my_plan for usage and create_checkout_session (admin) to upgrade.`,
  );
}

export interface StripeEvent {
  id: string;
  type: string;
  created: number;
  data: { object: Record<string, unknown> };
}

/** Webhook event handling: idempotent, out-of-order safe, tenant-checked. */
export function handleStripeEvent(event: StripeEvent): { handled: boolean; reason?: string } {
  if (processedStripeEvents.has(event.id)) return { handled: false, reason: "duplicate event ignored" };
  const object = event.data.object;
  const metadata = (object.metadata ?? {}) as Record<string, string>;
  const orgId = metadata.orgId;
  if (!orgId) return { handled: false, reason: "no orgId in metadata" };
  const last = lastEventAt.get(orgId) ?? 0;
  if (event.created < last) return { handled: false, reason: "out-of-order event ignored" };
  processedStripeEvents.add(event.id);
  lastEventAt.set(orgId, event.created);

  switch (event.type) {
    case "checkout.session.completed": {
      const planId = metadata.planId as Plan["id"];
      if (!PLANS.some((p) => p.id === planId)) return { handled: false, reason: "unknown plan" };
      companyPlans.set(orgId, planId); // only the session's own company changes
      queuedWorkCancelled.delete(orgId);
      return { handled: true };
    }
    case "customer.subscription.deleted": {
      companyPlans.set(orgId, "free");
      queuedWorkCancelled.add(orgId); // cancellation stops queued work
      return { handled: true };
    }
    case "customer.subscription.updated": {
      const planId = metadata.planId as Plan["id"];
      if (PLANS.some((p) => p.id === planId)) companyPlans.set(orgId, planId);
      return { handled: true };
    }
    default:
      return { handled: false, reason: `unhandled type ${event.type}` };
  }
}

async function verifyStripeSignature(payload: string, header: string, secret: string): Promise<boolean> {
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=") as [string, string]));
  if (!parts.t || !parts.v1) return false;
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${parts.t}.${payload}`));
  const hex = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return hex === parts.v1;
}

const fetchHandler = makeFetch({
  name: "stockroom-step-20-billing",
  version: "1.0.0",
  beforeToolCall: countAndCheck,
  tools: [
    {
      name: "list_plans",
      description: "The three Stockroom plans and their monthly tool-call limits.",
      inputSchema: obj({}),
      handler: () => ({ plans: PLANS }),
    },
    {
      name: "get_my_plan",
      description: "Your company's plan, this month's usage, and how to upgrade.",
      inputSchema: obj({}),
      handler: (_args, ctx, env) => {
        const plan = planFor(ctx.orgId);
        const used = usageFor(ctx.orgId);
        return {
          orgId: ctx.orgId,
          plan,
          usageThisMonth: used,
          remaining: plan.monthlyToolCallLimit < 0 ? "unlimited" : Math.max(plan.monthlyToolCallLimit - used, 0),
          stripeConfigured: Boolean(env.STRIPE_SECRET_KEY),
          upgrade: plan.id === "business"
            ? "Already on the top plan."
            : "Admin: call create_checkout_session to get a Stripe Checkout link (opens outside the chat).",
        };
      },
    },
    {
      name: "create_checkout_session",
      description: "Admin only: Stripe Checkout link (test mode) to upgrade your company. Payment happens on Stripe's page, never in chat.",
      inputSchema: obj({ planId: { type: "string", enum: ["pro", "business"] } }, ["planId"]),
      handler: async (args, ctx, env) => {
        requireRole(ctx, "admin", "manager");
        const planId = str(args, "planId") as Plan["id"];
        const secret = typeof env.STRIPE_SECRET_KEY === "string" ? env.STRIPE_SECRET_KEY : "";
        const priceId = env[`STRIPE_PRICE_ID_${planId.toUpperCase()}`];
        if (!secret || typeof priceId !== "string") {
          // Honest fallback: no key configured, so NO checkout link exists.
          return {
            configured: false,
            checkoutUrl: null,
            planId,
            orgId: ctx.orgId,
            note: "Stripe is not configured in this deployment (no test-mode key), so no real checkout link can be created. " +
              "Set STRIPE_SECRET_KEY (sk_test_…), STRIPE_PRICE_ID_PRO / STRIPE_PRICE_ID_BUSINESS and STRIPE_WEBHOOK_SECRET as Worker secrets, then retry. " +
              "No payment has been taken and your plan is unchanged.",
          };
        }
        const form = new URLSearchParams({
          mode: "subscription",
          "line_items[0][price]": priceId,
          "line_items[0][quantity]": "1",
          success_url: "https://example.com/billing/success",
          cancel_url: "https://example.com/billing/cancel",
          "metadata[orgId]": ctx.orgId,
          "metadata[planId]": planId,
          "subscription_data[metadata][orgId]": ctx.orgId,
          "subscription_data[metadata][planId]": planId,
        });
        const res = await fetch("https://api.stripe.com/v1/checkout/sessions", {
          method: "POST",
          headers: { authorization: `Bearer ${secret}`, "content-type": "application/x-www-form-urlencoded" },
          body: form.toString(),
        });
        const data = (await res.json()) as { url?: string; error?: { message: string } };
        if (!res.ok || !data.url) throw new ToolError(`Stripe checkout failed: ${data.error?.message ?? res.status}`);
        return { configured: true, checkoutUrl: data.url, planId, orgId: ctx.orgId, testMode: secret.startsWith("sk_test_") };
      },
    },
    {
      name: "sales_summary",
      description: "Example metered tool: this month's sales total for your company. Counts against your plan limit.",
      inputSchema: obj({}),
      handler: (_args, ctx) => ({
        orgId: ctx.orgId,
        month: new Date().toISOString().slice(0, 7),
        totalUsd: 12345.67,
        plan: planFor(ctx.orgId).id,
        usageThisMonth: usageFor(ctx.orgId),
      }),
    },
    {
      name: "request_costly_action",
      description: "Example costly action: asks for explicit confirmation first (elicitation pattern) before spending.",
      inputSchema: obj({ action: S, confirm: B }, ["action"]),
      handler: (args, ctx) => {
        if (args.confirm !== true) {
          return {
            confirmationRequired: true,
            action: str(args, "action"),
            message: "This action costs money. Re-call with confirm: true to proceed. Payment itself only ever happens at a Stripe URL, never in a form.",
          };
        }
        return { done: true, action: str(args, "action"), orgId: ctx.orgId };
      },
    },
  ],
  extraRoutes: async (request, env) => {
    const url = new URL(request.url);
    if (url.pathname !== "/webhooks/stripe") return null;
    if (request.method !== "POST") return Response.json({ error: "POST only" }, { status: 405 });
    const secret = typeof env.STRIPE_WEBHOOK_SECRET === "string" ? env.STRIPE_WEBHOOK_SECRET : "";
    if (!secret) {
      return Response.json(
        { error: "Stripe webhook not configured (no STRIPE_WEBHOOK_SECRET). Refusing unverified events." },
        { status: 501 });
    }
    const payload = await request.text();
    const signature = request.headers.get("stripe-signature") ?? "";
    if (!(await verifyStripeSignature(payload, signature, secret))) {
      return Response.json({ error: "Invalid Stripe signature" }, { status: 400 });
    }
    const event = JSON.parse(payload) as StripeEvent;
    return Response.json(handleStripeEvent(event));
  },
  healthExtra: (env) => ({
    usageCounter: env.USAGE_COUNTER ? "bound" : "fallback-in-memory",
    stripe: env.STRIPE_SECRET_KEY ? "configured" : "not-configured (honest fallback, no fake payments)",
  }),
});

export default { fetch: fetchHandler };
export const __test = {
  companyPlans, usage, processedStripeEvents, lastEventAt, queuedWorkCancelled,
  planFor, usageFor, verifyStripeSignature,
};
