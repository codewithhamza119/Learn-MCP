// Step 07 — the tenant module. {orgId,userId,role,tier} is resolved ONCE per
// request from the verified identity (never from tool input; there is no
// switch-company tool) and membership is re-checked on every request, so
// removal/demotion takes effect on the very next call. Every handler receives
// the TenantContext; helpers keep KV keys, Durable Object names and queue /
// workflow / task envelopes tenant-prefixed by construction.

import { ToolError } from "./mcp.ts";
import type { Identity, Role } from "./identity.ts";

export type Tier = "shared" | "enterprise";
export interface TenantContext { orgId: string; orgName: string; userId: string; role: Role; tier: Tier }
export interface Company { orgId: string; name: string; tier: Tier }
export interface Membership { userId: string; email: string; name: string; orgId: string; role: Role }

export const COMPANIES: Company[] = [
  { orgId: "org_acme", name: "Acme Traders", tier: "shared" },
  { orgId: "org_globex", name: "Globex Retail", tier: "enterprise" },
];

// Membership directory: in production the D1 `member` table (step 04),
// re-read per request. Mutable here so invite/remove are real in demo mode.
export const memberships: Membership[] = [
  { userId: "user_ayesha", email: "ayesha@acme.example", name: "Ayesha Khan", orgId: "org_acme", role: "admin" },
  { userId: "user_bilal", email: "bilal@acme.example", name: "Bilal Ahmed", orgId: "org_acme", role: "member" },
  { userId: "user_clara", email: "clara@globex.example", name: "Clara Diaz", orgId: "org_globex", role: "admin" },
  { userId: "user_dan", email: "dan@globex.example", name: "Dan Osei", orgId: "org_globex", role: "member" },
];
const pendingInvites: { email: string; orgId: string; role: Role; invitedBy: string }[] = [];

export function companyOf(orgId: string): Company {
  const c = COMPANIES.find((x) => x.orgId === orgId);
  if (!c) throw new ToolError(`Unknown company ${orgId}.`);
  return c;
}

/** Resolve + re-check membership. A removed user's next request fails here,
 *  even though their token is still cryptographically valid. */
export function resolveTenant(identity: Identity): TenantContext {
  const m = memberships.find((x) => x.userId === identity.userId && x.orgId === identity.orgId);
  if (!m) throw new ToolError("You are no longer a member of this company. Ask a company admin to re-invite you.");
  const company = companyOf(identity.orgId);
  return { orgId: company.orgId, orgName: company.name, userId: m.userId, role: m.role, tier: company.tier };
}

export function companiesForUser(userId: string): (Company & { role: Role })[] {
  return memberships.filter((m) => m.userId === userId).map((m) => ({ ...companyOf(m.orgId), role: m.role }));
}

export function requireAdmin(ctx: TenantContext): void {
  if (ctx.role !== "admin") throw new ToolError(`Only a company admin can do this. You are a ${ctx.role} in ${ctx.orgName}.`);
}

// --- Tenant-scoped naming helpers -------------------------------------------
export function tenantKey(ctx: TenantContext, ...parts: string[]): string {
  return ["org", ctx.orgId, ...parts].join(":");
}
export function settingsKey(ctx: TenantContext): string { return tenantKey(ctx, "settings"); }
export function tenantObjectName(ctx: TenantContext, kind: string): string {
  return `org:${ctx.orgId}:${kind}`;
}
export function userObjectName(ctx: TenantContext, kind: string): string {
  return `org:${ctx.orgId}:user:${ctx.userId}:${kind}`;
}

/** Envelope carried by every queue message / Workflow run / task / event.
 *  The consumer re-checks membership before touching data (authority at run
 *  time), because the user may have been removed since enqueue. */
export interface TenantEnvelope<T> { orgId: string; userId: string; requestId: string; payload: T }
export function envelope<T>(ctx: TenantContext, payload: T): TenantEnvelope<T> {
  return { orgId: ctx.orgId, userId: ctx.userId, requestId: crypto.randomUUID(), payload };
}
export function recheckEnvelope<T>(env: TenantEnvelope<T>): TenantContext {
  const m = memberships.find((x) => x.userId === env.userId && x.orgId === env.orgId);
  if (!m) throw new ToolError(`Background work refused: user ${env.userId} is no longer a member of ${env.orgId}.`);
  const company = companyOf(env.orgId);
  return { orgId: company.orgId, orgName: company.name, userId: m.userId, role: m.role, tier: company.tier };
}

// --- Tenant router ------------------------------------------------------------
export interface TenantEnv {
  HYPERDRIVE_SHARED?: { connectionString: string };
  HYPERDRIVE_ENTERPRISE?: { connectionString: string };
  DATABASE_URL?: string;
}
/** Shared tier -> shared Hyperdrive + RLS. Enterprise -> its own Hyperdrive
 *  config to its own Neon database, same migrations. Tools never know which
 *  they got; in demo mode (nothing bound) both read the in-memory dataset,
 *  still org-scoped, and the route is reported honestly. */
export function routeTenant(ctx: TenantContext, env: TenantEnv): { tier: Tier; backend: string; connectionString: string | null } {
  if (ctx.tier === "enterprise") {
    return { tier: ctx.tier, backend: env.HYPERDRIVE_ENTERPRISE ? "dedicated Neon via HYPERDRIVE_ENTERPRISE" : "in-memory demo (dedicated Neon not provisioned)", connectionString: env.HYPERDRIVE_ENTERPRISE?.connectionString ?? null };
  }
  return { tier: ctx.tier, backend: env.HYPERDRIVE_SHARED ? "shared Neon via HYPERDRIVE_SHARED + RLS" : env.DATABASE_URL ? "shared Neon direct + RLS" : "in-memory demo (shared Neon not bound)", connectionString: env.HYPERDRIVE_SHARED?.connectionString ?? env.DATABASE_URL ?? null };
}

// --- Company settings (KV-cached under org:<orgId>:settings) ------------------
export interface KVLike { get(k: string): Promise<string | null>; put(k: string, v: string): Promise<void> }
const settingsMemory = new Map<string, string>();
const memoryKv: KVLike = {
  async get(k) { return settingsMemory.get(k) ?? null; },
  async put(k, v) { settingsMemory.set(k, v); },
};
export interface CompanySettings { currency: string; discountLimitPercent: number; returnsWindowDays: number }
const DEFAULTS: Record<string, CompanySettings> = {
  org_acme: { currency: "PKR", discountLimitPercent: 10, returnsWindowDays: 14 },
  org_globex: { currency: "USD", discountLimitPercent: 5, returnsWindowDays: 30 },
};
export async function getSettings(ctx: TenantContext, kv: KVLike = memoryKv): Promise<CompanySettings & { orgId: string; cacheKey: string }> {
  const key = settingsKey(ctx);
  const raw = await kv.get(key);
  const settings = raw ? (JSON.parse(raw) as CompanySettings) : (DEFAULTS[ctx.orgId] ?? { currency: "USD", discountLimitPercent: 0, returnsWindowDays: 7 });
  return { ...settings, orgId: ctx.orgId, cacheKey: key };
}
export async function updateSettings(ctx: TenantContext, patch: Partial<CompanySettings>, kv: KVLike = memoryKv): Promise<CompanySettings & { orgId: string; cacheKey: string }> {
  requireAdmin(ctx);
  const current = await getSettings(ctx, kv);
  const next: CompanySettings = {
    currency: patch.currency ?? current.currency,
    discountLimitPercent: patch.discountLimitPercent ?? current.discountLimitPercent,
    returnsWindowDays: patch.returnsWindowDays ?? current.returnsWindowDays,
  };
  if (!/^[A-Z]{3}$/.test(next.currency)) throw new ToolError("currency must be a 3-letter code like PKR or USD.");
  if (next.discountLimitPercent < 0 || next.discountLimitPercent > 50) throw new ToolError("discountLimitPercent must be 0-50.");
  if (!Number.isInteger(next.returnsWindowDays) || next.returnsWindowDays < 0 || next.returnsWindowDays > 365) throw new ToolError("returnsWindowDays must be a whole number 0-365.");
  await kv.put(settingsKey(ctx), JSON.stringify(next));
  return { ...next, orgId: ctx.orgId, cacheKey: settingsKey(ctx) };
}

// --- Membership admin ---------------------------------------------------------
export function inviteMember(ctx: TenantContext, email: string, role: Role): { invited: string; orgId: string; role: Role; status: string } {
  requireAdmin(ctx);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new ToolError("A valid email is required to invite a member.");
  if (memberships.some((m) => m.orgId === ctx.orgId && m.email === email)) throw new ToolError(`${email} is already a member of ${ctx.orgName}.`);
  pendingInvites.push({ email, orgId: ctx.orgId, role, invitedBy: ctx.userId });
  return { invited: email, orgId: ctx.orgId, role, status: "pending (invitation email is sent by Better Auth in production)" };
}
export function removeMember(ctx: TenantContext, userId: string): { removed: string; orgId: string } {
  requireAdmin(ctx);
  if (userId === ctx.userId) throw new ToolError("You cannot remove yourself. Ask another admin.");
  const idx = memberships.findIndex((m) => m.userId === userId && m.orgId === ctx.orgId);
  if (idx < 0) throw new ToolError(`User ${userId} is not a member of ${ctx.orgName}.`);
  memberships.splice(idx, 1);
  return { removed: userId, orgId: ctx.orgId };
}
export function membersOf(ctx: TenantContext): Membership[] {
  return memberships.filter((m) => m.orgId === ctx.orgId);
}
