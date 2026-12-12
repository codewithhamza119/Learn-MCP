-- Step 08 migration 004 — pgvector semantic search on Neon.
-- Embeddings: Workers AI bge-m3 (@cf/baai/bge-m3) = 1024 dimensions, stored
-- in the same database, under the same forced RLS, company in every key.
-- Apply as owner on this step's Neon branch (step-08) after 001-003.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS policy_documents (
  org_id TEXT NOT NULL REFERENCES organizations(id),
  document TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, document)
);

CREATE TABLE IF NOT EXISTS policy_passages (
  org_id TEXT NOT NULL,
  document TEXT NOT NULL,
  line INT NOT NULL,
  text TEXT NOT NULL,
  embedding vector(1024) NOT NULL,
  PRIMARY KEY (org_id, document, line),
  FOREIGN KEY (org_id, document) REFERENCES policy_documents(org_id, document) ON DELETE CASCADE
);

-- Product descriptions get embeddings too, for find_products.
ALTER TABLE products ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN IF NOT EXISTS embedding vector(1024);

-- HNSW cosine indexes. The org filter is applied by RLS + WHERE org_id=$1;
-- at Stockroom's scale (hundreds of passages per company) exact search is
-- also fine — the index is for growth, measured before/after in NOTES.md.
CREATE INDEX IF NOT EXISTS idx_passages_embedding
  ON policy_passages USING hnsw (embedding vector_cosine_ops);
CREATE INDEX IF NOT EXISTS idx_products_embedding
  ON products USING hnsw (embedding vector_cosine_ops);

GRANT SELECT, INSERT, UPDATE, DELETE ON policy_documents, policy_passages TO stockroom_connector;

ALTER TABLE policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_documents FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON policy_documents;
CREATE POLICY tenant_isolation ON policy_documents
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_passages FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON policy_passages;
CREATE POLICY tenant_isolation ON policy_passages
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The search query (cite-or-abstain; $1 tenant, $2 query embedding, $3 threshold):
-- SELECT document, line, text, 1 - (embedding <=> $2::vector) AS similarity
-- FROM policy_passages
-- WHERE org_id = $1 AND 1 - (embedding <=> $2::vector) >= $3
-- ORDER BY embedding <=> $2::vector LIMIT 3;
-- Zero rows => abstained:true. The model must say the policies don't cover it.
