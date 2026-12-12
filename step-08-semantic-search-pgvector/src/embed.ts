// Embeddings. Production path: Workers AI bge-m3 (@cf/baai/bge-m3, 1024
// dims) through the AI binding, stored in pgvector (migration 004) and
// searched with cosine distance under forced RLS. Fallback path (no AI
// binding — local tests, CI, and the current demo deploy): a deterministic
// hashed-token embedder with a small synonym map, same 1024-dim shape and
// cosine ranking, so tests need no network and ranking behaviour is
// reproducible. NOTES.md records which path produced the measured eval.

export const EMBEDDING_DIMS = 1024;
export const EMBEDDING_MODEL = "@cf/baai/bge-m3";

const SYNONYMS: Record<string, string[]> = {
  discount: ["rebate", "reduction", "off", "price-cut"],
  rebate: ["discount"], reduction: ["discount"],
  returns: ["refund", "send-back", "exchange"], refund: ["returns"], exchange: ["returns"],
  credit: ["payment-terms", "pay-later", "invoice"], invoice: ["credit"],
  cold: ["refrigerated", "chilled", "freezer", "vaccine"], refrigerated: ["cold"], chilled: ["cold"],
  vaccine: ["cold", "medicine"], medicine: ["vaccine", "cold"],
  delivery: ["shipping", "dispatch"], shipping: ["delivery"],
  damaged: ["broken", "faulty"], broken: ["damaged"], faulty: ["damaged"],
  limit: ["maximum", "cap", "ceiling"], maximum: ["limit"], cap: ["limit"],
  days: ["window", "period"], window: ["days"],
  bulk: ["wholesale", "volume"], wholesale: ["bulk"],
  approval: ["approve", "manager", "permission"], approve: ["approval"],
  late: ["overdue", "delayed"], overdue: ["late"],
  warranty: ["guarantee"], guarantee: ["warranty"],
  clean: ["washing", "laundry", "detergent"], washing: ["clean"],
  light: ["bulb", "lamp", "led"], bulb: ["light"],
  fan: ["cooling", "air"], cooling: ["fan", "cold"],
  rice: ["basmati", "grain"], oil: ["cooking"], cooking: ["oil"],
  hair: ["shampoo"], shampoo: ["hair"],
  keep: ["store", "storage"], store: ["keep", "storage"], storage: ["store"],
  something: [], thing: [],
};

const STOP = new Set("the a an and or of to for in on is are can i we you what how much many do does with if it this that be at by from as our your their".split(" "));

export function tokenize(text: string): string[] {
  return text.toLowerCase().replace(/[^a-z0-9%\s-]/g, " ").split(/\s+/).filter((t) => t && !STOP.has(t));
}

function hash(token: string): number {
  let h = 2166136261;
  for (let i = 0; i < token.length; i++) { h ^= token.charCodeAt(i); h = Math.imul(h, 16777619); }
  return Math.abs(h);
}

/** Deterministic test embedder: hashed bag-of-words + synonyms + bigrams,
 *  L2-normalized, 1024 dims — same interface as bge-m3 output. */
export function deterministicEmbed(text: string): number[] {
  const vec = new Array<number>(EMBEDDING_DIMS).fill(0);
  const tokens = tokenize(text);
  const add = (token: string, weight: number) => { vec[hash(token) % EMBEDDING_DIMS] += weight; };
  tokens.forEach((t, i) => {
    add(t, 1);
    for (const syn of SYNONYMS[t] ?? []) add(syn, 0.6);
    if (i + 1 < tokens.length) add(`${t}_${tokens[i + 1]}`, 0.8);
  });
  const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0)) || 1;
  return vec.map((v) => v / norm);
}

export function cosine(a: number[], b: number[]): number {
  let dot = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) dot += a[i] * b[i];
  return dot; // both sides L2-normalized
}

export interface AIBinding { run(model: string, input: { text: string[] }): Promise<{ data: number[][] }> }

/** Embed via Workers AI when bound; otherwise the deterministic fallback.
 *  Returns which path was used so answers can state it honestly. */
export async function embed(text: string, ai?: AIBinding): Promise<{ vector: number[]; source: "workers-ai-bge-m3" | "deterministic-fallback" }> {
  if (ai) {
    const out = await ai.run(EMBEDDING_MODEL, { text: [text] });
    const vector = out.data[0];
    const norm = Math.sqrt(vector.reduce((s, v) => s + v * v, 0)) || 1;
    return { vector: vector.map((v) => v / norm), source: "workers-ai-bge-m3" };
  }
  return { vector: deterministicEmbed(text), source: "deterministic-fallback" };
}
