-- Stockroom Inventory — migration 002: barcodes + preferred supplier.
-- Apply after 001: psql "$DATABASE_URL" -f db/migrations/002_barcodes_suppliers.sql
-- (NeonStore.ensureSchema() applies the same changes idempotently.)

ALTER TABLE products ADD COLUMN IF NOT EXISTS barcode TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS supplier_id TEXT REFERENCES suppliers(id);

-- Barcodes are unique per company, when present.
CREATE UNIQUE INDEX IF NOT EXISTS idx_products_org_barcode
  ON products(org_id, barcode) WHERE barcode IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_products_supplier ON products(supplier_id);
