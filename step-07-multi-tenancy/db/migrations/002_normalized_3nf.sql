-- Step 05 migration 002 — normalized 3NF design + transform from staging.
-- 1NF: atomic values, one fact per cell (the flat file already is).
-- 2NF: order_items facts depend on the WHOLE composite key (order+product);
--      customer/product facts move out because they depend on only part of it.
-- 3NF: category name depended on product via category (transitive) -> its
--      own table; customer city/email depend on customer, not on the order.
-- Every business row carries org_id (the tenant from step 04); the company is
-- part of every uniqueness rule so two companies may reuse SKUs/names safely.

CREATE TABLE IF NOT EXISTS organizations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  name TEXT NOT NULL,
  city TEXT NOT NULL,
  email TEXT NOT NULL,
  UNIQUE (org_id, email)
);

CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  name TEXT NOT NULL,
  UNIQUE (org_id, name)
);

CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  name TEXT NOT NULL,
  category_id TEXT NOT NULL REFERENCES categories(id),
  unit_price NUMERIC(12,2) NOT NULL CHECK (unit_price >= 0)
);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  customer_id TEXT NOT NULL REFERENCES customers(id),
  order_date DATE NOT NULL
);

CREATE TABLE IF NOT EXISTS order_items (
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES products(id),
  quantity INT NOT NULL CHECK (quantity > 0),
  unit_price NUMERIC(12,2) NOT NULL CHECK (unit_price >= 0), -- price charged, frozen at sale time
  PRIMARY KEY (order_id, product_id)
);

CREATE INDEX IF NOT EXISTS idx_customers_org ON customers(org_id);
CREATE INDEX IF NOT EXISTS idx_products_org ON products(org_id);
CREATE INDEX IF NOT EXISTS idx_orders_org_date ON orders(org_id, order_date);
CREATE INDEX IF NOT EXISTS idx_items_product ON order_items(product_id);

-- Transform: staging -> 3NF. DISTINCT collapses the repeated facts; this is
-- the SQL twin of normalize() in src/sales-data.ts.
INSERT INTO organizations (id, name)
  SELECT DISTINCT org_id, org_id FROM staging.sales_flat
  ON CONFLICT (id) DO NOTHING;

INSERT INTO customers (id, org_id, name, city, email)
  SELECT DISTINCT customer_id, org_id, customer_name, customer_city, customer_email
  FROM staging.sales_flat ON CONFLICT (id) DO NOTHING;

INSERT INTO categories (id, org_id, name)
  SELECT DISTINCT org_id || ':' || category, org_id, category
  FROM staging.sales_flat ON CONFLICT (id) DO NOTHING;

INSERT INTO products (id, org_id, name, category_id, unit_price)
  SELECT DISTINCT product_id, org_id, product_name, org_id || ':' || category, unit_price
  FROM staging.sales_flat ON CONFLICT (id) DO NOTHING;

INSERT INTO orders (id, org_id, customer_id, order_date)
  SELECT DISTINCT order_id, org_id, customer_id, order_date
  FROM staging.sales_flat ON CONFLICT (id) DO NOTHING;

INSERT INTO order_items (order_id, product_id, quantity, unit_price)
  SELECT order_id, product_id, SUM(quantity), unit_price
  FROM staging.sales_flat GROUP BY order_id, product_id, unit_price
  ON CONFLICT (order_id, product_id) DO NOTHING;
