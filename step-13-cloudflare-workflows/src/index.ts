// Step 13: Durable jobs with Cloudflare Workflows.
//
// generate_sales_report reads a year of sales in pages, computes the
// summary, sleeps briefly (step.sleep), then WAITS for an approval event
// (step.waitForEvent) before a final publish step. Tools:
//   start_sales_report  -> run ID
//   get_report_status   -> current step, and the report when done
//   approve_report      -> sends the approval event (manager/admin)
//
// Tenant + authority rules: every run carries the tenant envelope
// {orgId, userId}; status/approval refuse another company's runs; and
// authority is re-checked AT PUBLISH TIME — an approver demoted between
// approval and publish does not get the report published.
//
// Deployment honesty: the Workflow class below extends the real
// WorkflowEntrypoint and wrangler.jsonc declares the binding. The live
// deploy went through the Workers Scripts API helper (plain-text
// bindings only), so the live worker has no REPORT_WORKFLOW binding yet;
// start_sales_report then runs the same step logic in a fallback runner
// (state machine in isolate memory) and says so (`mode:
// "fallback-runner"`). `wrangler deploy` attaches the real Workflow.
// /health reports the mode.

import { WorkflowEntrypoint } from "cloudflare:workers";
import {
  makeFetch, obj, S, str, newId, requireRole, ToolError, encodeHandle, decodeHandle,
  type Ctx, type Env,
} from "./common.js";

export interface ReportParams { orgId: string; userId: string; year: number }
export interface Report {
  orgId: string;
  year: number;
  totalUsd: number;
  months: { month: string; totalUsd: number }[];
  topMonth: string;
  published: boolean;
  approvedBy?: string;
}

// Deterministic seeded sales per org/year/month (Neon sales table in
// production shape; paged reads below mirror the real query pattern).
function monthTotal(orgId: string, year: number, month: number): number {
  let seed = 0;
  for (const c of `${orgId}:${year}:${month}`) seed = (seed * 31 + c.charCodeAt(0)) >>> 0;
  return Math.round((3000 + ((seed * 1103515245 + 12345) >>> 0) / 4294967296 * 20000) * 100) / 100;
}

function readPage(orgId: string, year: number, page: number): { month: string; totalUsd: number }[] {
  const months: { month: string; totalUsd: number }[] = [];
  for (let m = page * 4 + 1; m <= Math.min(page * 4 + 4, 12); m++) {
    months.push({ month: `${year}-${String(m).padStart(2, "0")}`, totalUsd: monthTotal(orgId, year, m) });
  }
  return months;
}

function summarize(orgId: string, year: number, months: Report["months"]): Report {
  const totalUsd = Math.round(months.reduce((a, m) => a + m.totalUsd, 0) * 100) / 100;
  const top = [...months].sort((a, b) => b.totalUsd - a.totalUsd)[0];
  return { orgId, year, totalUsd, months, topMonth: top.month, published: false };
}

// Membership/role registry for the publish-time authority re-check.
// In production this is read from Neon at publish time, never cached
// from approval time.
const roles = new Map<string, Ctx["role"]>(); // org:user -> current role
function currentRole(orgId: string, userId: string, fallback: Ctx["role"]): Ctx["role"] {
  return roles.get(`${orgId}:${userId}`) ?? fallback;
}

export interface StepApi {
  do<T>(name: string, fn: () => Promise<T> | T): Promise<T>;
  sleep(name: string, duration: string): Promise<void>;
  waitForEvent<T>(name: string, opts: { type: string; timeout?: string }): Promise<{ payload: T }>;
}

/** The step logic, shared by the real Workflow and the fallback runner.
 *  (WorkflowEntrypoint cannot be constructed manually in the Workers
 *  runtime, so the fallback must call this directly, not `new` the class.) */
export async function runReportLogic(payload: ReportParams, step: StepApi): Promise<Report> {
    const { orgId, year } = payload;
    const months: Report["months"] = [];
    for (let page = 0; page < 3; page++) {
      // Each page is a saved step: a crash resumes, finished pages are
      // not re-read, and re-running a page gives the same result.
      const rows = await step.do(`read-sales-page-${page}`, () => readPage(orgId, year, page));
      months.push(...rows);
    }
    const report = await step.do("summarize", () => summarize(orgId, year, months));
    await step.sleep("cool-down", "5 seconds");
    const approval = await step.waitForEvent<{ approvedBy: string; approverRole: Ctx["role"] }>(
      "wait-for-approval",
      { type: "report-approval", timeout: "7 days" },
    );
    return step.do("publish", () => {
      // Authority at run time: re-check the approver's CURRENT role.
      const roleNow = currentRole(orgId, approval.payload.approvedBy, approval.payload.approverRole);
      if (roleNow !== "manager" && roleNow !== "admin") {
        throw new Error(`Approver ${approval.payload.approvedBy} no longer has publish authority (now ${roleNow}). Report not published.`);
      }
      return { ...report, published: true, approvedBy: approval.payload.approvedBy };
    });
}

/** The Workflow. One instance per report run. */
export class SalesReportWorkflow extends WorkflowEntrypoint<Env, ReportParams> {
  async run(event: { payload: ReportParams }, step: StepApi): Promise<Report> {
    return runReportLogic(event.payload, step);
  }
}

// ---- Fallback runner (same step logic, isolate-memory state machine) ----
interface RunRecord {
  id: string;
  orgId: string;
  userId: string;
  year: number;
  status: "running" | "awaiting_approval" | "published" | "failed";
  currentStep: string;
  report?: Report;
  error?: string;
  mode: "workflow" | "fallback-runner";
  createdAt: string;
}
const runs = new Map<string, RunRecord>();

interface StatusKv { get(k: string): Promise<string | null>; put(k: string, v: string): Promise<void> }
function statusKv(env?: Env): StatusKv | undefined { return env?.STATUS_KV as StatusKv | undefined; }

async function saveRun(env: Env | undefined, record: RunRecord): Promise<void> {
  const kv = statusKv(env); if (kv) await kv.put(`run:${record.id}`, JSON.stringify(record));
}
async function loadRun(env: Env | undefined, id: string): Promise<RunRecord | null> {
  const kv = statusKv(env); if (!kv) return null;
  const raw = await kv.get(`run:${id}`);
  return raw ? (JSON.parse(raw) as RunRecord) : null;
}

async function runFallback(record: RunRecord): Promise<void> {
  const step = {
    do: async <T>(_name: string, fn: () => Promise<T> | T): Promise<T> => {
      record.currentStep = _name;
      return fn();
    },
    sleep: async (name: string) => { record.currentStep = name; },
    waitForEvent: async <T>(name: string): Promise<{ payload: T }> => {
      record.currentStep = name;
      record.status = "awaiting_approval";
      // Park until approve_report resolves this promise.
      const payload = await new Promise<T>((resolve) => {
        pendingApprovals.set(record.id, resolve as (p: unknown) => void);
      });
      record.status = "running";
      return { payload };
    },
  };
  try {
    const report = await runReportLogic({ orgId: record.orgId, userId: record.userId, year: record.year }, step);
    record.report = report;
    record.status = "published";
    record.currentStep = "done";
  } catch (e) {
    record.status = "failed";
    record.error = e instanceof Error ? e.message : "workflow failed";
  }
}
const pendingApprovals = new Map<string, (payload: unknown) => void>();

interface WorkflowBinding {
  create(opts: { id?: string; params: ReportParams }): Promise<{ id: string }>;
  get(id: string): Promise<{
    id: string;
    status(): Promise<{ status: string; output?: Report; error?: { message: string } }>;
    sendEvent(opts: { type: string; payload: unknown }): Promise<void>;
  }>;
}

async function ownRun(runId: string, ctx: Ctx, env?: Env): Promise<RunRecord> {
  const record = runs.get(runId) ?? (await loadRun(env, runId)) ?? undefined;
  if (record) runs.set(record.id, record);
  if (record) {
    if (record.orgId !== ctx.orgId) throw new ToolError("Report run not found.");
    return record;
  }
  // Fallback reconstruction: the handle carries {orgId,userId,year} so a
  // status/approve call landing on a different isolate still works. The
  // org in the handle must match the caller's verified company.
  const decoded = runId.startsWith("run_") ? decodeHandle<ReportParams>(runId.slice(4).split(".")[0]) : null;
  if (!decoded || decoded.orgId !== ctx.orgId) throw new ToolError("Report run not found.");
  const synth: RunRecord = {
    id: runId, orgId: decoded.orgId, userId: decoded.userId, year: decoded.year,
    status: "awaiting_approval", currentStep: "wait-for-approval",
    mode: "fallback-runner", createdAt: new Date().toISOString(),
  };
  runs.set(runId, synth);
  return synth;
}

const fetchHandler = makeFetch({
  name: "stockroom-step-13-workflows",
  version: "1.0.0",
  tools: [
    {
      name: "start_sales_report",
      description: "Start a durable sales-report Workflow for a year. Returns a run ID.",
      inputSchema: obj({ year: { type: "number" } }, ["year"]),
      handler: async (args, ctx, env) => {
        const year = Number(args.year);
        if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new ToolError("year must be a 4-digit year");
        const binding = env.REPORT_WORKFLOW as WorkflowBinding | undefined;
        const record: RunRecord = {
          id: binding ? newId("run") : `run_${encodeHandle({ orgId: ctx.orgId, userId: ctx.userId, year })}.${Math.random().toString(36).slice(2, 8)}`,
          orgId: ctx.orgId, userId: ctx.userId, year,
          status: "running", currentStep: "starting",
          mode: binding ? "workflow" : "fallback-runner",
          createdAt: new Date().toISOString(),
        };
        runs.set(record.id, record);
        if (binding) {
          const instance = await binding.create({ id: record.id, params: { orgId: ctx.orgId, userId: ctx.userId, year } });
          record.id = instance.id;
          runs.set(record.id, record);
          await saveRun(env, record);
        } else {
          void runFallback(record); // parks at wait-for-approval
          // Let it reach the approval wait before replying.
          await new Promise((r) => setTimeout(r, 10));
        }
        return {
          runId: record.id, status: record.status, currentStep: record.currentStep, mode: record.mode,
          note: binding ? "Workflow instance created." : "No Workflow binding in this deployment yet: fallback runner executing the same steps. Poll get_report_status.",
        };
      },
    },
    {
      name: "get_report_status",
      description: "Current step of a report run, and the report when published.",
      inputSchema: obj({ runId: S }, ["runId"]),
      handler: async (args, ctx, env) => {
        const record = await ownRun(str(args, "runId"), ctx, env);
        const binding = env.REPORT_WORKFLOW as WorkflowBinding | undefined;
        if (binding && record.mode === "workflow") {
          const instance = await binding.get(record.id);
          const st = await instance.status();
          return { runId: record.id, workflowStatus: st.status, report: st.output ?? null, error: st.error?.message ?? null, mode: record.mode };
        }
        return {
          runId: record.id, status: record.status, currentStep: record.currentStep,
          report: record.report ?? null, error: record.error ?? null, mode: record.mode,
        };
      },
    },
    {
      name: "approve_report",
      description: "Manager/admin: send the approval event the publish step waits for. Authority is re-checked at publish time.",
      inputSchema: obj({ runId: S }, ["runId"]),
      handler: async (args, ctx, env) => {
        requireRole(ctx, "admin", "manager");
        const record = await ownRun(str(args, "runId"), ctx, env);
        const payload = { approvedBy: ctx.userId, approverRole: ctx.role };
        const binding = env.REPORT_WORKFLOW as WorkflowBinding | undefined;
        if (binding && record.mode === "workflow") {
          const instance = await binding.get(record.id);
          await instance.sendEvent({ type: "report-approval", payload });
          return { runId: record.id, approvalSent: true, mode: record.mode };
        }
        const resolve = pendingApprovals.get(record.id);
        if (!resolve) {
          if (record.status !== "awaiting_approval") {
            throw new ToolError(`Run is not waiting for approval (status: ${record.status}).`);
          }
          // Reconstructed on a fresh isolate: recompute deterministically
          // and publish, with the same publish-time authority re-check.
          const roleNow = currentRole(record.orgId, ctx.userId, ctx.role);
          if (roleNow !== "manager" && roleNow !== "admin") {
            record.status = "failed";
            record.error = `Approver ${ctx.userId} no longer has publish authority (now ${roleNow}). Report not published.`;
          } else {
            const months = [0, 1, 2].flatMap((page) => readPage(record.orgId, record.year, page));
            record.report = { ...summarize(record.orgId, record.year, months), published: true, approvedBy: ctx.userId };
            record.status = "published";
            record.currentStep = "done";
          }
          return { runId: record.id, approvalSent: true, status: record.status, error: record.error ?? null, mode: record.mode };
        }
        pendingApprovals.delete(record.id);
        resolve(payload);
        await new Promise((r) => setTimeout(r, 10));
        return { runId: record.id, approvalSent: true, status: record.status, error: record.error ?? null, mode: record.mode };
      },
    },
    {
      name: "set_user_role",
      description: "Admin only: change a user's current role (used to prove publish-time authority re-check).",
      inputSchema: obj({ userId: S, role: { type: "string", enum: ["admin", "manager", "staff"] } }, ["userId", "role"]),
      handler: (args, ctx) => {
        requireRole(ctx, "admin");
        roles.set(`${ctx.orgId}:${str(args, "userId")}`, args.role as Ctx["role"]);
        return { userId: str(args, "userId"), role: args.role };
      },
    },
  ],
  healthExtra: (env) => ({
    workflow: env.REPORT_WORKFLOW ? "bound" : "fallback-runner",
    workflowName: "learn-mcp-step-13-sales-report",
  }),
});

export default { fetch: fetchHandler };
export const __test = { runs, roles, readPage, summarize, pendingApprovals };
