// Step 02 tests — run against the esbuild bundle (dist/index.mjs), the same
// artifact that is deployed. `npm test` builds first, then node --test.
import { test } from "node:test";
import assert from "node:assert/strict";
import worker, {
  MemoryNoteStore,
  KvNoteStore,
  createNote,
  listNotes,
  getNote,
  deleteNote,
  validateCreateNote,
  ToolError,
} from "../dist/index.mjs";

test("create -> list -> get -> delete round trip (memory fallback store)", async () => {
  const store = new MemoryNoteStore();
  const created = await createNote(store, {
    title: "Ali wants Friday price list",
    body: "Called Ali at Karachi Foods, wants a price list on Friday.",
    customer: "Karachi Foods",
    kind: "call",
  });
  assert.equal(created.isError, undefined);
  const id = created.structuredContent.note.id;
  assert.ok(id);

  const listed = await listNotes(store, {});
  assert.equal(listed.structuredContent.count, 1);
  assert.equal(listed.structuredContent.notes[0].id, id);
  assert.equal(listed.structuredContent.storage, "memory-fallback");

  const got = await getNote(store, id);
  assert.match(got.content[0].text, /price list on Friday/);

  const deleted = await deleteNote(store, id);
  assert.equal(deleted.structuredContent.deleted, true);
  assert.equal((await listNotes(store, {})).structuredContent.count, 0);
});

test("list filters by query and kind, newest first, limit honoured", async () => {
  const store = new MemoryNoteStore();
  await createNote(store, { title: "Visit Lahore depot", body: "Stock check", customer: "Lahore Depot", kind: "visit" });
  await createNote(store, { title: "Call Ali", body: "Price list", customer: "Karachi Foods", kind: "call" });
  await createNote(store, { title: "Follow up invoice", body: "Invoice 42 unpaid", customer: "Karachi Foods", kind: "follow_up" });

  const byQuery = await listNotes(store, { query: "karachi" });
  assert.equal(byQuery.structuredContent.count, 2);
  const byKind = await listNotes(store, { kind: "visit" });
  assert.equal(byKind.structuredContent.count, 1);
  const limited = await listNotes(store, { limit: 2 });
  assert.equal(limited.structuredContent.count, 2);
  assert.equal(limited.structuredContent.totalMatching, 3);
  const badLimit = await listNotes(store, { limit: 0 });
  assert.equal(badLimit.isError, true);
});

test("validation errors are recoverable and say what to do next", async () => {
  const store = new MemoryNoteStore();
  const noTitle = await createNote(store, { body: "x" });
  assert.equal(noTitle.isError, true);
  assert.match(noTitle.content[0].text, /title/);

  const tooLong = await createNote(store, { title: "t".repeat(121), body: "x" });
  assert.equal(tooLong.isError, true);
  assert.match(tooLong.content[0].text, /120/);

  const badKind = await createNote(store, { title: "t", body: "b", kind: "meeting" });
  assert.equal(badKind.isError, true);

  assert.throws(() => validateCreateNote({ title: "", body: "b" }), ToolError);
  assert.equal(validateCreateNote({ title: "t", body: "b" }).kind, "general");
});

test("missing note errors point at list_notes instead of throwing", async () => {
  const store = new MemoryNoteStore();
  const got = await getNote(store, "doesnotexist");
  assert.equal(got.isError, true);
  assert.match(got.content[0].text, /list_notes/);
  const del = await deleteNote(store, "doesnotexist");
  assert.equal(del.isError, true);
  const badId = await getNote(store, "../etc/passwd");
  assert.equal(badId.isError, true);
});

test("KV store uses note: keys and survives a fresh store instance", async () => {
  const backing = new Map();
  const fakeKv = {
    async get(k) { return backing.get(k) ?? null; },
    async put(k, v) { backing.set(k, v); },
    async delete(k) { backing.delete(k); },
    async list({ prefix }) {
      return { keys: [...backing.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })) };
    },
  };
  const created = await createNote(new KvNoteStore(fakeKv), { title: "KV note", body: "stored in KV" });
  const id = created.structuredContent.note.id;
  assert.ok(backing.has(`note:${id}`));
  // A different isolate = a new store object over the same KV.
  const listed = await listNotes(new KvNoteStore(fakeKv), {});
  assert.equal(listed.structuredContent.count, 1);
  assert.equal(listed.structuredContent.storage, "kv");
});

test("worker /health reports storage honestly; unknown paths 404", async () => {
  const health = await worker.fetch(new Request("http://x/health"), {});
  assert.equal(health.status, 200);
  const body = await health.json();
  assert.equal(body.ok, true);
  assert.equal(body.storage, "memory-fallback");

  const healthKv = await worker.fetch(new Request("http://x/health"), { NOTES: {} });
  assert.equal((await healthKv.json()).storage, "kv");

  const notFound = await worker.fetch(new Request("http://x/nope"), {});
  assert.equal(notFound.status, 404);
});
