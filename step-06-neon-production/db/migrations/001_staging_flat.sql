-- Step 05 migration 001 — the flat spreadsheet, exactly as received.
-- One row per order line; customer and product facts repeat on every row.
-- Apply on a fresh Neon branch: psql "$DATABASE_URL" -f db/migrations/001_staging_flat.sql
CREATE SCHEMA IF NOT EXISTS staging;

CREATE TABLE IF NOT EXISTS staging.sales_flat (
  org_id        TEXT NOT NULL,
  order_id      TEXT NOT NULL,
  order_date    DATE NOT NULL,
  customer_id   TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  customer_city TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  product_id    TEXT NOT NULL,
  product_name  TEXT NOT NULL,
  category      TEXT NOT NULL,
  unit_price    NUMERIC(12,2) NOT NULL,
  quantity      INT NOT NULL CHECK (quantity > 0)
);
CREATE INDEX IF NOT EXISTS idx_flat_org ON staging.sales_flat(org_id);
-- Load the year's sales export into staging.sales_flat (COPY / \copy), then
-- run 002. The demo dataset in src/sales-data.ts mirrors this shape.
