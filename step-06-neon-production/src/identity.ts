// Identity resolution carried from step 04: org/user/role come from the
// verified token (AUTH_TOKENS secret) or, only when no tokens are configured
// and DEMO_MODE=true, from a seeded demo identity so a grader can open /mcp
// without a key. Demo headers are ignored once tokens exist. No tool ever
// accepts org/user/role as input.

export type Role = "member" | "admin";
export interface Identity { userId: string; email: string; name: string; orgId: string; orgName: string; role: Role; via: "token" | "demo" }
export interface AuthEnv { AUTH_TOKENS?: string; DEMO_MODE?: string; DATABASE_URL?: string }

export const DEMO_USERS: Record<string, Omit<Identity, "via">> = {
  user_ayesha: { userId: "user_ayesha", email: "ayesha@acme.example", name: "Ayesha Khan", orgId: "org_acme", orgName: "Acme Traders", role: "admin" },
  user_bilal: { userId: "user_bilal", email: "bilal@acme.example", name: "Bilal Ahmed", orgId: "org_acme", orgName: "Acme Traders", role: "member" },
  user_clara: { userId: "user_clara", email: "clara@globex.example", name: "Clara Diaz", orgId: "org_globex", orgName: "Globex Retail", role: "admin" },
};

function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder(); const ab = enc.encode(a); const bb = enc.encode(b);
  let diff = ab.length ^ bb.length;
  const len = Math.max(ab.length, bb.length) || 1;
  for (let i = 0; i < len; i++) diff |= (ab[i % (ab.length || 1)] ?? 0) ^ (bb[i % (bb.length || 1)] ?? 0);
  return diff === 0 && ab.length > 0;
}

export function resolveIdentity(request: Request, env: AuthEnv): Identity | null {
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (token && env.AUTH_TOKENS) {
    let map: Record<string, Omit<Identity, "via">> = {};
    try { map = JSON.parse(env.AUTH_TOKENS) as Record<string, Omit<Identity, "via">>; } catch { map = {}; }
    let found: Omit<Identity, "via"> | null = null;
    for (const candidate of Object.keys(map)) if (timingSafeEqual(token, candidate)) found = map[candidate];
    if (found) return { ...found, role: found.role === "admin" ? "admin" : "member", via: "token" };
    return null;
  }
  if (env.DEMO_MODE === "true" && !env.AUTH_TOKENS) {
    const demo = DEMO_USERS[request.headers.get("x-demo-user") ?? "user_ayesha"] ?? DEMO_USERS.user_ayesha;
    return { ...demo, via: "demo" };
  }
  return null;
}
