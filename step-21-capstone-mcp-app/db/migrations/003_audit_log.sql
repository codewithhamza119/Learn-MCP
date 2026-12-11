-- Stockroom Inventory — migration 003: audit trail (11 Dec 2026).
-- Real inventory systems keep a who-did-what log; without it a stock
-- discrepancy is unanswerable. The actor is the API key's role
-- (manager/staff) — this auth model has no per-user identity, so the role
-- + company IS the actor; per-user audit is a Better Auth follow-up.
-- Mirrored in NeonStore.ensureSchema() (idempotent DDL), like 001 + 002.

CREATE TABLE IF NOT EXISTS audit_events (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  action TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_org_action ON audit_events(org_id, action);
