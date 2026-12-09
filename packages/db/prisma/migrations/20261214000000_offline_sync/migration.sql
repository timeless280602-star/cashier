-- Phase 8: cash sales made while the till was offline, synced later from the device's queue.
-- The order keeps when it really happened (created_at, business_date) and what the device printed (offline_ref);
-- anything the server would have refused live is recorded, not refused, and flagged for a manager to review.
ALTER TABLE "orders"
  ADD COLUMN "offline_ref" TEXT,
  ADD COLUMN "synced_at" TIMESTAMPTZ(3),
  ADD COLUMN "sync_flags" TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN "sync_info" JSONB,
  ADD COLUMN "sync_reviewed_at" TIMESTAMPTZ(3),
  ADD COLUMN "sync_reviewed_by" UUID;
ALTER TABLE "orders" ADD CONSTRAINT "orders_offline_check" CHECK (
  ("offline_ref" IS NULL) = ("synced_at" IS NULL)
  AND (cardinality("sync_flags") = 0 OR "synced_at" IS NOT NULL)
  AND ("sync_reviewed_at" IS NULL) = ("sync_reviewed_by" IS NULL)
  AND ("offline_ref" IS NULL OR "offline_ref" ~ '^[A-Z0-9-]{3,32}$'));
-- the printed offline receipt number is searchable (an install-random prefix keeps devices apart, so not unique)
CREATE INDEX "orders_offline_ref_idx" ON "orders" ("tenant_id", "offline_ref") WHERE "offline_ref" IS NOT NULL;
-- the review queue: flagged offline sales nobody has looked at yet
CREATE INDEX "orders_offline_review_idx" ON "orders" ("tenant_id", "outlet_id", "synced_at") WHERE cardinality("sync_flags") > 0 AND "sync_reviewed_at" IS NULL;

ALTER TABLE "outlet_sales_settings"
  ADD COLUMN "offline_cash_enabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "offline_max_hours" INTEGER NOT NULL DEFAULT 72;
ALTER TABLE "outlet_sales_settings" ADD CONSTRAINT "outlet_sales_settings_offline_check" CHECK ("offline_max_hours" BETWEEN 1 AND 720);

-- Phase 8 permission for system roles of existing tenants (roles has FORCE RLS: lift it for this transaction).
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
UPDATE "roles" SET permissions = ARRAY(SELECT DISTINCT unnest(permissions || ARRAY['sales.review']))
  WHERE key IN ('owner', 'outlet_manager', 'finance_staff') AND is_system;
ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
