-- Stockroom Inventory — schema (Neon Postgres).
-- 3NF, one row per company per table (org_id on every table).
-- Tenant isolation is enforced in application code (org_id on every query,
-- org comes from auth, never from tool input). The RLS policies below are
-- defense-in-depth for deployments that run queries as a per-org role;
-- enable them once a per-org role exists (see NOTES.md).
-- Apply: psql "$DATABASE_URL" -f db/migrations/001_init.sql
-- or let NeonStore.ensureSchema() create the tables on first boot.

CREATE TABLE IF NOT EXISTS organizations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  sku TEXT NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'General',
  description TEXT NOT NULL DEFAULT '',
  price NUMERIC(12,2) NOT NULL DEFAULT 0,
  min_quantity INT NOT NULL DEFAULT 0,
  unit TEXT NOT NULL DEFAULT 'unit',
  created_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(org_id, sku)
);

CREATE TABLE IF NOT EXISTS locations (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  name TEXT NOT NULL,
  parent_id TEXT,
  UNIQUE(org_id, name)
);

CREATE TABLE IF NOT EXISTS stock (
  product_id TEXT NOT NULL REFERENCES products(id),
  location_id TEXT NOT NULL REFERENCES locations(id),
  quantity INT NOT NULL DEFAULT 0,
  PRIMARY KEY(product_id, location_id)
);

CREATE TABLE IF NOT EXISTS suppliers (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  name TEXT NOT NULL,
  contact TEXT NOT NULL DEFAULT '',
  terms TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS purchase_orders (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  supplier_id TEXT NOT NULL REFERENCES suppliers(id),
  status TEXT NOT NULL DEFAULT 'ordered',
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS po_items (
  po_id TEXT NOT NULL REFERENCES purchase_orders(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  qty INT NOT NULL,
  unit_price NUMERIC(12,2) NOT NULL,
  PRIMARY KEY(po_id, product_id)
);

CREATE TABLE IF NOT EXISTS stock_movements (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  sku TEXT NOT NULL,
  delta INT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  sku TEXT NOT NULL,
  qty INT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_products_org ON products(org_id);
CREATE INDEX IF NOT EXISTS idx_stock_product ON stock(product_id);
CREATE INDEX IF NOT EXISTS idx_movements_org_sku ON stock_movements(org_id, sku);
CREATE INDEX IF NOT EXISTS idx_orders_org_status ON orders(org_id, status);

-- Defense-in-depth RLS (enable once queries run as a per-org role that sets
-- app.current_org_id, e.g. SET LOCAL app.current_org_id = 'org_acme'):
-- ALTER TABLE products ENABLE ROW LEVEL SECURITY;
-- CREATE POLICY tenant_isolation ON products USING (org_id = current_setting('app.current_org_id', true));
-- (repeat for locations, stock via product org, suppliers, purchase_orders,
--  po_items, stock_movements, orders)
