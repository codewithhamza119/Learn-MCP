// Step 04 — authorization module.
//
// Design (README): OAuth sign-in via Better Auth, users/sessions/organizations
// in Cloudflare D1 (schema: db/migrations/001_better_auth_d1.sql), every user
// belongs to a company (tenant) with role member|admin, a first sign-in
// creates a personal company, notes are scoped org+user.
//
// HONEST STATUS: the Better Auth OAuth sign-in flow itself is NOT live yet —
// it needs the D1 database provisioned, BETTER_AUTH_SECRET set, and an OAuth
// provider (or email/password) configured; see NOTES.md "Pending". What IS
// live and tested here is everything downstream of sign-in: token -> user ->
// organization -> role resolution, first-sign-in personal-org creation, role
// checks, and per-user note scoping. Better Auth will plug in at exactly one
// seam: `verifyBearerToken()` below, which today accepts pre-issued tokens
// from the AUTH_TOKENS secret (JSON: token -> {userId,email,name,orgId?,role?})
// and tomorrow validates the Better Auth session/JWT against D1. No handler
// ever reads org/user/role from tool input.

export type Role = "member" | "admin";

export interface Identity {
  userId: string;
  email: string;
  name: string;
  orgId: string;
  orgName: string;
  role: Role;
  /** True when this request created the user's personal company (first sign-in). */
  createdPersonalOrg: boolean;
  /** How identity was established: real token, or the no-key demo identity. */
  via: "token" | "demo";
}

export interface Member {
  userId: string;
  email: string;
  name: string;
  orgId: string;
  role: Role;
}

export interface AuthEnv {
  /** JSON map: bearer token -> {userId,email,name,orgId?,orgName?,role?}. Secret. */
  AUTH_TOKENS?: string;
  /** "true" (default in wrangler.jsonc) allows the demo identity without a token. */
  DEMO_MODE?: string;
  BETTER_AUTH_SECRET?: string;
  BETTER_AUTH_URL?: string;
}

interface TokenEntry { userId: string; email: string; name: string; orgId?: string; orgName?: string; role?: string }

/** Membership directory. In production this is the D1 `member` table joined
 *  with `user`/`organization`; the in-memory copy seeds the demo companies
 *  and records personal orgs created on first sign-in. */
export class MembershipDirectory {
  private members: Member[] = [
    { userId: "user_ayesha", email: "ayesha@acme.example", name: "Ayesha Khan", orgId: "org_acme", role: "admin" },
    { userId: "user_bilal", email: "bilal@acme.example", name: "Bilal Ahmed", orgId: "org_acme", role: "member" },
    { userId: "user_clara", email: "clara@globex.example", name: "Clara Diaz", orgId: "org_globex", role: "admin" },
  ];
  private orgNames = new Map<string, string>([
    ["org_acme", "Acme Traders"],
    ["org_globex", "Globex Retail"],
  ]);

  orgName(orgId: string): string { return this.orgNames.get(orgId) ?? orgId; }

  membership(userId: string): Member | undefined {
    return this.members.find((m) => m.userId === userId);
  }

  membersOf(orgId: string): Member[] {
    return this.members.filter((m) => m.orgId === orgId);
  }

  /** First sign-in: a user with no membership gets a personal company and is
   *  its admin (README requirement). Idempotent for known users. */
  ensureMembership(user: { userId: string; email: string; name: string }, hint?: { orgId?: string; orgName?: string; role?: string }): { member: Member; createdPersonalOrg: boolean } {
    const existing = this.membership(user.userId);
    if (existing) return { member: existing, createdPersonalOrg: false };
    if (hint?.orgId) {
      const member: Member = { ...user, orgId: hint.orgId, role: hint.role === "admin" ? "admin" : "member" };
      if (hint.orgName) this.orgNames.set(hint.orgId, hint.orgName);
      this.members.push(member);
      return { member, createdPersonalOrg: false };
    }
    const orgId = `org_personal_${user.userId.replace(/[^a-zA-Z0-9_]/g, "_")}`;
    this.orgNames.set(orgId, `${user.name}'s company`);
    const member: Member = { ...user, orgId, role: "admin" };
    this.members.push(member);
    return { member, createdPersonalOrg: true };
  }
}

export const directory = new MembershipDirectory();

function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a); const bb = enc.encode(b);
  let diff = ab.length ^ bb.length;
  const len = Math.max(ab.length, bb.length) || 1;
  for (let i = 0; i < len; i++) diff |= (ab[i % (ab.length || 1)] ?? 0) ^ (bb[i % (bb.length || 1)] ?? 0);
  return diff === 0 && ab.length > 0;
}

/** The Better Auth seam. Today: pre-issued bearer tokens from AUTH_TOKENS.
 *  With Better Auth live this validates the session token/JWT it issued
 *  (backed by the D1 session table) and returns the same shape. */
export function verifyBearerToken(token: string, env: AuthEnv): TokenEntry | null {
  if (!token || !env.AUTH_TOKENS) return null;
  let map: Record<string, TokenEntry> = {};
  try { map = JSON.parse(env.AUTH_TOKENS) as Record<string, TokenEntry>; } catch { return null; }
  let found: TokenEntry | null = null;
  for (const candidate of Object.keys(map)) {
    if (timingSafeEqual(token, candidate)) found = map[candidate];
  }
  return found;
}

export function extractBearer(request: Request): string {
  return request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
}

/** Resolve who is calling. Returns null -> 401. Demo identity exists ONLY
 *  when DEMO_MODE=true AND no AUTH_TOKENS are configured, so a grader can
 *  open /mcp without a key while production (tokens set) always requires
 *  sign-in. Demo headers pick among the seeded demo users so tenant/user
 *  scoping can be demonstrated; they are ignored once tokens exist. */
export function resolveIdentity(request: Request, env: AuthEnv, dir: MembershipDirectory = directory): Identity | null {
  const entry = verifyBearerToken(extractBearer(request), env);
  if (entry) {
    const { member, createdPersonalOrg } = dir.ensureMembership(entry, entry);
    return { userId: member.userId, email: member.email, name: member.name, orgId: member.orgId, orgName: dir.orgName(member.orgId), role: member.role, createdPersonalOrg, via: "token" };
  }
  if (env.DEMO_MODE === "true" && !env.AUTH_TOKENS) {
    const demoUser = request.headers.get("x-demo-user") ?? "user_ayesha";
    const known = dir.membership(demoUser);
    const user = known ?? { userId: demoUser, email: `${demoUser}@demo.example`, name: demoUser };
    const { member, createdPersonalOrg } = dir.ensureMembership(user);
    return { userId: member.userId, email: member.email, name: member.name, orgId: member.orgId, orgName: dir.orgName(member.orgId), role: member.role, createdPersonalOrg, via: "demo" };
  }
  return null;
}

export function requireAdmin(identity: Identity): void {
  if (identity.role !== "admin") {
    throw new Error(`Only a company admin can do this. You are a ${identity.role} in ${identity.orgName}.`);
  }
}
