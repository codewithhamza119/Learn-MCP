// Step 12: Background work with Queues.
//
// bulk_import_orders accepts CSV text, validates the header, splits rows
// into batches and puts them on the `learn-mcp-step-12-order-imports`
// queue, then returns an import ID immediately. The Worker's queue()
// consumer inserts each batch, keyed by (importId, rowNumber) so
// at-least-once redelivery is idempotent. get_import_status reports rows
// done / failed and why.
//
// Tenant + authority rules: every queue message carries the tenant
// envelope {orgId, userId}; the consumer re-checks it AND re-checks that
// the user is still an active member at write time — a user removed
// mid-import has their remaining batches refused, not written.
//
// Deployment honesty: producer/consumer code and the DLQ config in
// wrangler.jsonc are real. The live deploy went through the Workers
// Scripts API helper (plain-text bindings only), so the live worker has
// no queue binding yet; bulk_import_orders then runs the same consumer
// logic inline as a fallback and says so (`mode: "fallback-inline"`).
// `wrangler deploy` attaches the real queue + dead-letter queue.
// /health reports the mode. Import/order records are isolate memory here;
// production shape is Neon `imports` + `orders` tables (see NOTES.md).

import {
  makeFetch, obj, S, str, newId, requireRole, ToolError, encodeHandle, decodeHandle,
  type Ctx, type Env,
} from "./common.js";

export interface ImportMessage {
  importId: string;
  orgId: string;
  userId: string;
  batchIndex: number;
  rows: { rowNumber: number; sku: string; qty: number; customerName: string }[];
}

interface ImportRecord {
  id: string;
  orgId: string;
  userId: string;
  totalRows: number;
  doneRows: number;
  failedRows: { rowNumber: number; reason: string }[];
  status: "queued" | "processing" | "done" | "done_with_failures";
  mode: "queue" | "fallback-inline";
  createdAt: string;
}

const imports = new Map<string, ImportRecord>();

interface StatusKv { get(k: string): Promise<string | null>; put(k: string, v: string): Promise<void> }
function statusKv(env?: Env): StatusKv | undefined { return env?.STATUS_KV as StatusKv | undefined; }

async function saveImport(env: Env | undefined, record: ImportRecord): Promise<void> {
  const kv = statusKv(env); if (!kv) return;
  await kv.put(`import:${record.id}`, JSON.stringify(record));
  const idxKey = `org:${record.orgId}:imports`;
  const idx = JSON.parse((await kv.get(idxKey)) ?? "[]") as string[];
  if (!idx.includes(record.id)) { idx.push(record.id); await kv.put(idxKey, JSON.stringify(idx)); }
}
async function loadImport(env: Env | undefined, id: string): Promise<ImportRecord | null> {
  const kv = statusKv(env); if (!kv) return null;
  const raw = await kv.get(`import:${id}`);
  return raw ? (JSON.parse(raw) as ImportRecord) : null;
}
const orders = new Map<string, Record<string, unknown>>(); // key: importId:rowNumber
const processedBatches = new Set<string>(); // importId:batchIndex (idempotency)
const memberships = new Map<string, boolean>(); // org:user -> active (default true)

const BATCH_SIZE = 10;
const MAX_CSV_CHARS = 50_000; // CSV travels through model context; keep small.

function isActiveMember(orgId: string, userId: string): boolean {
  return memberships.get(`${orgId}:${userId}`) ?? true;
}

export function parseCsv(csv: string): ImportMessage["rows"] {
  const lines = csv.trim().split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) throw new ToolError("CSV needs a header row and at least one data row.");
  const header = lines[0].split(",").map((h) => h.trim().toLowerCase());
  const expected = ["sku", "qty", "customer_name"];
  if (JSON.stringify(header) !== JSON.stringify(expected)) {
    throw new ToolError(`CSV header must be exactly: ${expected.join(",")}`);
  }
  return lines.slice(1).map((line, i) => {
    const [sku, qtyRaw, customerName] = line.split(",").map((c) => c.trim());
    return { rowNumber: i + 1, sku: sku ?? "", qty: Number(qtyRaw), customerName: customerName ?? "" };
  });
}

/** The consumer logic. Used by queue() when bound, and inline as fallback. */
export async function processMessage(msg: ImportMessage, env?: Env): Promise<{ written: number; refused?: string }> {
  const batchKey = `${msg.importId}:${msg.batchIndex}`;
  if (processedBatches.has(batchKey)) return { written: 0 }; // redelivery: idempotent no-op
  let record = imports.get(msg.importId);
  if (!record) { record = (await loadImport(env, msg.importId)) ?? undefined; if (record) imports.set(record.id, record); }
  if (!record) return { written: 0, refused: "unknown import" };
  // Tenant envelope re-check: message must match the import's company.
  if (record.orgId !== msg.orgId || record.userId !== msg.userId) {
    return { written: 0, refused: "tenant envelope mismatch" };
  }
  // Authority at run time: user removed mid-import => refuse remaining work.
  if (!isActiveMember(msg.orgId, msg.userId)) {
    for (const row of msg.rows) {
      record.failedRows.push({ rowNumber: row.rowNumber, reason: "user no longer an active member" });
    }
    processedBatches.add(batchKey);
    finishIfComplete(record);
    await saveImport(env, record);
    return { written: 0, refused: "user no longer an active member" };
  }
  if (record.status === "done" || record.status === "done_with_failures") {
    return { written: 0 }; // already complete: redelivery is a no-op
  }
  record.status = "processing";
  let written = 0;
  for (const row of msg.rows) {
    const key = `${msg.importId}:${row.rowNumber}`;
    if (orders.has(key)) continue; // row-level idempotency
    if (!row.sku || !Number.isFinite(row.qty) || row.qty <= 0 || !row.customerName) {
      record.failedRows.push({ rowNumber: row.rowNumber, reason: "invalid row (sku, positive qty, customer_name required)" });
      continue;
    }
    orders.set(key, {
      id: `ord_${msg.importId}_${row.rowNumber}`,
      orgId: msg.orgId, createdBy: msg.userId, importId: msg.importId,
      sku: row.sku, qty: row.qty, customerName: row.customerName,
      createdAt: new Date().toISOString(),
    });
    written += 1;
  }
  record.doneRows += written;
  processedBatches.add(batchKey);
  finishIfComplete(record);
  await saveImport(env, record);
  const kv = statusKv(env);
  if (kv) {
    const mine = [...orders.values()].filter((o) => o.importId === record.id);
    await kv.put(`orders:${record.id}`, JSON.stringify(mine));
  }
  return { written };
}

function finishIfComplete(record: ImportRecord): void {
  if (record.doneRows + record.failedRows.length >= record.totalRows) {
    record.status = record.failedRows.length > 0 ? "done_with_failures" : "done";
  }
}

interface QueueProducer { sendBatch(messages: { body: ImportMessage }[]): Promise<void> }

const fetchHandler = makeFetch({
  name: "stockroom-step-12-queues",
  version: "1.0.0",
  tools: [
    {
      name: "bulk_import_orders",
      description: "Import orders from CSV text (header: sku,qty,customer_name). Returns an import ID; work happens on a queue.",
      inputSchema: obj({ csv: S }, ["csv"]),
      handler: async (args, ctx, env) => {
        const csv = str(args, "csv");
        if (csv.length > MAX_CSV_CHARS) {
          throw new ToolError(`CSV too large (${csv.length} chars, max ${MAX_CSV_CHARS}). Split it into smaller imports.`);
        }
        if (!isActiveMember(ctx.orgId, ctx.userId)) throw new ToolError("You are not an active member of this company.");
        const rows = parseCsv(csv);
        const importId = newId("imp");
        const queue = env.ORDER_IMPORTS as QueueProducer | undefined;
        const record: ImportRecord = {
          id: importId, orgId: ctx.orgId, userId: ctx.userId,
          totalRows: rows.length, doneRows: 0, failedRows: [],
          status: "queued", mode: queue ? "queue" : "fallback-inline",
          createdAt: new Date().toISOString(),
        };
        imports.set(importId, record);
        await saveImport(env, record);
        const batches: ImportMessage[] = [];
        for (let i = 0; i < rows.length; i += BATCH_SIZE) {
          batches.push({
            importId, orgId: ctx.orgId, userId: ctx.userId,
            batchIndex: i / BATCH_SIZE, rows: rows.slice(i, i + BATCH_SIZE),
          });
        }
        if (queue) {
          await queue.sendBatch(batches.map((body) => ({ body })));
        } else {
          // Fallback: same consumer logic, inline. Honest in the result.
          for (const msg of batches) await processMessage(msg);
          // Self-describing handle: embed the finished summary so
          // get_import_status works even on a different isolate.
          const summary = {
            orgId: record.orgId, userId: record.userId, totalRows: record.totalRows,
            doneRows: record.doneRows, failedRows: record.failedRows.slice(0, 20),
            status: record.status, mode: record.mode, createdAt: record.createdAt,
          };
          const handleId = `imp_${encodeHandle(summary)}.${Math.random().toString(36).slice(2, 8)}`;
          imports.delete(record.id);
          record.id = handleId;
          imports.set(handleId, record);
        }
        return {
          importId: record.id, totalRows: rows.length, batches: batches.length,
          mode: record.mode, status: record.status,
          note: queue
            ? "Queued on learn-mcp-step-12-order-imports. Poll get_import_status."
            : "No queue binding in this deployment yet: consumer logic ran inline as fallback. Poll get_import_status.",
        };
      },
    },
    {
      name: "get_import_status",
      description: "Rows done, rows failed and why, for one of your company's imports.",
      inputSchema: obj({ importId: S }, ["importId"]),
      handler: async (args, ctx, env) => {
        const importId = str(args, "importId");
        const record = imports.get(importId) ?? (await loadImport(env, importId)) ?? undefined;
        if (record) {
          // Another company's import ID reveals nothing.
          if (record.orgId !== ctx.orgId) throw new ToolError("Import not found.");
          return { ...record };
        }
        // Fallback reconstruction from the self-describing handle.
        const decoded = importId.startsWith("imp_")
          ? decodeHandle<Record<string, unknown>>(importId.slice(4).split(".")[0]) : null;
        if (!decoded || decoded.orgId !== ctx.orgId) throw new ToolError("Import not found.");
        return { id: importId, ...decoded };
      },
    },
    {
      name: "list_imported_orders",
      description: "Orders written by imports for your company.",
      inputSchema: obj({}),
      handler: async (_args, ctx, env) => {
        const kv = statusKv(env);
        if (kv) {
          const idx = JSON.parse((await kv.get(`org:${ctx.orgId}:imports`)) ?? "[]") as string[];
          const all: Record<string, unknown>[] = [];
          for (const id of idx) {
            const raw = await kv.get(`orders:${id}`);
            if (raw) all.push(...(JSON.parse(raw) as Record<string, unknown>[]));
          }
          if (all.length > 0) return { orders: all };
        }
        return { orders: [...orders.values()].filter((o) => o.orgId === ctx.orgId) };
      },
    },
    {
      name: "set_membership_status",
      description: "Admin/manager only: activate/deactivate a user. Deactivating mid-import refuses their remaining batches.",
      inputSchema: obj({ userId: S, active: { type: "boolean" } }, ["userId", "active"]),
      handler: (args, ctx) => {
        requireRole(ctx, "admin", "manager");
        memberships.set(`${ctx.orgId}:${str(args, "userId")}`, args.active === true);
        return { userId: str(args, "userId"), active: args.active === true };
      },
    },
  ],
  healthExtra: (env) => ({
    queue: env.ORDER_IMPORTS ? "bound" : "fallback-inline",
    queueName: "learn-mcp-step-12-order-imports",
    deadLetterQueue: "learn-mcp-step-12-order-imports-dlq",
  }),
});

export default {
  fetch: fetchHandler,
  /** Queue consumer (bound by wrangler.jsonc on `wrangler deploy`). */
  async queue(batch: { messages: { body: ImportMessage; ack(): void; retry(): void }[] }, env: Env) {
    for (const message of batch.messages) {
      try {
        await processMessage(message.body, env);
        message.ack();
      } catch {
        message.retry(); // after max_retries it lands in the DLQ, not lost
      }
    }
  },
};
export const __test = { imports, orders, processedBatches, memberships, parseCsv };
