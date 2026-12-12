import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { searchPolicy, findProducts, addPolicyDocument, passages } from "../src/policies.ts";
import { deterministicEmbed, cosine, EMBEDDING_DIMS } from "../src/embed.ts";
import { DEMO_USERS } from "../src/identity.ts";

const acme = { ...DEMO_USERS.user_ayesha, via: "demo" };
const bilal = { ...DEMO_USERS.user_bilal, via: "demo" };
const globex = { ...DEMO_USERS.user_clara, via: "demo" };

test("deterministic embedder: 1024 dims, normalized, stable, meaning-aware", () => {
  const a = deterministicEmbed("discount limit for staff");
  assert.equal(a.length, EMBEDDING_DIMS);
  assert.ok(Math.abs(Math.sqrt(a.reduce((s, v) => s + v * v, 0)) - 1) < 1e-9);
  assert.deepEqual(a, deterministicEmbed("discount limit for staff"));
  const near = cosine(a, deterministicEmbed("maximum rebate staff can offer"));
  const far = cosine(a, deterministicEmbed("ceiling fan cooling rooms"));
  assert.ok(near > far, `${near} > ${far}`);
});

test("cite-or-abstain: cited passage for covered, abstain for uncovered", async () => {
  const hit = await searchPolicy(acme, "How much discount can staff offer without approval?");
  assert.equal(hit.abstained, false);
  assert.ok(hit.passages[0].text.includes("10 percent"));
  assert.equal(hit.passages[0].document, "Discount Policy");
  const miss = await searchPolicy(acme, "What is the policy on staff holidays?");
  assert.equal(miss.abstained, true);
  assert.match(miss.message, /do not cover/);
});

test("tenant isolation: same question, different company limit, never cross-returned", async () => {
  const a = await searchPolicy(acme, "How much discount can sales staff offer without manager approval?");
  const g = await searchPolicy(globex, "How much discount can sales staff offer without manager approval?");
  assert.ok(a.passages[0].text.includes("10 percent"));
  assert.ok(g.passages[0].text.includes("5 percent"));
  for (const p of a.passages) assert.ok(passages.some((x) => x.orgId === "org_acme" && x.document === p.document && x.line === p.line && x.text === p.text));
  for (const p of g.passages) assert.ok(!p.text.includes("10 percent"));
});

test("find_products by meaning, scoped to company", async () => {
  const r = await findProducts(acme, "something for keeping vaccines cold");
  assert.equal(r.products[0].name, "Cold Storage Box 40L");
  assert.ok(r.products.every((p) => p.productId.startsWith("ACME-")));
  const g = await findProducts(globex, "something for keeping vaccines cold");
  assert.ok(g.products.every((p) => p.productId.startsWith("GLBX-")));
});

test("add_policy_document: admin only, replaces own doc, other company untouched", async () => {
  await assert.rejects(() => addPolicyDocument(bilal, "Warranty Policy", ["All products carry a one year warranty."]), /admin/);
  const before = passages.filter((p) => p.orgId === "org_globex").length;
  const r = await addPolicyDocument(acme, "Warranty Policy", ["All electrical products carry a one year warranty guarantee.", "Warranty claims need the original invoice."]);
  assert.equal(r.passages, 2);
  const hit = await searchPolicy(acme, "What warranty guarantee do electrical products have?");
  assert.equal(hit.abstained, false);
  assert.equal(passages.filter((p) => p.orgId === "org_globex").length, before);
  const g = await searchPolicy(globex, "What warranty guarantee do electrical products have?");
  assert.equal(g.abstained, true);
});

test("retrieval eval set: 12 questions, all pass at the chosen threshold", async () => {
  const { questions } = JSON.parse(readFileSync(new URL("../evals/retrieval.json", import.meta.url), "utf8"));
  assert.equal(questions.length, 12);
  for (const q of questions) {
    const identity = { ...DEMO_USERS[q.user], via: "demo" };
    const result = await searchPolicy(identity, q.question);
    if (q.expect === "abstain") assert.equal(result.abstained, true, q.question);
    else {
      assert.equal(result.abstained, false, q.question);
      assert.ok(result.passages.some((p) => p.document === q.expect.document && p.line === q.expect.line), q.question);
    }
  }
});
