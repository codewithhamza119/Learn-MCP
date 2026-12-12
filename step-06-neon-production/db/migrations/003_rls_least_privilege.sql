-- Step 06 migration 003 — least-privilege connector role + FORCED row-level
-- security on every business table.
-- Run as the database owner on this step's Neon branch (step-06), then point
-- Hyperdrive at the connector role. The Worker sets the tenant per
-- transaction:  SELECT set_config('app.tenant_id', $1, true);
-- (third argument true = transaction-local, so a pooled Hyperdrive
-- connection can never carry one company's tenant into the next request).
-- Query caching in the Hyperdrive config must be OFF for the same reason.

-- Least privilege: the connector can read/write business rows, nothing else.
-- No BYPASSRLS, no DDL, no access to staging. Password set out-of-band.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'stockroom_connector') THEN
    CREATE ROLE stockroom_connector LOGIN NOBYPASSRLS;
  END IF;
END $$;
ALTER ROLE stockroom_connector NOBYPASSRLS;
GRANT USAGE ON SCHEMA public TO stockroom_connector;
GRANT SELECT, INSERT, UPDATE, DELETE ON customers, categories, products, orders, order_items TO stockroom_connector;
GRANT SELECT ON organizations TO stockroom_connector;
REVOKE ALL ON SCHEMA staging FROM stockroom_connector;

-- Forced RLS: even the table owner is subject to the policies, so a missing
-- WHERE org_id in application code still cannot cross companies. USING
-- filters reads/updates/deletes; WITH CHECK stops writing another org's rows.
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['customers','categories','products','orders'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
         USING (org_id = current_setting(''app.tenant_id'', true))
         WITH CHECK (org_id = current_setting(''app.tenant_id'', true))', t);
  END LOOP;
END $$;

-- order_items has no org_id of its own; it inherits tenancy through its order.
ALTER TABLE order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_items FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON order_items;
CREATE POLICY tenant_isolation ON order_items
  USING (EXISTS (SELECT 1 FROM orders o WHERE o.id = order_items.order_id
                 AND o.org_id = current_setting('app.tenant_id', true)))
  WITH CHECK (EXISTS (SELECT 1 FROM orders o WHERE o.id = order_items.order_id
                 AND o.org_id = current_setting('app.tenant_id', true)));

-- Verify (expect relforcerowsecurity = true for all five tables):
-- SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
-- WHERE relname IN ('customers','categories','products','orders','order_items');
-- SELECT rolname, rolbypassrls FROM pg_roles WHERE rolname='stockroom_connector';
