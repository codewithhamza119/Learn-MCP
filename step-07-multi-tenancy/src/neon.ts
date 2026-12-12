// Neon over HTTPS (serverless HTTP query endpoint) — no driver dependency,
// works in Workers and Node. POST https://<host>/sql with the connection
// string in the Neon-Connection-String header; parameterized queries only.
// The connection string comes from the DATABASE_URL secret and is never
// logged or returned.

export async function neonQuery(databaseUrl: string, query: string, params: unknown[] = []): Promise<Record<string, unknown>[]> {
  const host = new URL(databaseUrl).host;
  const res = await fetch(`https://${host}/sql`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Neon-Connection-String": databaseUrl },
    body: JSON.stringify({ query, params }),
  });
  if (!res.ok) throw new Error(`Neon query failed (${res.status}). Check DATABASE_URL and that migrations are applied.`);
  const body = (await res.json()) as { rows?: Record<string, unknown>[] };
  return body.rows ?? [];
}

/** Query guard (step 06 "query check"): every business-table query must carry
 *  the tenant filter. Returns the offending SQL or null. Tests plant a bug
 *  (WHERE clause removed) and prove this catches it. */
export function findUnscopedQuery(queries: string[]): string | null {
  for (const q of queries) {
    if (/\b(from|join)\s+(customers|products|orders|order_items|categories|policy_documents|policy_passages)\b/i.test(q)
      && !/org_id\s*=\s*\$1/i.test(q) && !/app\.tenant_id/i.test(q)) {
      return q;
    }
  }
  return null;
}
