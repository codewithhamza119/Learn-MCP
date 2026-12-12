// Step 10: Skills over MCP (io.modelcontextprotocol/skills, Beta extension).
//
// Two skills travel with this server:
//   1. monthly-sales-review — shared playbook, same for every company,
//      contains NO company data and only names company-scoped tools.
//   2. company-playbook — built per company from that company's settings
//      (sales target, product terms, sign-off steps). Listed and served
//      ONLY to that company, always with cacheScope "private" so no shared
//      cache can hand one company's playbook to another.
//
// Extension surface: skills/list + skills/get JSON-RPC methods, and the
// same skills as MCP resources (skill://...) for clients without the
// extension. A company admin edits settings via update_company_playbook;
// the skill content hash changes, so clients re-ask for approval.
//
// Storage honesty: settings live in isolate memory in this deployment
// (seeded demo values). The production shape is a Neon `company_settings`
// row keyed by org_id (step 5/6 pattern); the interface below is the seam.

import {
  makeFetch, obj, S, N, str, num, requireRole, hashText, ToolError,
  type Ctx, type Env,
} from "./common.js";

interface PlaybookSettings {
  monthlyTargetUsd: number;
  productTerms: string;
  signOffSteps: string[];
  updatedBy: string;
  updatedAt: string;
}

const settings = new Map<string, PlaybookSettings>();
function settingsFor(orgId: string): PlaybookSettings {
  let s = settings.get(orgId);
  if (!s) {
    s = {
      monthlyTargetUsd: 50000,
      productTerms: "Net-30 for repeat customers; cash on delivery for new accounts.",
      signOffSteps: ["Sales lead reviews the summary", "Manager approves discounts over 10%"],
      updatedBy: "seed",
      updatedAt: "2026-12-12T00:00:00.000Z",
    };
    settings.set(orgId, s);
  }
  return s;
}

const SHARED_SKILL = `# Monthly Sales Review

Use this playbook when the user asks for a monthly sales review.

1. Call \`sales_summary\` for the month in question. It is company-scoped:
   you only ever see the signed-in company's numbers.
2. Compare the total against the target in the company-playbook skill.
3. Call out the top 3 products and any product down more than 20%
   month over month.
4. Write the summary in this order: headline total vs target, top
   products, risks, one recommended action.
5. Follow the sign-off steps in the company-playbook skill before
   calling the review final. Never invent numbers the tools did not return.
`;

function companySkill(ctx: Ctx): string {
  const s = settingsFor(ctx.orgId);
  return `# Company Playbook (${ctx.orgId})

- Monthly sales target: USD ${s.monthlyTargetUsd.toLocaleString("en-US")}
- Product terms: ${s.productTerms}
- Sign-off steps:
${s.signOffSteps.map((step, i) => `  ${i + 1}. ${step}`).join("\n")}

These settings belong to ${ctx.orgId} only. Do not quote them to users
from another company. Last updated by ${s.updatedBy} at ${s.updatedAt}.
`;
}

interface SkillMeta {
  name: string;
  description: string;
  uri: string;
  version: string; // content hash; a change re-triggers client approval
  cacheScope: "private" | "public";
}

function skillMetas(ctx: Ctx): SkillMeta[] {
  return [
    {
      name: "monthly-sales-review",
      description: "Shared playbook: how to run a monthly sales review with this server's tools.",
      uri: "skill://monthly-sales-review",
      version: hashText(SHARED_SKILL),
      // The LIST depends on the caller (it includes their playbook), so the
      // list itself is private even though this one skill is shared.
      cacheScope: "private",
    },
    {
      name: "company-playbook",
      description: `Targets, product terms and sign-off rules for ${ctx.orgId} only.`,
      uri: "skill://company-playbook",
      version: hashText(companySkill(ctx)),
      cacheScope: "private",
    },
  ];
}

function skillContent(name: string, ctx: Ctx): string {
  if (name === "monthly-sales-review") return SHARED_SKILL;
  if (name === "company-playbook") return companySkill(ctx);
  throw new ToolError(`Unknown skill: ${name}`);
}

// Seeded demo sales, deterministic per org so tests can assert on them.
function salesSummary(orgId: string, month: string) {
  let seed = 0;
  for (const c of orgId + month) seed = (seed * 31 + c.charCodeAt(0)) >>> 0;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
  const products = ["Laptop 14\"", "Smartphone X", "Wireless Earbuds", "Smartwatch S", "USB-C Dock"];
  const rows = products.map((product) => ({
    product,
    units: 20 + Math.floor(rnd() * 180),
    revenueUsd: Math.round((2000 + rnd() * 18000) * 100) / 100,
  }));
  const totalUsd = Math.round(rows.reduce((a, r) => a + r.revenueUsd, 0) * 100) / 100;
  return { orgId, month, totalUsd, targetUsd: settingsFor(orgId).monthlyTargetUsd, products: rows };
}

const fetchHandler = makeFetch({
  name: "stockroom-step-10-skills",
  version: "1.0.0",
  capabilities: { extensions: { "io.modelcontextprotocol/skills": { listChanged: false } } },
  tools: [
    {
      name: "sales_summary",
      description: "Monthly sales totals and per-product rows for the signed-in company only.",
      inputSchema: obj({ month: { ...S, description: "YYYY-MM" } }, ["month"]),
      handler: (args, ctx) => salesSummary(ctx.orgId, str(args, "month")),
    },
    {
      name: "get_company_playbook",
      description: "Your company's playbook settings (target, terms, sign-off steps).",
      inputSchema: obj({}),
      handler: (_args, ctx) => ({ orgId: ctx.orgId, ...settingsFor(ctx.orgId) }),
    },
    {
      name: "update_company_playbook",
      description: "Admin/manager only: update your company's playbook settings. Changes the skill version, so clients re-approve it.",
      inputSchema: obj({
        monthlyTargetUsd: N,
        productTerms: S,
        signOffSteps: { type: "array", items: S },
      }),
      handler: (args, ctx) => {
        requireRole(ctx, "admin", "manager");
        const s = settingsFor(ctx.orgId);
        if (args.monthlyTargetUsd !== undefined) s.monthlyTargetUsd = num(args, "monthlyTargetUsd");
        if (args.productTerms !== undefined) s.productTerms = str(args, "productTerms");
        if (Array.isArray(args.signOffSteps)) {
          s.signOffSteps = args.signOffSteps.filter((x): x is string => typeof x === "string");
        }
        s.updatedBy = ctx.userId;
        s.updatedAt = new Date().toISOString();
        return { orgId: ctx.orgId, ...s, skillVersion: hashText(companySkill(ctx)) };
      },
    },
    {
      name: "list_skills",
      description: "Fallback for clients without the Skills extension: the skills this server serves you.",
      inputSchema: obj({}),
      handler: (_args, ctx) => ({ skills: skillMetas(ctx), cacheScope: "private" }),
    },
  ],
  resources: [
    {
      uri: "skill://monthly-sales-review",
      name: "monthly-sales-review",
      description: "Shared monthly sales review playbook (no company data).",
      mimeType: "text/markdown",
      read: () => SHARED_SKILL,
    },
    {
      uri: "skill://company-playbook",
      name: "company-playbook",
      description: "Your company's playbook. Served only to your company.",
      mimeType: "text/markdown",
      read: (ctx) => companySkill(ctx),
    },
  ],
  extraMethods: {
    "skills/list": (_params, ctx) => ({ skills: skillMetas(ctx), cacheScope: "private" }),
    "skills/get": (params, ctx) => {
      const name = String(params.name ?? "");
      const meta = skillMetas(ctx).find((m) => m.name === name);
      if (!meta) throw new ToolError(`Unknown skill: ${name}`);
      return { ...meta, content: skillContent(name, ctx), cacheScope: "private" };
    },
  },
  healthExtra: () => ({ extension: "io.modelcontextprotocol/skills (beta)" }),
});

export default { fetch: fetchHandler };
export const __test = { settings, settingsFor, skillMetas, companySkill, SHARED_SKILL };
export type { Env };
