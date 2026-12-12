// Retrieval eval: found-in-top-three + abstention over evals/retrieval.json.
// Exits non-zero if either drops below 100% of the answerable/abstain sets,
// so CI fails on a retrieval regression. Uses the deterministic embedder
// (no network); the Workers AI bge-m3 run is recorded separately in NOTES.md.
import { readFileSync } from "node:fs";
import { searchPolicy, SIMILARITY_THRESHOLD } from "../src/policies.ts";
import { DEMO_USERS } from "../src/identity.ts";

const { questions } = JSON.parse(readFileSync(new URL("../evals/retrieval.json", import.meta.url), "utf8"));
let found = 0, answerable = 0, abstained = 0, shouldAbstain = 0;
for (const q of questions) {
  const identity = { ...DEMO_USERS[q.user], via: "demo" };
  const result = await searchPolicy(identity, q.question);
  if (q.expect === "abstain") {
    shouldAbstain++;
    const ok = result.abstained === true;
    if (ok) abstained++;
    console.log(`${ok ? "PASS" : "FAIL"} abstain  ${q.org}  "${q.question}"  best=${result.bestSimilarity ?? "-"}`);
  } else {
    answerable++;
    const hit = !result.abstained && result.passages.some((p) => p.document === q.expect.document && p.line === q.expect.line);
    if (hit) found++;
    console.log(`${hit ? "PASS" : "FAIL"} top3     ${q.org}  "${q.question}"  -> ${result.abstained ? "ABSTAINED" : result.passages.map((p) => `${p.document}:${p.line}@${p.similarity}`).join(", ")}`);
  }
}
console.log(`\nfound-in-top-three: ${found}/${answerable}  abstentions: ${abstained}/${shouldAbstain}  threshold: ${SIMILARITY_THRESHOLD}  embedder: deterministic-fallback`);
if (found < answerable || abstained < shouldAbstain) process.exit(1);
