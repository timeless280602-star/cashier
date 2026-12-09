-- CreateEnum
CREATE TYPE "StockTrigger" AS ENUM ('on_paid', 'on_prepare');

-- CreateEnum
CREATE TYPE "BaseUnit" AS ENUM ('g', 'ml', 'pcs');

-- CreateEnum
CREATE TYPE "StockItemKind" AS ENUM ('ingredient', 'packaging', 'other');

-- CreateEnum
CREATE TYPE "StockLocationKind" AS ENUM ('outlet', 'warehouse');

-- CreateEnum
CREATE TYPE "StockMoveKind" AS ENUM ('opening', 'receipt', 'sale', 'waste', 'transfer_out', 'transfer_in', 'count', 'adjustment', 'purchase_return');

-- CreateEnum
CREATE TYPE "StockTransferStatus" AS ENUM ('requested', 'approved', 'sent', 'received', 'cancelled');

-- CreateEnum
CREATE TYPE "StockCountStatus" AS ENUM ('open', 'posted', 'cancelled');

-- CreateEnum
CREATE TYPE "WasteReason" AS ENUM ('expired', 'damaged', 'spilled', 'prep_error', 'returned', 'voided', 'transfer_loss', 'other');
-- AlterTable
ALTER TABLE "order_items" ADD COLUMN     "consumed_at" TIMESTAMPTZ(3),
ADD COLUMN     "cost" BIGINT,
ADD COLUMN     "cost_estimate" BIGINT,
ADD COLUMN     "recipe" JSONB,
ADD COLUMN     "recipe_version_id" UUID;

-- AlterTable
ALTER TABLE "outlet_sales_settings" ADD COLUMN     "stock_trigger" "StockTrigger" NOT NULL DEFAULT 'on_paid';

-- CreateTable
CREATE TABLE "stock_locations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "outlet_id" UUID,
    "name" TEXT NOT NULL,
    "kind" "StockLocationKind" NOT NULL,
    "status" "CatalogStatus" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "stock_locations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_items" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "kind" "StockItemKind" NOT NULL DEFAULT 'ingredient',
    "base_unit" "BaseUnit" NOT NULL,
    "standard_cost" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "track_batches" BOOLEAN NOT NULL DEFAULT false,
    "note" TEXT,
    "status" "CatalogStatus" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "inventory_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_item_units" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "factor" DECIMAL(18,3) NOT NULL,

    CONSTRAINT "inventory_item_units_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_balances" (
    "tenant_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "qty" DECIMAL(18,3) NOT NULL DEFAULT 0,
    "avg_cost" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_balances_pkey" PRIMARY KEY ("location_id","item_id")
);

-- CreateTable
CREATE TABLE "stock_movements" (
    "id" BIGSERIAL NOT NULL,
    "tenant_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "kind" "StockMoveKind" NOT NULL,
    "qty" DECIMAL(18,3) NOT NULL,
    "unit_cost" DECIMAL(18,4) NOT NULL,
    "value" BIGINT NOT NULL,
    "qty_after" DECIMAL(18,3) NOT NULL,
    "source_type" TEXT NOT NULL,
    "source_id" UUID NOT NULL,
    "source_line" INTEGER NOT NULL DEFAULT 0,
    "batches" JSONB,
    "note" TEXT,
    "negative" BOOLEAN NOT NULL DEFAULT false,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_movements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_batches" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "expires_on" DATE,
    "qty_received" DECIMAL(18,3) NOT NULL,
    "qty_remaining" DECIMAL(18,3) NOT NULL,
    "unit_cost" DECIMAL(18,4) NOT NULL,
    "source_type" TEXT NOT NULL,
    "source_id" UUID NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "goods_receipts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "client_ref" UUID NOT NULL,
    "kind" "StockMoveKind" NOT NULL,
    "supplier_name" TEXT,
    "reference" TEXT,
    "note" TEXT,
    "total" BIGINT NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "goods_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "goods_receipt_lines" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "receipt_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "item_id" UUID NOT NULL,
    "unit_name" TEXT NOT NULL,
    "unit_qty" DECIMAL(18,3) NOT NULL,
    "qty" DECIMAL(18,3) NOT NULL,
    "unit_cost" DECIMAL(18,4) NOT NULL,
    "value" BIGINT NOT NULL,
    "batch_code" TEXT,
    "expires_on" DATE,

    CONSTRAINT "goods_receipt_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "waste_records" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "qty" DECIMAL(18,3) NOT NULL,
    "value" BIGINT NOT NULL,
    "reason" "WasteReason" NOT NULL,
    "note" TEXT,
    "source_type" TEXT NOT NULL,
    "source_id" UUID,
    "client_ref" UUID,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "waste_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_transfers" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "from_location_id" UUID NOT NULL,
    "to_location_id" UUID NOT NULL,
    "status" "StockTransferStatus" NOT NULL DEFAULT 'requested',
    "note" TEXT,
    "requested_by" UUID NOT NULL,
    "requested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approved_by" UUID,
    "approved_at" TIMESTAMPTZ(3),
    "sent_by" UUID,
    "sent_at" TIMESTAMPTZ(3),
    "received_by" UUID,
    "received_at" TIMESTAMPTZ(3),
    "cancelled_by" UUID,
    "cancelled_at" TIMESTAMPTZ(3),
    "cancel_reason" TEXT,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "stock_transfers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_transfer_lines" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "transfer_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "item_id" UUID NOT NULL,
    "qty_requested" DECIMAL(18,3) NOT NULL,
    "qty_sent" DECIMAL(18,3),
    "qty_received" DECIMAL(18,3),
    "unit_cost" DECIMAL(18,4),
    "batches" JSONB,

    CONSTRAINT "stock_transfer_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_counts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "location_id" UUID NOT NULL,
    "status" "StockCountStatus" NOT NULL DEFAULT 'open',
    "note" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "posted_by" UUID,
    "posted_at" TIMESTAMPTZ(3),
    "variance_value" BIGINT,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "stock_counts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_count_lines" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "count_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "expected_qty" DECIMAL(18,3),
    "counted_qty" DECIMAL(18,3),
    "counted_by" UUID,
    "counted_at" TIMESTAMPTZ(3),
    "unit_cost" DECIMAL(18,4),

    CONSTRAINT "stock_count_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reorder_rules" (
    "tenant_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "reorder_point" DECIMAL(18,3) NOT NULL,
    "par_level" DECIMAL(18,3) NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "reorder_rules_pkey" PRIMARY KEY ("location_id","item_id")
);

-- CreateTable
CREATE TABLE "recipe_versions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "product_id" UUID,
    "option_id" UUID,
    "version" INTEGER NOT NULL,
    "effective_from" TIMESTAMPTZ(3) NOT NULL,
    "note" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "recipe_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recipe_lines" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "item_id" UUID NOT NULL,
    "qty" DECIMAL(18,3) NOT NULL,
    "conditions" JSONB NOT NULL DEFAULT '[]',
    "order_types" "OrderType"[] DEFAULT ARRAY[]::"OrderType"[],

    CONSTRAINT "recipe_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "stock_locations_outlet_id_key" ON "stock_locations"("outlet_id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_locations_tenant_id_id_key" ON "stock_locations"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_items_tenant_id_id_key" ON "inventory_items"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_items_tenant_id_sku_key" ON "inventory_items"("tenant_id", "sku");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_item_units_item_id_name_key" ON "inventory_item_units"("item_id", "name");

-- CreateIndex
CREATE INDEX "stock_balances_tenant_id_item_id_idx" ON "stock_balances"("tenant_id", "item_id");

-- CreateIndex
CREATE INDEX "stock_movements_tenant_id_location_id_item_id_id_idx" ON "stock_movements"("tenant_id", "location_id", "item_id", "id" DESC);

-- CreateIndex
CREATE INDEX "stock_movements_tenant_id_created_at_idx" ON "stock_movements"("tenant_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "stock_movements_tenant_id_source_type_source_id_source_line_key" ON "stock_movements"("tenant_id", "source_type", "source_id", "source_line", "location_id", "item_id", "kind");

-- CreateIndex
CREATE INDEX "stock_batches_location_id_item_id_expires_on_idx" ON "stock_batches"("location_id", "item_id", "expires_on");

-- CreateIndex
CREATE UNIQUE INDEX "stock_batches_tenant_id_id_key" ON "stock_batches"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "goods_receipts_tenant_id_location_id_created_at_idx" ON "goods_receipts"("tenant_id", "location_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "goods_receipts_tenant_id_id_key" ON "goods_receipts"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "goods_receipts_tenant_id_client_ref_key" ON "goods_receipts"("tenant_id", "client_ref");

-- CreateIndex
CREATE UNIQUE INDEX "goods_receipt_lines_receipt_id_position_key" ON "goods_receipt_lines"("receipt_id", "position");

-- CreateIndex
CREATE INDEX "waste_records_tenant_id_location_id_created_at_idx" ON "waste_records"("tenant_id", "location_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "waste_records_source_id_idx" ON "waste_records"("source_id");

-- CreateIndex
CREATE UNIQUE INDEX "waste_records_tenant_id_id_key" ON "waste_records"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "stock_transfers_tenant_id_status_idx" ON "stock_transfers"("tenant_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "stock_transfers_tenant_id_id_key" ON "stock_transfers"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_transfers_tenant_id_number_key" ON "stock_transfers"("tenant_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "stock_transfer_lines_transfer_id_position_key" ON "stock_transfer_lines"("transfer_id", "position");

-- CreateIndex
CREATE INDEX "stock_counts_tenant_id_location_id_created_at_idx" ON "stock_counts"("tenant_id", "location_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "stock_counts_tenant_id_id_key" ON "stock_counts"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_counts_tenant_id_number_key" ON "stock_counts"("tenant_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "stock_count_lines_count_id_item_id_key" ON "stock_count_lines"("count_id", "item_id");

-- CreateIndex
CREATE INDEX "recipe_versions_product_id_effective_from_idx" ON "recipe_versions"("product_id", "effective_from" DESC);

-- CreateIndex
CREATE INDEX "recipe_versions_option_id_effective_from_idx" ON "recipe_versions"("option_id", "effective_from" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "recipe_versions_tenant_id_id_key" ON "recipe_versions"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "recipe_lines_version_id_position_key" ON "recipe_lines"("version_id", "position");

-- AddForeignKey
ALTER TABLE "inventory_item_units" ADD CONSTRAINT "inventory_item_units_tenant_id_item_id_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "inventory_items"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_tenant_id_receipt_id_fkey" FOREIGN KEY ("tenant_id", "receipt_id") REFERENCES "goods_receipts"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfer_lines" ADD CONSTRAINT "stock_transfer_lines_tenant_id_transfer_id_fkey" FOREIGN KEY ("tenant_id", "transfer_id") REFERENCES "stock_transfers"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_tenant_id_count_id_fkey" FOREIGN KEY ("tenant_id", "count_id") REFERENCES "stock_counts"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recipe_lines" ADD CONSTRAINT "recipe_lines_tenant_id_version_id_fkey" FOREIGN KEY ("tenant_id", "version_id") REFERENCES "recipe_versions"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ---------------------------------------------------------------- hand-written: keys, invariants, RLS, grants, backfill
ALTER TABLE "stock_locations" ADD CONSTRAINT "stock_locations_outlet_fkey" FOREIGN KEY ("tenant_id", "outlet_id") REFERENCES "outlets"("tenant_id", "id");
ALTER TABLE "stock_balances" ADD CONSTRAINT "stock_balances_location_fkey" FOREIGN KEY ("tenant_id", "location_id") REFERENCES "stock_locations"("tenant_id", "id");
ALTER TABLE "stock_balances" ADD CONSTRAINT "stock_balances_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "inventory_items"("tenant_id", "id");
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_location_fkey" FOREIGN KEY ("tenant_id", "location_id") REFERENCES "stock_locations"("tenant_id", "id");
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "inventory_items"("tenant_id", "id");
ALTER TABLE "stock_batches" ADD CONSTRAINT "stock_batches_location_fkey" FOREIGN KEY ("tenant_id", "location_id") REFERENCES "stock_locations"("tenant_id", "id");
ALTER TABLE "stock_batches" ADD CONSTRAINT "stock_batches_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "inventory_items"("tenant_id", "id");
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_location_fkey" FOREIGN KEY ("tenant_id", "location_id") REFERENCES "stock_locations"("tenant_id", "id");
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "inventory_items"("tenant_id", "id");
ALTER TABLE "waste_records" ADD CONSTRAINT "waste_records_location_fkey" FOREIGN KEY ("tenant_id", "location_id") REFERENCES "stock_locations"("tenant_id", "id");
ALTER TABLE "waste_records" ADD CONSTRAINT "waste_records_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "inventory_items"("tenant_id", "id");
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_from_fkey" FOREIGN KEY ("tenant_id", "from_location_id") REFERENCES "stock_locations"("tenant_id", "id");
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_to_fkey" FOREIGN KEY ("tenant_id", "to_location_id") REFERENCES "stock_locations"("tenant_id", "id");
ALTER TABLE "stock_transfer_lines" ADD CONSTRAINT "stock_transfer_lines_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "inventory_items"("tenant_id", "id");
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_location_fkey" FOREIGN KEY ("tenant_id", "location_id") REFERENCES "stock_locations"("tenant_id", "id");
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "inventory_items"("tenant_id", "id");
ALTER TABLE "reorder_rules" ADD CONSTRAINT "reorder_rules_location_fkey" FOREIGN KEY ("tenant_id", "location_id") REFERENCES "stock_locations"("tenant_id", "id");
ALTER TABLE "reorder_rules" ADD CONSTRAINT "reorder_rules_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "inventory_items"("tenant_id", "id");
ALTER TABLE "recipe_versions" ADD CONSTRAINT "recipe_versions_product_fkey" FOREIGN KEY ("tenant_id", "product_id") REFERENCES "products"("tenant_id", "id") ON DELETE CASCADE;
ALTER TABLE "recipe_versions" ADD CONSTRAINT "recipe_versions_option_fkey" FOREIGN KEY ("tenant_id", "option_id") REFERENCES "modifier_options"("tenant_id", "id") ON DELETE CASCADE;
ALTER TABLE "recipe_lines" ADD CONSTRAINT "recipe_lines_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "inventory_items"("tenant_id", "id");

-- invariants the services rely on
ALTER TABLE "stock_locations" ADD CONSTRAINT "stock_locations_kind" CHECK ((kind = 'outlet') = (outlet_id IS NOT NULL));
ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_cost" CHECK (standard_cost >= 0);
ALTER TABLE "inventory_item_units" ADD CONSTRAINT "inventory_item_units_factor" CHECK (factor > 0);
ALTER TABLE "stock_balances" ADD CONSTRAINT "stock_balances_cost" CHECK (avg_cost >= 0);
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_sign" CHECK (
  CASE kind
    WHEN 'opening' THEN qty > 0 WHEN 'receipt' THEN qty > 0 WHEN 'transfer_in' THEN qty > 0
    WHEN 'sale' THEN qty < 0 WHEN 'waste' THEN qty < 0 WHEN 'transfer_out' THEN qty < 0 WHEN 'purchase_return' THEN qty < 0
    ELSE qty <> 0
  END AND unit_cost >= 0);
ALTER TABLE "stock_batches" ADD CONSTRAINT "stock_batches_qty" CHECK (qty_received > 0 AND qty_remaining >= 0 AND qty_remaining <= qty_received AND unit_cost >= 0);
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_kind" CHECK (kind IN ('receipt', 'opening') AND total >= 0);
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_qty" CHECK (qty > 0 AND unit_qty > 0 AND unit_cost >= 0 AND value >= 0);
ALTER TABLE "waste_records" ADD CONSTRAINT "waste_records_qty" CHECK (qty > 0 AND value >= 0 AND source_type IN ('manual', 'order', 'transfer'));
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_route" CHECK (from_location_id <> to_location_id);
ALTER TABLE "stock_transfer_lines" ADD CONSTRAINT "stock_transfer_lines_qty" CHECK (qty_requested > 0 AND (qty_sent IS NULL OR qty_sent >= 0) AND (qty_received IS NULL OR qty_received >= 0));
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_qty" CHECK (counted_qty IS NULL OR counted_qty >= 0);
ALTER TABLE "reorder_rules" ADD CONSTRAINT "reorder_rules_levels" CHECK (reorder_point >= 0 AND par_level >= reorder_point);
ALTER TABLE "recipe_versions" ADD CONSTRAINT "recipe_versions_owner" CHECK ((product_id IS NULL) <> (option_id IS NULL) AND version >= 1);
ALTER TABLE "recipe_lines" ADD CONSTRAINT "recipe_lines_qty" CHECK (qty > 0 AND jsonb_typeof(conditions) = 'array');
CREATE UNIQUE INDEX "recipe_versions_product_version" ON "recipe_versions" ("product_id", "version") WHERE product_id IS NOT NULL;
CREATE UNIQUE INDEX "recipe_versions_option_version" ON "recipe_versions" ("option_id", "version") WHERE option_id IS NOT NULL;
-- one open stock take per location; a resubmitted waste form (same client ref) is recorded once
CREATE UNIQUE INDEX "stock_counts_one_open" ON "stock_counts" ("location_id") WHERE status = 'open';
CREATE UNIQUE INDEX "waste_records_client_ref" ON "waste_records" ("tenant_id", "client_ref", "item_id") WHERE client_ref IS NOT NULL;
-- the cashier's "expiring soon" list and FEFO picking
CREATE INDEX "stock_batches_open" ON "stock_batches" ("location_id", "item_id", "expires_on" NULLS LAST, "received_at") WHERE qty_remaining > 0;
-- items still waiting to take their ingredients (reserved stock)
CREATE INDEX "order_items_unconsumed" ON "order_items" ("order_id") WHERE consumed_at IS NULL AND recipe IS NOT NULL AND status <> 'cancelled';

-- every outlet keeps stock in its own location, created with the outlet
CREATE FUNCTION outlet_stock_location() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO stock_locations (tenant_id, outlet_id, name, kind, updated_at) VALUES (NEW.tenant_id, NEW.id, NEW.name, 'outlet', now())
  ON CONFLICT (outlet_id) DO NOTHING;
  RETURN NEW;
END $$;
CREATE TRIGGER outlets_stock_location AFTER INSERT ON "outlets" FOR EACH ROW EXECUTE FUNCTION outlet_stock_location();

-- existing outlets (outlets has FORCE RLS: lift it for this transaction to see every tenant's rows)
ALTER TABLE "outlets" NO FORCE ROW LEVEL SECURITY;
INSERT INTO stock_locations (tenant_id, outlet_id, name, kind, updated_at) SELECT tenant_id, id, name, 'outlet', now() FROM outlets ON CONFLICT (outlet_id) DO NOTHING;
ALTER TABLE "outlets" FORCE ROW LEVEL SECURITY;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['stock_locations','inventory_items','inventory_item_units','stock_balances','stock_movements','stock_batches','goods_receipts','goods_receipt_lines','waste_records','stock_transfers','stock_transfer_lines','stock_counts','stock_count_lines','reorder_rules','recipe_versions','recipe_lines']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant())', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON "stock_locations", "inventory_items", "stock_balances", "stock_batches", "goods_receipts", "waste_records", "stock_transfers", "stock_transfer_lines", "stock_counts", "stock_count_lines", "reorder_rules" TO tos_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "inventory_item_units" TO tos_app;
GRANT DELETE ON "reorder_rules" TO tos_app;
-- documents that are final once written: the ledger, receipts and recipe versions are never edited
GRANT SELECT, INSERT ON "stock_movements", "goods_receipt_lines", "recipe_versions", "recipe_lines" TO tos_app;
GRANT USAGE ON SEQUENCE "stock_movements_id_seq" TO tos_app;
-- new outlets are created by tenant provisioning (tos_system) as well
GRANT SELECT, INSERT ON "stock_locations" TO tos_system;

-- Phase 4 permissions for system roles of existing tenants (roles has FORCE RLS: lift it for this transaction).
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
UPDATE "roles" SET permissions = ARRAY(SELECT DISTINCT unnest(permissions || ARRAY['inventory.read','inventory.manage','inventory.receive','inventory.adjust','inventory.count','inventory.transfer','inventory.approve','recipes.manage']))
  WHERE key IN ('owner', 'outlet_manager') AND is_system;
UPDATE "roles" SET permissions = ARRAY(SELECT DISTINCT unnest(permissions || ARRAY['inventory.read','inventory.receive','inventory.adjust','inventory.count','inventory.transfer']))
  WHERE key = 'inventory_staff' AND is_system;
UPDATE "roles" SET permissions = ARRAY(SELECT DISTINCT unnest(permissions || ARRAY['inventory.read']))
  WHERE key IN ('finance_staff', 'auditor') AND is_system;
ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
