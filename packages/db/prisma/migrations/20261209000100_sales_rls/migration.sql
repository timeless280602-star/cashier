-- Phase 2: tenant isolation, money invariants, grants and role permissions for catalog & sales.

-- ---------------------------------------------------------------- invariants
ALTER TABLE "products" ADD CONSTRAINT "products_price_nonneg" CHECK (base_price >= 0);
ALTER TABLE "products" ADD CONSTRAINT "products_sku_format" CHECK (sku ~ '^[A-Z0-9][A-Z0-9-]{0,31}$');
ALTER TABLE "modifier_groups" ADD CONSTRAINT "modifier_groups_select_range" CHECK (min_select >= 0 AND max_select >= 1 AND min_select <= max_select);
ALTER TABLE "modifier_options" ADD CONSTRAINT "modifier_options_delta_nonneg" CHECK (price_delta >= 0);
ALTER TABLE "product_outlets" ADD CONSTRAINT "product_outlets_price_nonneg" CHECK (price_override IS NULL OR price_override >= 0);
ALTER TABLE "outlet_sales_settings" ADD CONSTRAINT "outlet_sales_rates" CHECK (tax_rate_bp BETWEEN 0 AND 10000 AND service_rate_bp BETWEEN 0 AND 10000);
ALTER TABLE "orders" ADD CONSTRAINT "orders_money" CHECK (
  gross >= 0 AND item_discount >= 0 AND order_discount >= 0 AND service >= 0 AND tax >= 0
  AND subtotal = gross - item_discount
  AND net = subtotal - order_discount AND net >= 0
  AND total = net + service + tax
  AND paid_total >= 0 AND paid_total <= total
  AND refunded_total >= 0 AND refunded_total <= paid_total
);
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_money" CHECK (
  qty BETWEEN 1 AND 999 AND gross = unit_price * qty AND net = gross - item_discount - order_discount AND net >= 0
  AND total = net + service + tax
);
ALTER TABLE "payments" ADD CONSTRAINT "payments_amount_pos" CHECK (amount > 0 AND (change IS NULL OR change >= 0));
ALTER TABLE "payments" ADD CONSTRAINT "payments_cash_has_no_provider" CHECK ((method = 'cash') = (provider IS NULL));
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_amount_pos" CHECK (amount > 0);

-- ---------------------------------------------------------------- RLS
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['categories','products','modifier_groups','modifier_options','product_modifier_groups','product_outlets','media',
                           'outlet_sales_settings','order_counters','orders','order_items','payments','refunds','outbox_events']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant())', t);
  END LOOP;
END $$;
-- payment_webhook_events has no tenant: only tos_system may touch it (no grant to tos_app).

-- ---------------------------------------------------------------- grants: tos_app
GRANT SELECT, INSERT, UPDATE ON "categories", "products", "modifier_groups", "modifier_options", "media" TO tos_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "product_modifier_groups", "product_outlets" TO tos_app;
GRANT SELECT, INSERT, UPDATE ON "outlet_sales_settings", "order_counters" TO tos_app;
-- money rows are never deleted by the application; corrections are new rows (refunds)
GRANT SELECT, INSERT, UPDATE ON "orders", "payments" TO tos_app;
GRANT SELECT, INSERT ON "order_items", "refunds", "outbox_events" TO tos_app;
GRANT USAGE ON SEQUENCE "outbox_events_id_seq" TO tos_app;

-- ---------------------------------------------------------------- grants: tos_system
-- webhooks arrive without a tenant: the system role looks the payment up by provider reference
GRANT SELECT, INSERT, UPDATE ON "payment_webhook_events" TO tos_system;
GRANT USAGE ON SEQUENCE "payment_webhook_events_id_seq" TO tos_system;
GRANT SELECT, UPDATE ON "payments", "orders", "outlet_sales_settings" TO tos_system;
GRANT SELECT, INSERT ON "outbox_events", "order_items" TO tos_system;
GRANT USAGE ON SEQUENCE "outbox_events_id_seq" TO tos_system;
GRANT SELECT ON "media" TO tos_system;

-- ---------------------------------------------------------------- permissions for existing tenants
-- New permission codes (see packages/contracts/src/permissions.ts). Owner gets everything;
-- other system roles get the same defaults as new tenants. Custom roles are left to the owner.
UPDATE "roles" SET permissions = ARRAY(SELECT DISTINCT unnest(permissions || ARRAY[
  'catalog.manage','catalog.availability','sales.read','sales.discount','sales.void','sales.refund','sales.settings']))
  WHERE key = 'owner' AND is_system;
UPDATE "roles" SET permissions = ARRAY(SELECT DISTINCT unnest(permissions || ARRAY[
  'catalog.manage','catalog.availability','sales.read','sales.discount','sales.void','sales.refund']))
  WHERE key = 'outlet_manager' AND is_system;
UPDATE "roles" SET permissions = ARRAY(SELECT DISTINCT unnest(permissions || ARRAY['catalog.availability']))
  WHERE key IN ('cashier','barista','kitchen_staff') AND is_system;
UPDATE "roles" SET permissions = ARRAY(SELECT DISTINCT unnest(permissions || ARRAY['sales.read']))
  WHERE key IN ('auditor','finance_staff') AND is_system;
