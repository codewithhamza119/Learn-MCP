// Step 07 — multi-tenant sales server. Tenant context resolved once per
// request; company tools + step-06 data tools all run inside it.
import { handleMcp, health, unauthorized, protectedResourceMetadata, ToolError, type ToolDef, type ResourceDef } from "./mcp.ts";
import { resolveIdentity, type AuthEnv, type Identity } from "./identity.ts";
import { resolveTenant, routeTenant, companiesForUser, getSettings, updateSettings, inviteMember, removeMember, membersOf, tenantKey, type TenantContext, type TenantEnv, type KVLike } from "./tenant.ts";
import { listOrders, getOrder, salesSummary } from "./orders.ts";

export interface Env extends AuthEnv, TenantEnv { SETTINGS_KV?: KVLike }

export function buildTools(ctx: TenantContext, env: Env): ToolDef[] {
  const route = routeTenant(ctx, env);
  const asIdentity = (c: TenantContext): Identity => ({ userId: c.userId, email: "", name: "", orgId: c.orgId, orgName: c.orgName, role: c.role, via: "demo" });
  return [
    { name: "whoami", title: "Who am I", description: "Tenant context for this request: company, user, role, tier and database route.", readOnly: true,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      handler: () => ({ ...ctx, route }) },
    { name: "list_my_companies", title: "My companies", description: "Companies the signed-in user belongs to, with role and tier. There is no switch-company tool: the company is chosen at sign-in and fixed in the token.", readOnly: true,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      handler: () => ({ userId: ctx.userId, companies: companiesForUser(ctx.userId), activeOrgId: ctx.orgId }) },
    { name: "get_company_settings", title: "Company settings", description: "Your company's settings (currency, discount limit, returns window), cached in KV under org:<orgId>:settings.", readOnly: true,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      handler: () => getSettings(ctx, env.SETTINGS_KV) },
    { name: "update_company_settings", title: "Update company settings (admin)", description: "Admin only: update your company's currency, discount limit percent or returns window days.", readOnly: false,
      inputSchema: { type: "object", properties: { currency: { type: "string", pattern: "^[A-Z]{3}$" }, discount_limit_percent: { type: "number", minimum: 0, maximum: 50 }, returns_window_days: { type: "integer", minimum: 0, maximum: 365 } }, additionalProperties: false },
      handler: (a) => updateSettings(ctx, { currency: a.currency === undefined ? undefined : String(a.currency), discountLimitPercent: a.discount_limit_percent === undefined ? undefined : Number(a.discount_limit_percent), returnsWindowDays: a.returns_window_days === undefined ? undefined : Number(a.returns_window_days) }, env.SETTINGS_KV) },
    { name: "invite_member", title: "Invite member (admin)", description: "Admin only: invite a person to your company by email with a role.", readOnly: false,
      inputSchema: { type: "object", properties: { email: { type: "string", maxLength: 200 }, role: { type: "string", enum: ["member", "admin"] } }, required: ["email"], additionalProperties: false },
      handler: (a) => inviteMember(ctx, String(a.email ?? ""), a.role === "admin" ? "admin" : "member") },
    { name: "remove_member", title: "Remove member (admin)", description: "Admin only: remove a member from your company. Their next request is refused, even with a valid token.", readOnly: false,
      inputSchema: { type: "object", properties: { user_id: { type: "string", maxLength: 64 } }, required: ["user_id"], additionalProperties: false },
      handler: (a) => removeMember(ctx, String(a.user_id ?? "")) },
    { name: "list_company_members", title: "List company members", description: "Members of your company with roles.", readOnly: true,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      handler: () => ({ orgId: ctx.orgId, members: membersOf(ctx) }) },
    { name: "list_orders", title: "List orders", description: "Your company's orders, cursor-paginated (step 06 tool, tenant-routed).", readOnly: true,
      inputSchema: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 50 }, cursor: { type: "string", maxLength: 200 } }, additionalProperties: false },
      handler: (a) => ({ ...listOrders(asIdentity(ctx), { limit: a.limit === undefined ? undefined : Number(a.limit), cursor: a.cursor === undefined ? undefined : String(a.cursor) }), tier: ctx.tier, backend: route.backend }) },
    { name: "get_order", title: "Get order", description: "One order of your company by id. Another company's id is refused.", readOnly: true,
      inputSchema: { type: "object", properties: { order_id: { type: "string", maxLength: 64 } }, required: ["order_id"], additionalProperties: false },
      handler: (a) => getOrder(asIdentity(ctx), String(a.order_id ?? "")) },
    { name: "get_sales_summary", title: "Sales summary", description: "Revenue by month, product or customer for your company only.", readOnly: true,
      inputSchema: { type: "object", properties: { group_by: { type: "string", enum: ["month", "product", "customer"] } }, required: ["group_by"], additionalProperties: false },
      handler: (a) => { if (!["month", "product", "customer"].includes(String(a.group_by))) throw new ToolError("group_by must be month, product or customer."); return salesSummary(asIdentity(ctx), a.group_by as "month" | "product" | "customer"); } },
  ];
}

export function buildResources(ctx: TenantContext): ResourceDef[] {
  return [{
    uri: `stockroom://company/${ctx.orgId}/settings`,
    name: "Company settings",
    description: "Settings of the signed-in user's company only.",
    mimeType: "application/json",
    read: async () => JSON.stringify(await getSettings(ctx)),
  }];
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") return health("learn-mcp-step-07-multi-tenancy", { tenants: "shared (RLS) + enterprise (dedicated)" });
    if (url.pathname === "/.well-known/oauth-protected-resource") return protectedResourceMetadata(url.origin, url.origin);
    if (url.pathname !== "/mcp") return Response.json({ error: "Not found. The MCP endpoint is /mcp." }, { status: 404 });
    const identity = resolveIdentity(request, env);
    if (!identity) return unauthorized(url.origin);
    let ctx: TenantContext;
    try { ctx = resolveTenant(identity); }
    catch (e) { return Response.json({ error: e instanceof Error ? e.message : "Forbidden" }, { status: 403 }); }
    // Resource URIs are tenant-checked too: a guessed URI naming another
    // company is refused before dispatch (cross-tenant suite covers this).
    if (request.method === "POST") {
      const clone = request.clone();
      try {
        const body = (await clone.json()) as { method?: string; params?: { uri?: string } };
        if (body.method === "resources/read" && typeof body.params?.uri === "string") {
          const m = body.params.uri.match(/^stockroom:\/\/company\/([^/]+)\//);
          if (m && m[1] !== ctx.orgId) {
            return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32002, message: "Resource belongs to another company." } });
          }
        }
      } catch { /* handleMcp reports parse errors */ }
    }
    void tenantKey;
    return handleMcp(request, { name: "stockroom-sales-tenancy", version: "1.0.0" }, buildTools(ctx, env), buildResources(ctx));
  },
};
