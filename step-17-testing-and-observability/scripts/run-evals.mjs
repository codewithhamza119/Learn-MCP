#!/usr/bin/env node
// Step 17 eval runner — two modes, honestly labelled:
//
// 1. Offline validation (always runs, no key, no cost): checks the eval
//    set is well-formed — 30 prompts, every expectedTool is a real tool
//    the server exposes, prompts are unique. This catches a broken eval
//    set; it does NOT measure model behaviour and never claims to.
//
// 2. Choice-only model eval (only when ANTHROPIC_API_KEY is set): sends
//    each prompt to the Claude API with the server's tool definitions and
//    records which tool the model chooses, without executing anything.
//    Writes evals/results-automated.json with pass/fail per prompt.
//    Costs a little per run. Without a key this part is skipped and the
//    script says so — the manual pass (evals/README.md) is then the
//    evidence, per the step checklist's zero-cost alternative.
//
// Usage: npm run evals   (ANTHROPIC_API_KEY=... npm run evals for mode 2)

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const evalSet = JSON.parse(readFileSync(join(here, "..", "evals", "eval-set.json"), "utf8"));

// Tool definitions as the server advertises them (kept in sync with
// src/index.ts buildServer; the integration test asserts the live list).
const TOOLS = [
  { name: "list_records", description: "List records belonging to your company (from your API key), newest first.", input_schema: { type: "object", properties: {} } },
  { name: "get_record", description: "Read one of your company's records in full by its id. Use list_records or search_records first if you do not know the id.", input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
  { name: "search_records", description: "Search your company's records by a word in the title or body. Use this when the user asks about a topic, customer or keyword.", input_schema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } },
  { name: "create_record", description: "Create a record for your company when the user asks to save/note/record something. Needs the write scope.", input_schema: { type: "object", properties: { title: { type: "string" }, body: { type: "string" } }, required: ["title", "body"] } },
  { name: "get_stats", description: "How many records your company has. Use this when the user asks for counts or an overview.", input_schema: { type: "object", properties: {} } },
];

function validateOffline() {
  const errors = [];
  if (!Array.isArray(evalSet) || evalSet.length !== 30) {
    errors.push(`eval set must contain exactly 30 prompts, found ${evalSet?.length}`);
  }
  const toolNames = new Set(TOOLS.map((t) => t.name));
  const seen = new Set();
  for (const item of evalSet) {
    if (!item.prompt || typeof item.prompt !== "string") errors.push(`#${item.id}: missing prompt`);
    if (!toolNames.has(item.expectedTool)) errors.push(`#${item.id}: expectedTool "${item.expectedTool}" is not a server tool`);
    if (seen.has(item.prompt)) errors.push(`#${item.id}: duplicate prompt`);
    seen.add(item.prompt);
  }
  const coverage = {};
  for (const item of evalSet) coverage[item.expectedTool] = (coverage[item.expectedTool] ?? 0) + 1;
  for (const tool of toolNames) {
    if (!coverage[tool]) errors.push(`no eval prompt expects ${tool}`);
  }
  return { errors, coverage };
}

async function runChoiceOnly(apiKey) {
  const model = process.env.EVAL_MODEL ?? "claude-sonnet-4-5";
  const results = [];
  for (const item of evalSet) {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model,
        max_tokens: 256,
        tools: TOOLS,
        messages: [{ role: "user", content: item.prompt }],
      }),
    });
    if (!res.ok) throw new Error(`Claude API ${res.status}: ${await res.text()}`);
    const body = await res.json();
    const toolUse = (body.content ?? []).find((b) => b.type === "tool_use");
    const chosen = toolUse?.name ?? null;
    results.push({ id: item.id, prompt: item.prompt, expectedTool: item.expectedTool, chosenTool: chosen, pass: chosen === item.expectedTool });
    console.log(`#${item.id} ${chosen === item.expectedTool ? "PASS" : "FAIL"} expected=${item.expectedTool} chosen=${chosen}`);
  }
  const passed = results.filter((r) => r.pass).length;
  const summary = { ranAt: new Date().toISOString(), model, mode: "choice-only", passed, total: results.length, results };
  writeFileSync(join(here, "..", "evals", "results-automated.json"), JSON.stringify(summary, null, 2) + "\n");
  console.log(`\nChoice-only eval: ${passed}/${results.length} passed. Results: evals/results-automated.json`);
  return passed === results.length;
}

const { errors, coverage } = validateOffline();
if (errors.length) {
  console.error("Eval set validation FAILED:");
  for (const e of errors) console.error(` - ${e}`);
  process.exit(1);
}
console.log(`Eval set OK: 30 prompts, coverage ${JSON.stringify(coverage)}`);

const apiKey = process.env.ANTHROPIC_API_KEY;
if (!apiKey) {
  console.log(
    "ANTHROPIC_API_KEY not set — automated choice-only eval SKIPPED (not run, not passed).\n" +
    "Set the key to run it, or do the manual pass in evals/README.md.",
  );
  process.exit(0);
}
const allPassed = await runChoiceOnly(apiKey);
process.exit(allPassed ? 0 : 1);
