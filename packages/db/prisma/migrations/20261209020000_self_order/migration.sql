-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "customer_phone" TEXT,
ADD COLUMN     "expires_at" TIMESTAMPTZ(3),
ADD COLUMN     "self_order_point_id" UUID,
ADD COLUMN     "track_token" TEXT,
ALTER COLUMN "created_by" DROP NOT NULL;

-- AlterTable
ALTER TABLE "outlet_sales_settings" ADD COLUMN     "self_order_enabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "self_order_expiry_min" INTEGER NOT NULL DEFAULT 15,
ADD COLUMN     "self_order_takeaway" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "self_order_points" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "outlet_id" UUID NOT NULL,
    "table_id" UUID,
    "token" TEXT NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(3),

    CONSTRAINT "self_order_points_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "self_order_points_token_key" ON "self_order_points"("token");

-- CreateIndex
CREATE INDEX "self_order_points_outlet_id_idx" ON "self_order_points"("outlet_id");

-- CreateIndex
CREATE UNIQUE INDEX "self_order_points_tenant_id_id_key" ON "self_order_points"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "orders_track_token_key" ON "orders"("track_token");

-- CreateIndex
CREATE INDEX "orders_expires_at_idx" ON "orders"("expires_at");


-- ---------------------------------------------------------------- hand-written: keys, invariants, RLS, grants
ALTER TABLE "self_order_points" ADD CONSTRAINT "self_order_points_outlet_fkey" FOREIGN KEY ("tenant_id", "outlet_id") REFERENCES "outlets"("tenant_id", "id");
ALTER TABLE "self_order_points" ADD CONSTRAINT "self_order_points_table_fkey" FOREIGN KEY ("tenant_id", "table_id") REFERENCES "dining_tables"("tenant_id", "id");
ALTER TABLE "orders" ADD CONSTRAINT "orders_self_order_point_fkey" FOREIGN KEY ("tenant_id", "self_order_point_id") REFERENCES "self_order_points"("tenant_id", "id");

-- one live code per table, and one live counter code per outlet
CREATE UNIQUE INDEX "self_order_points_one_per_table" ON "self_order_points" ("table_id") WHERE revoked_at IS NULL AND table_id IS NOT NULL;
CREATE UNIQUE INDEX "self_order_points_one_counter" ON "self_order_points" ("outlet_id") WHERE revoked_at IS NULL AND table_id IS NULL;
ALTER TABLE "self_order_points" ADD CONSTRAINT "self_order_points_token_len" CHECK (length(token) >= 20);

-- staff orders always have an author; only customer self-orders carry a tracking secret and an expiry
ALTER TABLE "orders" ADD CONSTRAINT "orders_author" CHECK (created_by IS NOT NULL OR channel = 'self_order');
ALTER TABLE "orders" ADD CONSTRAINT "orders_self_order_fields" CHECK (channel = 'self_order' OR (track_token IS NULL AND expires_at IS NULL));
ALTER TABLE "outlet_sales_settings" ADD CONSTRAINT "outlet_sales_settings_self_order_expiry" CHECK (self_order_expiry_min BETWEEN 5 AND 240);

-- the POS queue of unpaid self-orders
CREATE INDEX "orders_self_order_queue" ON "orders" ("outlet_id", "created_at") WHERE channel = 'self_order' AND payment_status = 'unpaid' AND cancelled_at IS NULL;

ALTER TABLE "self_order_points" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "self_order_points" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "self_order_points" USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

GRANT SELECT, INSERT, UPDATE ON "self_order_points" TO tos_app;
-- public QR links are resolved before any tenant is known
GRANT SELECT ON "self_order_points" TO tos_system;
