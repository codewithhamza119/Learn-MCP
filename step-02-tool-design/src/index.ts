// Step 02 — Designing Good Tools: a notes toolset for Stockroom sales reps.
//
// Tool-design points this step demonstrates:
//  - Names use the words users use (list_notes / get_note / create_note /
//    delete_note), so tool search in clients like claude.ai can find them.
//  - Descriptions say WHEN to use each tool and when not to.
//  - Input schemas are tight (Zod): required fields, length limits, an enum
//    for the note kind, no free-form "options" bag.
//  - Every tool returns structuredContent (machine-readable) plus a short
//    human-readable text summary.
//  - Annotations (readOnlyHint / destructiveHint / idempotentHint) tell the
//    host which calls are safe and which deserve a confirmation prompt.
//  - Errors are recoverable: they say what went wrong AND what to do next,
//    instead of throwing an opaque failure at the model.
//
// Storage: notes live in Workers KV (binding `NOTES`) so every copy of the
// Worker sees the same data — module memory would vanish between isolates
// (book lesson 17.4). When the binding is absent (local tests, or a deploy
// without KV), an in-memory fallback with the same interface is used and
// /health says so honestly (`storage: "memory-fallback"`). See NOTES.md.
//
// Transport: stateless createMcpHandler (MCP SDK v2), same pattern as the
// step-21 capstone. A fresh McpServer is built per request; the KV binding
// travels in authInfo.extra, filled by the fetch wrapper below.

import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import { z } from "zod";

export interface KVLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  list(options?: { prefix?: string }): Promise<{ keys: { name: string }[] }>;
}

export interface Env {
  NOTES?: KVLike;
}

export const NOTE_KINDS = ["call", "visit", "follow_up", "general"] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];

export interface Note {
  id: string;
  title: string;
  body: string;
  customer: string;
  kind: NoteKind;
  createdAt: string;
}

const TITLE_MAX = 120;
const BODY_MAX = 4000;
const CUSTOMER_MAX = 120;
const LIST_LIMIT_MAX = 100;

// --- Storage ---------------------------------------------------------------

export interface NoteStore {
  readonly kind: "kv" | "memory-fallback";
  list(): Promise<Note[]>;
  get(id: string): Promise<Note | null>;
  put(note: Note): Promise<void>;
  remove(id: string): Promise<boolean>;
}

const KEY_PREFIX = "note:";

export class KvNoteStore implements NoteStore {
  readonly kind = "kv" as const;
  constructor(private kv: KVLike) {}
  async list(): Promise<Note[]> {
    const { keys } = await this.kv.list({ prefix: KEY_PREFIX });
    const notes: Note[] = [];
    for (const k of keys) {
      const raw = await this.kv.get(k.name);
      if (raw) {
        try { notes.push(JSON.parse(raw) as Note); } catch { /* skip corrupt entry */ }
      }
    }
    return notes.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  async get(id: string): Promise<Note | null> {
    const raw = await this.kv.get(KEY_PREFIX + id);
    if (!raw) return null;
    try { return JSON.parse(raw) as Note; } catch { return null; }
  }
  async put(note: Note): Promise<void> {
    await this.kv.put(KEY_PREFIX + note.id, JSON.stringify(note));
  }
  async remove(id: string): Promise<boolean> {
    if (!(await this.get(id))) return false;
    await this.kv.delete(KEY_PREFIX + id);
    return true;
  }
}

export class MemoryNoteStore implements NoteStore {
  readonly kind = "memory-fallback" as const;
  private notes = new Map<string, Note>();
  async list(): Promise<Note[]> {
    return [...this.notes.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  async get(id: string): Promise<Note | null> { return this.notes.get(id) ?? null; }
  async put(note: Note): Promise<void> { this.notes.set(note.id, note); }
  async remove(id: string): Promise<boolean> { return this.notes.delete(id); }
}

// Module-level fallback store: only used when no KV binding exists. On
// Workers this survives only while the isolate lives — exactly the
// statelessness lesson of this step, which is why KV is the real store.
const fallbackStore = new MemoryNoteStore();

export function storeFor(env: Env): NoteStore {
  return env.NOTES ? new KvNoteStore(env.NOTES) : fallbackStore;
}

// --- Validation (also unit-tested directly) --------------------------------

export class ToolError extends Error {}

const createNoteSchema = z.object({
  title: z.string().trim().min(1, '"title" is required. Ask the user for a short headline, then call again.')
    .max(TITLE_MAX, `"title" must be at most ${TITLE_MAX} characters. Shorten it and call again.`),
  body: z.string().trim().min(1, '"body" is required. Ask the user what the note should say, then call again.')
    .max(BODY_MAX, `"body" must be at most ${BODY_MAX} characters. Shorten it and call again.`),
  customer: z.string().trim().max(CUSTOMER_MAX).optional(),
  kind: z.enum(NOTE_KINDS).optional(),
});

export function validateCreateNote(args: unknown): Omit<Note, "id" | "createdAt"> {
  const parsed = createNoteSchema.safeParse(args);
  if (!parsed.success) {
    throw new ToolError(
      parsed.error.issues
        .map((i) => (i.path.length ? `"${i.path.join(".")}": ${i.message}` : i.message))
        .join(" "),
    );
  }
  return {
    title: parsed.data.title,
    body: parsed.data.body,
    customer: parsed.data.customer ?? "",
    kind: parsed.data.kind ?? "general",
  };
}

export function validateNoteId(id: unknown): string {
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    throw new ToolError(`"${String(id)}" is not a valid note id. Use list_notes to find the exact id, then call again.`);
  }
  return id;
}

// --- Tool logic (transport-free, so tests call it directly) ----------------

export type ToolResult = {
  content: { type: "text"; text: string }[];
  structuredContent: Record<string, unknown>;
  isError?: boolean;
};

function ok(text: string, structured: Record<string, unknown>): ToolResult {
  return { content: [{ type: "text", text }], structuredContent: structured };
}
function fail(message: string): ToolResult {
  return { content: [{ type: "text", text: message }], structuredContent: { error: message }, isError: true };
}

export async function listNotes(
  store: NoteStore,
  args: { query?: string; kind?: NoteKind; limit?: number },
): Promise<ToolResult> {
  const limit = args.limit ?? 20;
  if (!Number.isInteger(limit) || limit < 1 || limit > LIST_LIMIT_MAX) {
    return fail(`"limit" must be a whole number between 1 and ${LIST_LIMIT_MAX}.`);
  }
  let notes = await store.list();
  if (args.kind) notes = notes.filter((n) => n.kind === args.kind);
  const query = (args.query ?? "").trim().toLowerCase();
  if (query) {
    notes = notes.filter((n) => [n.title, n.body, n.customer].some((f) => f.toLowerCase().includes(query)));
  }
  const page = notes.slice(0, limit);
  const summaries = page.map(({ id, title, customer, kind, createdAt }) => ({ id, title, customer, kind, createdAt }));
  const text = page.length === 0
    ? "No notes match. Try list_notes without filters, or create_note to save the first one."
    : `${page.length} note(s):\n` + summaries
        .map((s) => `- [${s.id}] ${s.title}${s.customer ? ` (${s.customer})` : ""} — ${s.kind}, ${s.createdAt.slice(0, 10)}`)
        .join("\n");
  return ok(text, { notes: summaries, count: page.length, totalMatching: notes.length, storage: store.kind });
}

export async function getNote(store: NoteStore, id: unknown): Promise<ToolResult> {
  try {
    const noteId = validateNoteId(id);
    const note = await store.get(noteId);
    if (!note) {
      return fail(`No note with id "${noteId}". It may have been deleted. Call list_notes to see current notes and their ids.`);
    }
    return ok(
      `${note.title}${note.customer ? ` — ${note.customer}` : ""} (${note.kind}, ${note.createdAt.slice(0, 10)})\n\n${note.body}`,
      { note },
    );
  } catch (e) {
    if (e instanceof ToolError) return fail(e.message);
    throw e;
  }
}

export async function createNote(store: NoteStore, args: unknown): Promise<ToolResult> {
  try {
    const fields = validateCreateNote(args);
    const note: Note = {
      ...fields,
      id: crypto.randomUUID().replace(/-/g, "").slice(0, 16),
      createdAt: new Date().toISOString(),
    };
    await store.put(note);
    return ok(`Saved note [${note.id}] "${note.title}".`, { note, storage: store.kind });
  } catch (e) {
    if (e instanceof ToolError) return fail(e.message);
    throw e;
  }
}

export async function deleteNote(store: NoteStore, id: unknown): Promise<ToolResult> {
  try {
    const noteId = validateNoteId(id);
    const existing = await store.get(noteId);
    if (!existing) {
      return fail(`No note with id "${noteId}", so nothing was deleted. Call list_notes to check current ids.`);
    }
    await store.remove(noteId);
    return ok(`Deleted note [${noteId}] "${existing.title}". This cannot be undone.`, { deleted: true, id: noteId, title: existing.title });
  } catch (e) {
    if (e instanceof ToolError) return fail(e.message);
    throw e;
  }
}

// --- MCP server --------------------------------------------------------------

export function buildServer(store: NoteStore): McpServer {
  const server = new McpServer(
    { name: "learn-mcp-step-02-notes", version: "1.0.0" },
    { capabilities: { tools: {} } },
  );

  server.registerTool(
    "list_notes",
    {
      title: "List account notes",
      description:
        "List the sales team's account notes, newest first. Use this when the user asks what notes exist, " +
        "wants recent notes about a customer, or before get_note/delete_note when you do not know a note's id. " +
        "Optionally filter by a search word or by note kind. Returns summaries (id, title, customer, kind, date), " +
        "not full bodies — call get_note for one note's full text.",
      inputSchema: {
        query: z.string().trim().max(100).optional()
          .describe("Only notes whose title, body or customer contains this word (case-insensitive)."),
        kind: z.enum(NOTE_KINDS).optional().describe("Only notes of this kind."),
        limit: z.number().int().min(1).max(LIST_LIMIT_MAX).optional()
          .describe("Maximum notes to return (default 20)."),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) => listNotes(store, args),
  );

  server.registerTool(
    "get_note",
    {
      title: "Read one account note",
      description:
        "Read one account note in full by its id. Use this when the user asks about a specific note or after " +
        "list_notes shows a note they want opened. If you do not know the id, call list_notes first — do not guess ids.",
      inputSchema: {
        id: z.string().min(1).max(64).describe("The note id exactly as returned by list_notes or create_note."),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) => getNote(store, args.id),
  );

  server.registerTool(
    "create_note",
    {
      title: "Save an account note",
      description:
        "Save a new account note, e.g. after a call or visit (\"called Ali at Karachi Foods, wants a price list on Friday\"). " +
        "Use this only when the user asks to note/save/record something. Give a short title, the full body, the customer " +
        "name if known, and the kind that fits best. Returns the new note including its id.",
      inputSchema: {
        title: z.string().trim().min(1).max(TITLE_MAX).describe("Short headline, e.g. \"Ali wants Friday price list\"."),
        body: z.string().trim().min(1).max(BODY_MAX).describe("The full note text."),
        customer: z.string().trim().max(CUSTOMER_MAX).optional().describe("Customer/company the note is about, if known."),
        kind: z.enum(NOTE_KINDS).optional().describe("call, visit, follow_up, or general (default general)."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (args) => createNote(store, args),
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete an account note",
      description:
        "Permanently delete one account note by id. This cannot be undone. Use this only when the user explicitly " +
        "asks to delete/remove a note, and confirm the exact note (title + id from list_notes) with them first.",
      inputSchema: {
        id: z.string().min(1).max(64).describe("The note id exactly as returned by list_notes."),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (args) => deleteNote(store, args.id),
  );

  return server;
}

const handler = createMcpHandler((ctx) => {
  const kv = ctx.authInfo?.extra?.notesKv as KVLike | undefined;
  return buildServer(kv ? new KvNoteStore(kv) : fallbackStore);
});

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      return Response.json({
        ok: true,
        service: "learn-mcp-step-02",
        version: "1.0.0",
        storage: env.NOTES ? "kv" : "memory-fallback",
      });
    }
    if (url.pathname !== "/mcp") {
      return Response.json({ error: "Not found. The MCP endpoint is /mcp." }, { status: 404 });
    }
    return handler.fetch(request, {
      authInfo: {
        token: "",
        clientId: "step-02-notes",
        scopes: [],
        extra: { notesKv: env.NOTES },
      },
    });
  },
};
