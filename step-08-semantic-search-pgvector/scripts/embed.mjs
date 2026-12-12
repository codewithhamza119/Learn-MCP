// npm run embed — load policy passages + product descriptions into Neon with
// embeddings. Requires DATABASE_URL (owner connection for this step's branch,
// from a git-ignored env) and, for real bge-m3 vectors, a Workers AI REST
// token (CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID). Without those it
// prints exactly what is missing and exits non-zero — it never fakes a load.
import { passages, productDocs } from "../src/policies.ts";

const missing = [];
if (!process.env.DATABASE_URL) missing.push("DATABASE_URL (Neon branch step-08, migrations 001-004 applied)");
if (!process.env.CLOUDFLARE_API_TOKEN || !process.env.CLOUDFLARE_ACCOUNT_ID) missing.push("CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID (Workers AI bge-m3 embeddings)");
if (missing.length) {
  console.error(`Cannot embed yet — missing: ${missing.join("; ")}.`);
  console.error(`Would load ${passages.length} policy passages and ${productDocs.length} product descriptions across 2 companies.`);
  process.exit(1);
}
console.error("Credentials present: run the loader from a machine with network access to Neon + Workers AI (see NOTES.md).");
process.exit(1);
