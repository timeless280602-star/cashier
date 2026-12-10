-- CreateEnum
CREATE TYPE "ItemStatus" AS ENUM ('pending', 'preparing', 'ready', 'cancelled');

-- CreateEnum
CREATE TYPE "ReservationStatus" AS ENUM ('booked', 'seated', 'completed', 'cancelled', 'no_show');

-- AlterTable
ALTER TABLE "devices" ADD COLUMN     "station_id" UUID;

-- AlterTable
ALTER TABLE "order_items" ADD COLUMN     "ready_at" TIMESTAMPTZ(3),
ADD COLUMN     "started_at" TIMESTAMPTZ(3),
ADD COLUMN     "station_id" UUID,
ADD COLUMN     "status" "ItemStatus" NOT NULL DEFAULT 'pending';

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "completed_at" TIMESTAMPTZ(3),
ADD COLUMN     "table_id" UUID,
ADD COLUMN     "table_session_id" UUID;

-- CreateTable
CREATE TABLE "stations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "outlet_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "status" "CatalogStatus" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "stations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "station_categories" (
    "tenant_id" UUID NOT NULL,
    "outlet_id" UUID NOT NULL,
    "station_id" UUID NOT NULL,
    "category_id" UUID NOT NULL,

    CONSTRAINT "station_categories_pkey" PRIMARY KEY ("station_id","category_id")
);

-- CreateTable
CREATE TABLE "dining_areas" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "outlet_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "dining_areas_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dining_tables" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "outlet_id" UUID NOT NULL,
    "area_id" UUID NOT NULL,
    "label" TEXT NOT NULL,
    "seats" INTEGER NOT NULL DEFAULT 4,
    "shape" TEXT NOT NULL DEFAULT 'square',
    "x" INTEGER NOT NULL DEFAULT 0,
    "y" INTEGER NOT NULL DEFAULT 0,
    "w" INTEGER NOT NULL DEFAULT 2,
    "h" INTEGER NOT NULL DEFAULT 2,
    "status" "CatalogStatus" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "dining_tables_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "table_sessions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "outlet_id" UUID NOT NULL,
    "table_id" UUID NOT NULL,
    "guest_count" INTEGER NOT NULL DEFAULT 1,
    "note" TEXT,
    "opened_by" UUID NOT NULL,
    "opened_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMPTZ(3),
    "closed_by" UUID,
    "merged_into" UUID,

    CONSTRAINT "table_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reservations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "outlet_id" UUID NOT NULL,
    "table_id" UUID,
    "customer_name" TEXT NOT NULL,
    "phone" TEXT,
    "party_size" INTEGER NOT NULL,
    "starts_at" TIMESTAMPTZ(3) NOT NULL,
    "ends_at" TIMESTAMPTZ(3) NOT NULL,
    "status" "ReservationStatus" NOT NULL DEFAULT 'booked',
    "note" TEXT,
    "session_id" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "reservations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "stations_tenant_id_id_key" ON "stations"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "stations_outlet_id_name_key" ON "stations"("outlet_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "station_categories_outlet_id_category_id_key" ON "station_categories"("outlet_id", "category_id");

-- CreateIndex
CREATE UNIQUE INDEX "dining_areas_tenant_id_id_key" ON "dining_areas"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "dining_areas_outlet_id_name_key" ON "dining_areas"("outlet_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "dining_tables_tenant_id_id_key" ON "dining_tables"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "dining_tables_outlet_id_label_key" ON "dining_tables"("outlet_id", "label");

-- CreateIndex
CREATE INDEX "table_sessions_outlet_id_closed_at_idx" ON "table_sessions"("outlet_id", "closed_at");

-- CreateIndex
CREATE UNIQUE INDEX "table_sessions_tenant_id_id_key" ON "table_sessions"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "reservations_outlet_id_starts_at_idx" ON "reservations"("outlet_id", "starts_at");

-- CreateIndex
CREATE UNIQUE INDEX "reservations_tenant_id_id_key" ON "reservations"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "order_items_station_id_status_idx" ON "order_items"("station_id", "status");

-- CreateIndex
CREATE INDEX "orders_table_session_id_idx" ON "orders"("table_session_id");

-- AddForeignKey
ALTER TABLE "stations" ADD CONSTRAINT "stations_tenant_id_outlet_id_fkey" FOREIGN KEY ("tenant_id", "outlet_id") REFERENCES "outlets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "station_categories" ADD CONSTRAINT "station_categories_tenant_id_station_id_fkey" FOREIGN KEY ("tenant_id", "station_id") REFERENCES "stations"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dining_areas" ADD CONSTRAINT "dining_areas_tenant_id_outlet_id_fkey" FOREIGN KEY ("tenant_id", "outlet_id") REFERENCES "outlets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dining_tables" ADD CONSTRAINT "dining_tables_tenant_id_outlet_id_fkey" FOREIGN KEY ("tenant_id", "outlet_id") REFERENCES "outlets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dining_tables" ADD CONSTRAINT "dining_tables_tenant_id_area_id_fkey" FOREIGN KEY ("tenant_id", "area_id") REFERENCES "dining_areas"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "table_sessions" ADD CONSTRAINT "table_sessions_tenant_id_table_id_fkey" FOREIGN KEY ("tenant_id", "table_id") REFERENCES "dining_tables"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ================================================================ hand-written: Phase 3 invariants, RLS, grants
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- composite (tenant_id, id) foreign keys Prisma cannot express on optional relations
ALTER TABLE "station_categories" ADD CONSTRAINT "station_categories_category_fkey" FOREIGN KEY ("tenant_id", "category_id") REFERENCES "categories"("tenant_id", "id") ON DELETE CASCADE;
ALTER TABLE "station_categories" ADD CONSTRAINT "station_categories_outlet_fkey" FOREIGN KEY ("tenant_id", "outlet_id") REFERENCES "outlets"("tenant_id", "id");
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_station_fkey" FOREIGN KEY ("tenant_id", "station_id") REFERENCES "stations"("tenant_id", "id");
ALTER TABLE "devices" ADD CONSTRAINT "devices_station_fkey" FOREIGN KEY ("tenant_id", "station_id") REFERENCES "stations"("tenant_id", "id") ON DELETE SET NULL ("station_id");
ALTER TABLE "orders" ADD CONSTRAINT "orders_table_fkey" FOREIGN KEY ("tenant_id", "table_id") REFERENCES "dining_tables"("tenant_id", "id");
ALTER TABLE "orders" ADD CONSTRAINT "orders_table_session_fkey" FOREIGN KEY ("tenant_id", "table_session_id") REFERENCES "table_sessions"("tenant_id", "id");
ALTER TABLE "table_sessions" ADD CONSTRAINT "table_sessions_outlet_fkey" FOREIGN KEY ("tenant_id", "outlet_id") REFERENCES "outlets"("tenant_id", "id");
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_outlet_fkey" FOREIGN KEY ("tenant_id", "outlet_id") REFERENCES "outlets"("tenant_id", "id");
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_table_fkey" FOREIGN KEY ("tenant_id", "table_id") REFERENCES "dining_tables"("tenant_id", "id");
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_session_fkey" FOREIGN KEY ("tenant_id", "session_id") REFERENCES "table_sessions"("tenant_id", "id");

-- one open session per table: the database decides the race between two devices
CREATE UNIQUE INDEX "table_sessions_one_open" ON "table_sessions" ("table_id") WHERE closed_at IS NULL;
-- one default station per outlet
CREATE UNIQUE INDEX "stations_one_default" ON "stations" ("outlet_id") WHERE is_default AND status = 'active';
-- a table cannot be booked twice for overlapping times
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_no_overlap"
  EXCLUDE USING gist ("table_id" WITH =, tstzrange("starts_at", "ends_at") WITH &&)
  WHERE ("table_id" IS NOT NULL AND "status" IN ('booked', 'seated'));

ALTER TABLE "stations" ADD CONSTRAINT "stations_kind" CHECK (kind IN ('kitchen', 'bar', 'pastry', 'other'));
ALTER TABLE "dining_tables" ADD CONSTRAINT "dining_tables_geometry" CHECK (seats BETWEEN 1 AND 50 AND shape IN ('square', 'round', 'rect') AND x BETWEEN 0 AND 200 AND y BETWEEN 0 AND 200 AND w BETWEEN 1 AND 20 AND h BETWEEN 1 AND 20);
ALTER TABLE "table_sessions" ADD CONSTRAINT "table_sessions_guests" CHECK (guest_count BETWEEN 1 AND 200 AND (closed_at IS NULL OR closed_at >= opened_at));
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_valid" CHECK (party_size BETWEEN 1 AND 200 AND ends_at > starts_at);
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_kitchen_times" CHECK ((ready_at IS NULL OR status IN ('ready', 'cancelled')) AND (started_at IS NULL OR status <> 'pending'));

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['stations','station_categories','dining_areas','dining_tables','table_sessions','reservations']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant())', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON "stations", "dining_areas", "dining_tables", "reservations", "table_sessions" TO tos_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "station_categories" TO tos_app;
-- Phase 3 moves items between orders when splitting/merging unpaid bills
GRANT UPDATE, DELETE ON "order_items" TO tos_app;
GRANT DELETE ON "dining_areas" TO tos_app;
