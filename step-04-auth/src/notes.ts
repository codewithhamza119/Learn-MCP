// Per-user notes. Every key is prefixed org:<orgId>:user:<userId>:note:<id>
// (README requirement), so listing is a prefix scan of exactly one user's
// notes and a guessed note id from another user/company resolves under the
// caller's own prefix — it simply is not there. Uses Workers KV when the
// NOTES_KV binding exists; otherwise an in-memory map with the same key
// shape (demo/local; data does not survive isolate restarts — see NOTES.md).

import type { Identity } from "./auth.ts";
import { ToolError } from "./mcp.ts";

export interface KVLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  list(options: { prefix: string }): Promise<{ keys: { name: string }[] }>;
}

export interface Note { id: string; title: string; body: string; createdAt: string; updatedAt: string }

export function noteKey(orgId: string, userId: string, noteId: string): string {
  return `org:${orgId}:user:${userId}:note:${noteId}`;
}
export function notePrefix(orgId: string, userId: string): string {
  return `org:${orgId}:user:${userId}:note:`;
}

const memory = new Map<string, string>();
const memoryKv: KVLike = {
  async get(k) { return memory.get(k) ?? null; },
  async put(k, v) { memory.set(k, v); },
  async delete(k) { memory.delete(k); },
  async list({ prefix }) { return { keys: [...memory.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })) }; },
};

export class NotesStore {
  private kv: KVLike;
  constructor(kv: KVLike = memoryKv) { this.kv = kv; }
  get backend(): string { return this.kv === memoryKv ? "in-memory (demo; bind NOTES_KV for persistence)" : "Workers KV"; }

  async create(identity: Identity, title: string, body: string): Promise<Note> {
    const now = new Date().toISOString();
    const note: Note = { id: crypto.randomUUID().slice(0, 8), title, body, createdAt: now, updatedAt: now };
    await this.kv.put(noteKey(identity.orgId, identity.userId, note.id), JSON.stringify(note));
    return note;
  }
  async list(identity: Identity): Promise<Note[]> {
    const { keys } = await this.kv.list({ prefix: notePrefix(identity.orgId, identity.userId) });
    const notes: Note[] = [];
    for (const { name } of keys) {
      const raw = await this.kv.get(name);
      if (raw) notes.push(JSON.parse(raw) as Note);
    }
    return notes.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  async get(identity: Identity, noteId: string): Promise<Note> {
    const raw = await this.kv.get(noteKey(identity.orgId, identity.userId, noteId));
    if (!raw) throw new ToolError(`No note ${noteId} in your notes. List your notes to see valid ids.`);
    return JSON.parse(raw) as Note;
  }
  async update(identity: Identity, noteId: string, patch: { title?: string; body?: string }): Promise<Note> {
    const note = await this.get(identity, noteId);
    if (patch.title !== undefined) note.title = patch.title;
    if (patch.body !== undefined) note.body = patch.body;
    note.updatedAt = new Date().toISOString();
    await this.kv.put(noteKey(identity.orgId, identity.userId, noteId), JSON.stringify(note));
    return note;
  }
  async delete(identity: Identity, noteId: string): Promise<{ deleted: string }> {
    await this.get(identity, noteId); // scoped existence check first
    await this.kv.delete(noteKey(identity.orgId, identity.userId, noteId));
    return { deleted: noteId };
  }
}
