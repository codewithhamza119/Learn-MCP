// Per-company rate limiting for the MCP endpoint (11 Dec 2026).
//
// Real multi-tenant products rate-limit per customer so one runaway client
// cannot starve the rest. This is a fixed-window counter in isolate
// memory: 120 requests/minute per company by default, override with the
// STOCKROOM_RATE_LIMIT_PER_MIN Worker variable.
//
// Honest limits (see NOTES.md): Workers run many isolates, so the counter
// is per isolate, not global — a company spread across isolates gets a
// higher effective ceiling. The Durable Object version (step 11 pattern,
// one object per company, strongly consistent) is the documented upgrade
// for a hard global limit; this in-memory limiter is the safe,
// zero-deploy-risk step that fits deadline day.
export class RateLimiter {
  private windows = new Map<string, { window: number; count: number }>();

  constructor(private now: () => number = () => Date.now()) {}

  /** True if the request is within the per-minute budget for this key. */
  allow(key: string, perMin: number): boolean {
    const window = Math.floor(this.now() / 60_000);
    const bucket = this.windows.get(key);
    if (!bucket || bucket.window !== window) {
      this.windows.set(key, { window, count: 1 });
      return true;
    }
    if (bucket.count >= perMin) return false;
    bucket.count += 1;
    return true;
  }
}

/** Parse the per-minute budget from env; default 120, clamped 1–10,000. */
export function rateLimitPerMin(raw: string | undefined): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 120;
  return Math.min(10_000, Math.max(1, Math.floor(n)));
}
