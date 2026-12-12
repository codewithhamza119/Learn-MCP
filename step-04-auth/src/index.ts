// Step 04 — notes server behind sign-in (Better Auth + D1 design; see
// src/auth.ts and NOTES.md for the honest live/pending split).
import { handleMcp, health, unauthorized, protectedResourceMetadata, ToolError, type ToolDef } from "./mcp.ts";
import { resolveIdentity, requireAdmin, directory, type AuthEnv, type Identity } from "./auth.ts";
import { NotesStore, type KVLike } from "./notes.ts";

export interface Env extends AuthEnv { NOTES_KV?: KVLike; DB?: unknown }

const str = (v: unknown, field: string, max = 2000): string => {
  if (typeof v !== "string" || v.trim().length === 0 || v.length > max) throw new ToolError(`${field} must be a non-empty string up to ${max} characters.`);
  return v.trim();
};

export function buildTools(identity: Identity, store: NotesStore): ToolDef[] {
  return [
    { name: "whoami", title: "Who am I", description: "Show the signed-in user, their company and role, resolved from the token — never from tool input.", readOnly: true,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      handler: () => ({ userId: identity.userId, email: identity.email, name: identity.name, orgId: identity.orgId, orgName: identity.orgName, role: identity.role, via: identity.via, createdPersonalOrg: identity.createdPersonalOrg, notesBackend: store.backend }) },
    { name: "create_note", title: "Create note", description: "Create a private note for the signed-in user in their company.", readOnly: false,
      inputSchema: { type: "object", properties: { title: { type: "string", maxLength: 200 }, body: { type: "string", maxLength: 10000 } }, required: ["title", "body"], additionalProperties: false },
      handler: (a) => store.create(identity, str(a.title, "title", 200), str(a.body, "body", 10000)) },
    { name: "list_notes", title: "List my notes", description: "List only the signed-in user's own notes.", readOnly: true,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      handler: async () => ({ orgId: identity.orgId, userId: identity.userId, notes: await store.list(identity) }) },
    { name: "get_note", title: "Get note", description: "Read one of your own notes by id. Another user's note id will not be found.", readOnly: true,
      inputSchema: { type: "object", properties: { note_id: { type: "string", maxLength: 64 } }, required: ["note_id"], additionalProperties: false },
      handler: (a) => store.get(identity, str(a.note_id, "note_id", 64)) },
    { name: "update_note", title: "Update note", description: "Update title and/or body of one of your own notes.", readOnly: false,
      inputSchema: { type: "object", properties: { note_id: { type: "string", maxLength: 64 }, title: { type: "string", maxLength: 200 }, body: { type: "string", maxLength: 10000 } }, required: ["note_id"], additionalProperties: false },
      handler: (a) => store.update(identity, str(a.note_id, "note_id", 64), { title: a.title === undefined ? undefined : str(a.title, "title", 200), body: a.body === undefined ? undefined : str(a.body, "body", 10000) }) },
    { name: "delete_note", title: "Delete note", description: "Delete one of your own notes.", readOnly: false,
      inputSchema: { type: "object", properties: { note_id: { type: "string", maxLength: 64 } }, required: ["note_id"], additionalProperties: false },
      handler: (a) => store.delete(identity, str(a.note_id, "note_id", 64)) },
    { name: "list_company_members", title: "List company members (admin)", description: "Admin only: list members of the signed-in user's company with their roles.", readOnly: true,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      handler: () => { try { requireAdmin(identity); } catch (e) { throw new ToolError(e instanceof Error ? e.message : "Forbidden"); } return { orgId: identity.orgId, orgName: identity.orgName, members: directory.membersOf(identity.orgId) }; } },
  ];
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const origin = url.origin;
    if (url.pathname === "/health") return health("learn-mcp-step-04-auth", { auth: env.AUTH_TOKENS ? "token required" : "demo identity (AUTH_TOKENS not set)" });
    if (url.pathname === "/.well-known/oauth-protected-resource") {
      return protectedResourceMetadata(origin, env.BETTER_AUTH_URL ?? origin);
    }
    if (url.pathname !== "/mcp") return Response.json({ error: "Not found. The MCP endpoint is /mcp." }, { status: 404 });
    const identity = resolveIdentity(request, env);
    if (!identity) return unauthorized(origin);
    const store = new NotesStore(env.NOTES_KV);
    return handleMcp(request, { name: "stockroom-notes-auth", version: "1.0.0" }, buildTools(identity, store));
  },
};
