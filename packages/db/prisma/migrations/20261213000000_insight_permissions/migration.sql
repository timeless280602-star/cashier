-- Phase 7 permissions for system roles of existing tenants (roles has FORCE RLS: lift it for this transaction).
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
UPDATE "roles" SET permissions = ARRAY(SELECT DISTINCT unnest(permissions || ARRAY['insight.read','data.export']))
  WHERE key IN ('owner', 'outlet_manager', 'finance_staff', 'auditor') AND is_system;
ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;

-- analytics read paid orders by outlet and business day, and refunds by time
CREATE INDEX IF NOT EXISTS "orders_insight_idx" ON "orders" ("tenant_id", "business_date", "outlet_id") WHERE "payment_status" IN ('paid', 'partially_refunded', 'refunded');
CREATE INDEX IF NOT EXISTS "refunds_tenant_created_idx" ON "refunds" ("tenant_id", "created_at");
