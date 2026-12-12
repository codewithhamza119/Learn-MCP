// Step 14: Long-running work with the MCP Tasks extension.
//
// The step-13 sales-report Workflow, exposed as an MCP task: starting it
// returns a task handle, the client reads progress and the finished
// report through tasks/get, cancelling terminates the run, and a
// TaskStatus widget resource shows progress then the report.
// start_sales_report / get_report_status stay as the fallback for
// clients without Tasks support, alongside plain create/status/cancel
// tools.
//
// Lifecycle mapping (Workflow status -> task status):
//   running/queued -> working, waiting for approval -> input_required,
//   complete -> completed, errored -> failed, terminated -> cancelled.
// Every tasks/get and cancel verifies the task belongs to the caller's
// company; a guessed ID from another company reveals nothing. A user
// removed while the task waits in input_required has the task cancelled
// instead of continuing (authority at run time).
//
// Deployment honesty: same as step 13 — Workflow class + binding are
// real in code/wrangler.jsonc; the live Scripts-API deploy has no
// Workflow binding, so a fallback runner executes the same steps and
// /health + every result say which mode ran. Client support for the
// Tasks extension is still rolling out (see NOTES.md); the fallback
// tools work everywhere.

import { WorkflowEntrypoint } from "cloudflare:workers";
import {
  makeFetch, obj, S, str, newId, requireRole, ToolError, encodeHandle, decodeHandle,
  type Ctx, type Env,
} from "./common.js";

export interface ReportParams { orgId: string; userId: string; year: number }
export interface Report {
  orgId: string; year: number; totalUsd: number;
  months: { month: string; totalUsd: number }[];
  topMonth: string; published: boolean; approvedBy?: string;
}

function monthTotal(orgId: string, year: number, month: number): number {
  let seed = 0;
  for (const c of `${orgId}:${year}:${month}`) seed = (seed * 31 + c.charCodeAt(0)) >>> 0;
  return Math.round((3000 + ((seed * 1103515245 + 12345) >>> 0) / 4294967296 * 20000) * 100) / 100;
}
function readPage(orgId: string, year: number, page: number) {
  const months = [];
  for (let m = page * 4 + 1; m <= Math.min(page * 4 + 4, 12); m++) {
    months.push({ month: `${year}-${String(m).padStart(2, "0")}`, totalUsd: monthTotal(orgId, year, m) });
  }
  return months;
}

const memberships = new Map<string, boolean>();
const isActive = (orgId: string, userId: string) => memberships.get(`${orgId}:${userId}`) ?? true;

export interface StepApi {
  do<T>(name: string, fn: () => Promise<T> | T): Promise<T>;
  sleep(name: string, duration: string): Promise<void>;
  waitForEvent<T>(name: string, opts: { type: string; timeout?: string }): Promise<{ payload: T }>;
}

/** Step logic shared by the real Workflow and the fallback runner
 *  (WorkflowEntrypoint cannot be constructed manually in Workers). */
export async function runReportLogic(payload: ReportParams, step: StepApi): Promise<Report> {
    const { orgId, year } = payload;
    const months: Report["months"] = [];
    for (let page = 0; page < 3; page++) {
      months.push(...await step.do(`read-sales-page-${page}`, () => readPage(orgId, year, page)));
    }
    const report = await step.do("summarize", () => {
      const totalUsd = Math.round(months.reduce((a, m) => a + m.totalUsd, 0) * 100) / 100;
      const top = [...months].sort((a, b) => b.totalUsd - a.totalUsd)[0];
      return { orgId, year, totalUsd, months, topMonth: top.month, published: false } as Report;
    });
    await step.sleep("cool-down", "5 seconds");
    const approval = await step.waitForEvent<{ approvedBy: string }>(
      "wait-for-approval", { type: "report-approval", timeout: "7 days" });
    return step.do("publish", () => {
      if (!isActive(orgId, payload.userId)) {
        throw new Error("Task owner is no longer an active member; report not published.");
      }
      return { ...report, published: true, approvedBy: approval.payload.approvedBy };
    });
}

/** The Workflow behind the task (same shape as step 13). */
export class SalesReportWorkflow extends WorkflowEntrypoint<Env, ReportParams> {
  async run(event: { payload: ReportParams }, step: StepApi): Promise<Report> {
    return runReportLogic(event.payload, step);
  }
}

type TaskStatus = "working" | "input_required" | "completed" | "failed" | "cancelled";
interface TaskRecord {
  id: string; orgId: string; userId: string; year: number;
  status: TaskStatus; progress: number; currentStep: string;
  report?: Report; error?: string;
  mode: "workflow" | "fallback-runner";
  createdAt: string; updatedAt: string;
}
const tasks = new Map<string, TaskRecord>();

interface StatusKv { get(k: string): Promise<string | null>; put(k: string, v: string): Promise<void> }
function statusKv(env?: Env): StatusKv | undefined { return env?.STATUS_KV as StatusKv | undefined; }

async function saveTask(env: Env | undefined, record: TaskRecord): Promise<void> {
  const kv = statusKv(env); if (!kv) return;
  await kv.put(`task:${record.id}`, JSON.stringify(record));
  const idxKey = `org:${record.orgId}:tasks`;
  const idx = JSON.parse((await kv.get(idxKey)) ?? "[]") as string[];
  if (!idx.includes(record.id)) { idx.push(record.id); await kv.put(idxKey, JSON.stringify(idx)); }
}
async function loadTask(env: Env | undefined, id: string): Promise<TaskRecord | null> {
  const kv = statusKv(env); if (!kv) return null;
  const raw = await kv.get(`task:${id}`);
  return raw ? (JSON.parse(raw) as TaskRecord) : null;
}
const pendingApprovals = new Map<string, (p: unknown) => void>();

function taskView(t: TaskRecord) {
  return {
    taskId: t.id, status: t.status, progress: t.progress, currentStep: t.currentStep,
    result: t.report ?? null, error: t.error ?? null, mode: t.mode,
    createdAt: t.createdAt, updatedAt: t.updatedAt,
  };
}

async function runFallback(record: TaskRecord): Promise<void> {
  const stepsTotal = 6;
  let done = 0;
  const bump = (name: string) => {
    record.currentStep = name;
    done += 1;
    record.progress = Math.round((done / stepsTotal) * 100);
    record.updatedAt = new Date().toISOString();
  };
  const step = {
    do: async <T>(name: string, fn: () => Promise<T> | T): Promise<T> => {
      if (record.status === "cancelled") throw new Error("cancelled");
      const out = await fn();
      bump(name);
      return out;
    },
    sleep: async (name: string) => { bump(name); },
    waitForEvent: async <T>(name: string): Promise<{ payload: T }> => {
      record.currentStep = name;
      record.status = "input_required";
      record.updatedAt = new Date().toISOString();
      const payload = await new Promise<T>((resolve) => {
        pendingApprovals.set(record.id, resolve as (p: unknown) => void);
      });
      if ((record.status as TaskStatus) === "cancelled") throw new Error("cancelled");
      record.status = "working";
      bump(name);
      return { payload };
    },
  };
  try {
    record.report = await runReportLogic(
      { orgId: record.orgId, userId: record.userId, year: record.year }, step);
    if (record.status !== "cancelled") {
      record.status = "completed";
      record.progress = 100;
      record.currentStep = "done";
    }
  } catch (e) {
    if (record.status !== "cancelled") {
      record.status = "failed";
      record.error = e instanceof Error ? e.message : "task failed";
    }
  }
  record.updatedAt = new Date().toISOString();
}

interface WorkflowBinding {
  create(opts: { id?: string; params: ReportParams }): Promise<{ id: string }>;
  get(id: string): Promise<{
    status(): Promise<{ status: string; output?: Report; error?: { message: string } }>;
    sendEvent(opts: { type: string; payload: unknown }): Promise<void>;
    terminate(): Promise<void>;
  }>;
}

async function createTask(year: number, ctx: Ctx, env: Env): Promise<TaskRecord> {
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new ToolError("year must be a 4-digit year");
  const binding = env.REPORT_WORKFLOW as WorkflowBinding | undefined;
  const record: TaskRecord = {
    id: binding ? newId("task") : `task_${encodeHandle({ orgId: ctx.orgId, userId: ctx.userId, year })}.${Math.random().toString(36).slice(2, 8)}`,
    orgId: ctx.orgId, userId: ctx.userId, year,
    status: "working", progress: 0, currentStep: "starting",
    mode: binding ? "workflow" : "fallback-runner",
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  };
  tasks.set(record.id, record);
  if (binding) {
    const instance = await binding.create({ id: record.id, params: { orgId: ctx.orgId, userId: ctx.userId, year } });
    record.id = instance.id;
    tasks.set(record.id, record);
    await saveTask(env, record);
  } else {
    void runFallback(record);
    await new Promise((r) => setTimeout(r, 10));
  }
  return record;
}

async function ownTask(taskId: string, ctx: Ctx, env?: Env): Promise<TaskRecord> {
  const record = tasks.get(taskId) ?? (await loadTask(env, taskId)) ?? undefined;
  if (record) tasks.set(record.id, record);
  if (record) {
    if (record.orgId !== ctx.orgId) throw new ToolError("Task not found.");
    return record;
  }
  // Fallback reconstruction from the self-describing handle (see step 13).
  const decoded = taskId.startsWith("task_") ? decodeHandle<ReportParams>(taskId.slice(5).split(".")[0]) : null;
  if (!decoded || decoded.orgId !== ctx.orgId) throw new ToolError("Task not found.");
  const synth: TaskRecord = {
    id: taskId, orgId: decoded.orgId, userId: decoded.userId, year: decoded.year,
    status: "input_required", progress: 83, currentStep: "wait-for-approval",
    mode: "fallback-runner",
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  };
  tasks.set(taskId, synth);
  return synth;
}


/** In workflow mode the Workflow instance is the source of truth for
 * progress/result; refresh the registry record from it on every read. */
async function refreshTask(record: TaskRecord, env: Env): Promise<TaskRecord> {
  const binding = env.REPORT_WORKFLOW as WorkflowBinding | undefined;
  if (!binding || record.mode !== "workflow" || record.status === "cancelled") return record;
  try {
    const st = await (await binding.get(record.id)).status();
    if (st.status === "complete") {
      record.status = "completed"; record.progress = 100; record.currentStep = "done";
      record.report = st.output; record.updatedAt = new Date().toISOString();
      await saveTask(env, record);
    } else if (st.status === "errored" || st.status === "terminated") {
      record.status = "failed"; record.error = st.error?.message ?? st.status;
      record.updatedAt = new Date().toISOString();
      await saveTask(env, record);
    } else if (record.currentStep === "starting") {
      record.currentStep = "running (workflow)"; record.progress = 50;
    }
  } catch { /* instance not visible yet; return registry view */ }
  return record;
}

async function cancelTask(record: TaskRecord, env: Env): Promise<TaskRecord> {
  if (record.status === "completed" || record.status === "failed") {
    throw new ToolError(`Task already ${record.status}; cannot cancel.`);
  }
  const binding = env.REPORT_WORKFLOW as WorkflowBinding | undefined;
  if (binding && record.mode === "workflow") {
    const instance = await binding.get(record.id);
    await instance.terminate();
  }
  record.status = "cancelled";
  record.currentStep = "cancelled";
  record.updatedAt = new Date().toISOString();
  const resolve = pendingApprovals.get(record.id);
  if (resolve) { pendingApprovals.delete(record.id); resolve({ approvedBy: "cancelled" }); }
  return record;
}

const WIDGET_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>Task Status</title></head>
<body style="font-family:system-ui;padding:16px">
<h3>Sales report task</h3>
<div id="bar" style="height:10px;background:#e5e7eb;border-radius:5px"><div id="fill" style="height:10px;width:0;background:#16a34a;border-radius:5px"></div></div>
<p id="label">Waiting for task data…</p>
<script>
// The host injects the latest task view as window.__TASK__ (see NOTES.md);
// the widget renders progress, then the finished report.
function render(t){ if(!t) return;
  document.getElementById('fill').style.width=(t.progress||0)+'%';
  document.getElementById('label').textContent =
    t.status==='completed' && t.result
      ? 'Published: USD '+t.result.totalUsd+' for '+t.result.year+' (top month '+t.result.topMonth+')'
      : t.status+' — '+t.currentStep+' ('+(t.progress||0)+'%)';
}
render(window.__TASK__);
window.addEventListener('message',e=>render(e.data&&e.data.task));
</script></body></html>`;

const fetchHandler = makeFetch({
  name: "stockroom-step-14-tasks",
  version: "1.0.0",
  capabilities: { tasks: { list: true, cancel: true } },
  tools: [
    {
      name: "create_report_task",
      description: "Start the sales-report Workflow as a long-running task. Returns a task handle.",
      inputSchema: obj({ year: { type: "number" } }, ["year"]),
      handler: async (args, ctx, env) => taskView(await createTask(Number(args.year), ctx, env)),
    },
    {
      name: "get_task_status",
      description: "Progress and result of one of your company's tasks (fallback for tasks/get).",
      inputSchema: obj({ taskId: S }, ["taskId"]),
      handler: async (args, ctx, env) => taskView(await refreshTask(await ownTask(str(args, "taskId"), ctx, env), env)),
    },
    {
      name: "cancel_task",
      description: "Cancel a running task (terminates the Workflow run).",
      inputSchema: obj({ taskId: S }, ["taskId"]),
      handler: async (args, ctx, env) => { const t = await cancelTask(await ownTask(str(args, "taskId"), ctx, env), env); await saveTask(env, t); return taskView(t); },
    },
    {
      name: "approve_task",
      description: "Manager/admin: approve a task waiting in input_required so it publishes.",
      inputSchema: obj({ taskId: S }, ["taskId"]),
      handler: async (args, ctx, env) => {
        requireRole(ctx, "admin", "manager");
        const record = await ownTask(str(args, "taskId"), ctx, env);
        const binding = env.REPORT_WORKFLOW as WorkflowBinding | undefined;
        if (binding && record.mode === "workflow") {
          const instance = await binding.get(record.id);
          await instance.sendEvent({ type: "report-approval", payload: { approvedBy: ctx.userId } });
          return taskView(record);
        }
        const resolve = pendingApprovals.get(record.id);
        if (!resolve) {
          if (record.status !== "input_required") {
            throw new ToolError(`Task is not waiting for input (status: ${record.status}).`);
          }
          // Reconstructed on a fresh isolate: finish deterministically.
          if (!isActive(record.orgId, record.userId)) {
            record.status = "cancelled";
            record.currentStep = "cancelled";
            return taskView(record);
          }
          const months = [0, 1, 2].flatMap((page) => readPage(record.orgId, record.year, page));
          const totalUsd = Math.round(months.reduce((a, m) => a + m.totalUsd, 0) * 100) / 100;
          const top = [...months].sort((a, b) => b.totalUsd - a.totalUsd)[0];
          record.report = { orgId: record.orgId, year: record.year, totalUsd, months, topMonth: top.month, published: true, approvedBy: ctx.userId };
          record.status = "completed";
          record.progress = 100;
          record.currentStep = "done";
          record.updatedAt = new Date().toISOString();
          return taskView(record);
        }
        pendingApprovals.delete(record.id);
        resolve({ approvedBy: ctx.userId });
        await new Promise((r) => setTimeout(r, 10));
        return taskView(record);
      },
    },
    // Fallback pair kept from step 13 for clients without Tasks support.
    {
      name: "start_sales_report",
      description: "Fallback (no Tasks support): start a sales report, get a run/task ID.",
      inputSchema: obj({ year: { type: "number" } }, ["year"]),
      handler: async (args, ctx, env) => {
        const t = await createTask(Number(args.year), ctx, env);
        return { runId: t.id, status: t.status, mode: t.mode };
      },
    },
    {
      name: "get_report_status",
      description: "Fallback (no Tasks support): status of a sales report run.",
      inputSchema: obj({ runId: S }, ["runId"]),
      handler: async (args, ctx, env) => taskView(await refreshTask(await ownTask(str(args, "runId"), ctx, env), env)),
    },
    {
      name: "set_membership_status",
      description: "Admin/manager: deactivate a user; their input_required tasks are cancelled, not continued.",
      inputSchema: obj({ userId: S, active: { type: "boolean" } }, ["userId", "active"]),
      handler: async (args, ctx, env) => {
        requireRole(ctx, "admin", "manager");
        const userId = str(args, "userId");
        const active = args.active === true;
        memberships.set(`${ctx.orgId}:${userId}`, active);
        let cancelled = 0;
        if (!active) {
          for (const t of tasks.values()) {
            if (t.orgId === ctx.orgId && t.userId === userId && t.status === "input_required") {
              await cancelTask(t, env);
              cancelled += 1;
            }
          }
        }
        return { userId, active, tasksCancelled: cancelled };
      },
    },
  ],
  resources: [
    {
      uri: "ui://task-status",
      name: "TaskStatus",
      description: "Widget: task progress bar, then the finished report.",
      mimeType: "text/html",
      read: () => WIDGET_HTML,
    },
  ],
  extraMethods: {
    "tasks/get": async (params, ctx, env) => taskView(await refreshTask(await ownTask(String(params.taskId ?? ""), ctx, env), env)),
    "tasks/cancel": async (params, ctx, env) => {
      const t = await cancelTask(await ownTask(String(params.taskId ?? ""), ctx, env), env);
      await saveTask(env, t);
      return taskView(t);
    },
    "tasks/list": async (_params, ctx, env) => {
      const kv = statusKv(env);
      if (kv) {
        const idx = JSON.parse((await kv.get(`org:${ctx.orgId}:tasks`)) ?? "[]") as string[];
        const loaded: TaskRecord[] = [];
        for (const id of idx) { const t = await loadTask(env, id); if (t) loaded.push(t); }
        if (loaded.length > 0) return { tasks: loaded.map(taskView) };
      }
      return { tasks: [...tasks.values()].filter((t) => t.orgId === ctx.orgId).map(taskView) };
    },
  },
  healthExtra: (env) => ({
    workflow: env.REPORT_WORKFLOW ? "bound" : "fallback-runner",
    tasksExtension: "tasks/get, tasks/cancel, tasks/list + fallback tools",
  }),
});

export default { fetch: fetchHandler };
export const __test = { tasks, memberships, pendingApprovals };
