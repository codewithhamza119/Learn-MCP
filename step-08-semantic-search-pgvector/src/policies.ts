// Sales policies for two companies (README): discounts, returns, credit
// terms — each a short list of numbered rules, one passage per rule, with
// Acme's discount limit (10%) higher than Globex's (5%). In production these
// live in policy_documents/policy_passages with pgvector embeddings under
// forced RLS (migration 004), loaded by `npm run embed`; the in-memory copy
// below is the demo/fallback store with identical scoping.

import { deterministicEmbed, cosine, embed, type AIBinding } from "./embed.ts";
import { ToolError } from "./mcp.ts";
import type { Identity } from "./identity.ts";

export interface Passage { orgId: string; document: string; line: number; text: string; embedding: number[] }
export interface ProductDoc { orgId: string; productId: string; name: string; description: string; embedding: number[] }

// Abstention threshold on cosine similarity. Chosen from the retrieval eval
// (evals/retrieval.json): answered questions score above it, the two
// unanswerable ones below. Recorded in NOTES.md with the measured numbers.
export const SIMILARITY_THRESHOLD = 0.18;

const DOCS: Record<string, Record<string, string[]>> = {
  org_acme: {
    "Discount Policy": [
      "Sales staff may offer a discount of up to 10 percent on any order without manager approval.",
      "A discount above 10 percent and up to 15 percent needs written approval from the sales manager.",
      "Bulk wholesale orders of 500 units or more qualify for an extra 2 percent volume rebate.",
      "Discounts never apply to delivery charges or to already reduced clearance items.",
    ],
    "Returns Policy": [
      "Customers may return unused goods within 14 days of delivery for a full refund.",
      "Damaged or faulty items are replaced free of charge if reported within 7 days.",
      "Opened household chemicals cannot be returned unless the product is faulty.",
      "Refunds are paid to the original payment method within 5 working days.",
    ],
    "Credit Terms": [
      "Approved customers receive 30 days credit from the invoice date.",
      "Late payment beyond the credit period attracts a 1.5 percent monthly charge.",
      "New customers pay in advance for their first three orders before credit is approved.",
      "Orders are held when an account is more than 15 days overdue.",
    ],
  },
  org_globex: {
    "Discount Policy": [
      "Sales staff may offer a discount of up to 5 percent on any order without manager approval.",
      "A discount above 5 percent needs approval from the regional director.",
      "Seasonal promotions are announced monthly and cannot be combined with other discounts.",
      "Discounts never apply to delivery charges.",
    ],
    "Returns Policy": [
      "Customers may return unused goods within 30 days of delivery for a full refund.",
      "Damaged or faulty items are replaced free of charge if reported within 14 days.",
      "A restocking fee of 10 percent applies to returns without a receipt.",
      "Refunds are issued as store credit unless the item was faulty.",
    ],
    "Credit Terms": [
      "Approved customers receive 45 days credit from the invoice date.",
      "Late payment beyond the credit period attracts a 2 percent monthly charge.",
      "A credit limit is set per customer after a bank reference check.",
      "Orders are held when an account is more than 30 days overdue.",
    ],
  },
};

export const passages: Passage[] = [];
for (const [orgId, docs] of Object.entries(DOCS)) {
  for (const [document, rules] of Object.entries(docs)) {
    rules.forEach((text, i) => passages.push({ orgId, document, line: i + 1, text, embedding: deterministicEmbed(text) }));
  }
}

const PRODUCT_DESCRIPTIONS: [string, string][] = [
  ["Cooking Oil 5L", "Sunflower cooking oil for frying and everyday kitchen use, 5 litre bottle."],
  ["Basmati Rice 10kg", "Long grain basmati rice, 10 kilogram bag for households and restaurants."],
  ["LED Bulb 12W", "Energy saving LED light bulb, bright white lamp for homes and shops."],
  ["Ceiling Fan 56in", "Ceiling fan for cooling rooms with strong air flow, 56 inch blades."],
  ["Detergent 3kg", "Laundry detergent powder for washing clothes, 3 kilogram pack."],
  ["Shampoo 500ml", "Hair shampoo for daily washing, 500 millilitre bottle."],
  ["Cold Storage Box 40L", "Insulated refrigerated box for keeping vaccines and medicine cold during transport, 40 litre."],
];
export const productDocs: ProductDoc[] = [];
for (const orgId of ["org_acme", "org_globex"]) {
  PRODUCT_DESCRIPTIONS.forEach(([name, description], i) => {
    productDocs.push({ orgId, productId: `${orgId === "org_acme" ? "ACME" : "GLBX"}-P${i + 1}`, name, description, embedding: deterministicEmbed(`${name}. ${description}`) });
  });
}

export interface SearchHit { document: string; line: number; text: string; similarity: number }

// Stored seed embeddings are deterministic-fallback vectors. When Workers AI
// is bound the query vector comes from bge-m3, so candidates must be embedded
// with the SAME model or cosine similarity is meaningless (measured live
// 2026-12-13: bestSimilarity 0.022, everything abstained). Cache per isolate.
const aiVectorCache = new Map<string, number[]>();
async function candidateVectors(texts: string[], ai?: AIBinding): Promise<number[][] | null> {
  if (!ai) return null;
  const missing = texts.filter((t) => !aiVectorCache.has(t));
  if (missing.length > 0) {
    const out = await ai.run("@cf/baai/bge-m3", { text: missing });
    missing.forEach((t, i) => {
      const v = out.data[i];
      const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
      aiVectorCache.set(t, v.map((x) => x / norm));
    });
  }
  return texts.map((t) => aiVectorCache.get(t)!);
}

/** Cite-or-abstain policy search, scoped to the caller's company BEFORE
 *  ranking — another company's passages are never candidates. */
export async function searchPolicy(identity: Identity, question: string, ai?: AIBinding): Promise<unknown> {
  if (!question.trim() || question.length > 500) throw new ToolError("Ask a question up to 500 characters.");
  const { vector, source } = await embed(question, ai);
  const candidates = passages.filter((p) => p.orgId === identity.orgId);
  const aiVecs = await candidateVectors(candidates.map((p) => p.text), ai);
  const ranked = candidates
    .map((p, i) => ({ document: p.document, line: p.line, text: p.text, similarity: Math.round(cosine(vector, aiVecs ? aiVecs[i] : p.embedding) * 1000) / 1000 }))
    .sort((a, b) => b.similarity - a.similarity);
  const hits = ranked.filter((h) => h.similarity >= SIMILARITY_THRESHOLD).slice(0, 3);
  if (hits.length === 0) {
    return { abstained: true, orgId: identity.orgId, embeddingSource: source, threshold: SIMILARITY_THRESHOLD,
      bestSimilarity: ranked[0]?.similarity ?? 0,
      message: "The sales policies do not cover this question. Tell the user the policies don't cover it; do not guess an answer." };
  }
  return { abstained: false, orgId: identity.orgId, embeddingSource: source, threshold: SIMILARITY_THRESHOLD, passages: hits,
    instruction: "Answer only from these passages and cite document and line for every claim." };
}

export async function findProducts(identity: Identity, query: string, ai?: AIBinding): Promise<unknown> {
  if (!query.trim() || query.length > 500) throw new ToolError("Describe what you need, up to 500 characters.");
  const { vector, source } = await embed(query, ai);
  const candidates = productDocs.filter((p) => p.orgId === identity.orgId);
  const aiVecs = await candidateVectors(candidates.map((p) => `${p.name}. ${p.description}`), ai);
  const ranked = candidates
    .map((p, i) => ({ productId: p.productId, name: p.name, description: p.description, similarity: Math.round(cosine(vector, aiVecs ? aiVecs[i] : p.embedding) * 1000) / 1000 }))
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, 3);
  return { orgId: identity.orgId, embeddingSource: source, products: ranked };
}

/** Admin only: replace a policy document, one passage per rule, embedded
 *  through the AI binding when present (deterministic fallback otherwise). */
export async function addPolicyDocument(identity: Identity, document: string, rules: string[], ai?: AIBinding): Promise<unknown> {
  if (identity.role !== "admin") throw new ToolError(`Only a company admin can change policy documents. You are a ${identity.role}.`);
  if (!document.trim() || document.length > 100) throw new ToolError("document name is required (max 100 chars).");
  if (!Array.isArray(rules) || rules.length === 0 || rules.length > 50) throw new ToolError("rules must contain 1-50 numbered rules.");
  for (const r of rules) if (typeof r !== "string" || !r.trim() || r.length > 1000) throw new ToolError("Each rule must be text up to 1000 characters.");
  const fresh: Passage[] = [];
  let source = "deterministic-fallback";
  for (let i = 0; i < rules.length; i++) {
    const e = await embed(rules[i], ai);
    source = e.source;
    fresh.push({ orgId: identity.orgId, document: document.trim(), line: i + 1, text: rules[i].trim(), embedding: e.vector });
  }
  // Replace previous version of THIS company's document only.
  for (let i = passages.length - 1; i >= 0; i--) {
    if (passages[i].orgId === identity.orgId && passages[i].document === document.trim()) passages.splice(i, 1);
  }
  passages.push(...fresh);
  return { orgId: identity.orgId, document: document.trim(), passages: fresh.length, embeddingSource: source };
}
