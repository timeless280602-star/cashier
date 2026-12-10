-- AlterTable
ALTER TABLE "payment_webhook_events" ADD COLUMN     "gateway_id" UUID;

-- CreateTable
CREATE TABLE "payment_gateways" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "environment" TEXT NOT NULL,
    "methods" "PaymentMethod"[],
    "credentials_enc" TEXT NOT NULL,
    "credentials_hint" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "updated_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "payment_gateways_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "payment_gateways_tenant_id_key" ON "payment_gateways"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "payment_gateways_tenant_id_id_key" ON "payment_gateways"("tenant_id", "id");

-- AddForeignKey
ALTER TABLE "payment_gateways" ADD CONSTRAINT "payment_gateways_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ---------------------------------------------------------------- invariants, RLS, grants (hand-written)
ALTER TABLE "payment_gateways" ADD CONSTRAINT "payment_gateways_provider" CHECK (provider IN ('midtrans', 'xendit', 'mock'));
ALTER TABLE "payment_gateways" ADD CONSTRAINT "payment_gateways_environment" CHECK (environment IN ('sandbox', 'production') AND (provider <> 'mock' OR environment = 'sandbox'));
ALTER TABLE "payment_gateways" ADD CONSTRAINT "payment_gateways_no_cash" CHECK (NOT ('cash' = ANY (methods)));

ALTER TABLE "payment_gateways" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payment_gateways" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "payment_gateways" USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

GRANT SELECT, INSERT, UPDATE, DELETE ON "payment_gateways" TO tos_app;
-- webhooks arrive without a tenant: the system role reads the gateway named in the callback URL
GRANT SELECT ON "payment_gateways" TO tos_system;

-- ---------------------------------------------------------------- permissions for existing tenants
-- `roles` has FORCE ROW LEVEL SECURITY, so even the owning role sees no rows without a tenant
-- context: the UPDATEs in 20261209000100 matched nothing on databases that already had tenants.
-- Lift FORCE for this transaction only (the table owner then bypasses RLS), catch up the Phase 2
-- permissions and add this migration's, then restore FORCE.
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
UPDATE "roles" SET permissions = ARRAY(SELECT DISTINCT unnest(permissions || ARRAY[
  'catalog.manage','catalog.availability','sales.read','sales.discount','sales.void','sales.refund','sales.settings','payments.settings']))
  WHERE key = 'owner' AND is_system;
UPDATE "roles" SET permissions = ARRAY(SELECT DISTINCT unnest(permissions || ARRAY[
  'catalog.manage','catalog.availability','sales.read','sales.discount','sales.void','sales.refund','sales.settings']))
  WHERE key = 'outlet_manager' AND is_system;
UPDATE "roles" SET permissions = ARRAY(SELECT DISTINCT unnest(permissions || ARRAY['catalog.availability']))
  WHERE key IN ('cashier','barista','kitchen_staff') AND is_system;
UPDATE "roles" SET permissions = ARRAY(SELECT DISTINCT unnest(permissions || ARRAY['sales.read']))
  WHERE key IN ('auditor','finance_staff') AND is_system;
ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
