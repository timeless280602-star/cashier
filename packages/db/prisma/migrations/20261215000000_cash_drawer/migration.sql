-- Phase 8: the till's cash drawer. A drawer session is optional (selling never waits for one): when a cashier
-- opens it with a float, the drawer's expected cash follows cash payments and refunds taken at that till, plus
-- cash put in or taken out; closing with a count records the difference in the journal.
CREATE TYPE "CashSessionStatus" AS ENUM ('open', 'closed');

CREATE TABLE "cash_sessions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "outlet_id" UUID NOT NULL,
    "device_id" UUID NOT NULL,
    "status" "CashSessionStatus" NOT NULL DEFAULT 'open',
    "opening_float" BIGINT NOT NULL,
    "opened_by" UUID NOT NULL,
    "opened_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expected_cash" BIGINT,
    "counted_cash" BIGINT,
    "variance" BIGINT,
    "closed_by" UUID,
    "closed_at" TIMESTAMPTZ(3),
    "close_note" TEXT,
    "journal_id" UUID,
    CONSTRAINT "cash_sessions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "cash_sessions_float_check" CHECK ("opening_float" >= 0),
    CONSTRAINT "cash_sessions_close_check" CHECK (
      ("status" = 'open' AND "closed_at" IS NULL AND "closed_by" IS NULL AND "counted_cash" IS NULL AND "expected_cash" IS NULL AND "variance" IS NULL)
      OR ("status" = 'closed' AND "closed_at" IS NOT NULL AND "closed_by" IS NOT NULL AND "counted_cash" >= 0 AND "expected_cash" IS NOT NULL
          AND "variance" = "counted_cash" - "expected_cash"))
);
CREATE UNIQUE INDEX "cash_sessions_tenant_id_id_key" ON "cash_sessions" ("tenant_id", "id");
-- one open drawer per till
CREATE UNIQUE INDEX "cash_sessions_one_open" ON "cash_sessions" ("device_id") WHERE "status" = 'open';
CREATE INDEX "cash_sessions_tenant_outlet_opened_idx" ON "cash_sessions" ("tenant_id", "outlet_id", "opened_at");
ALTER TABLE "cash_sessions" ADD CONSTRAINT "cash_sessions_tenant_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id");
ALTER TABLE "cash_sessions" ADD CONSTRAINT "cash_sessions_outlet_fkey" FOREIGN KEY ("tenant_id", "outlet_id") REFERENCES "outlets"("tenant_id", "id");
ALTER TABLE "cash_sessions" ADD CONSTRAINT "cash_sessions_device_fkey" FOREIGN KEY ("tenant_id", "device_id") REFERENCES "devices"("tenant_id", "id");

-- cash in or out of the drawer outside a sale. float_in: change added; drop: taken to the safe or bank;
-- expense: paid from the drawer (journal: other expense); no_sale: drawer opened without money moving.
CREATE TYPE "CashMovementKind" AS ENUM ('float_in', 'drop', 'expense', 'no_sale');
CREATE TABLE "cash_movements" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "session_id" UUID,
    "outlet_id" UUID NOT NULL,
    "device_id" UUID NOT NULL,
    "kind" "CashMovementKind" NOT NULL,
    "amount" BIGINT NOT NULL,
    "reason" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "created_by" UUID NOT NULL,
    "approved_by" UUID,
    "journal_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "cash_movements_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "cash_movements_amount_check" CHECK (("kind" = 'no_sale' AND "amount" = 0) OR ("kind" <> 'no_sale' AND "amount" > 0)),
    CONSTRAINT "cash_movements_reason_check" CHECK (length(trim("reason")) >= 3)
);
CREATE UNIQUE INDEX "cash_movements_tenant_id_idempotency_key_key" ON "cash_movements" ("tenant_id", "idempotency_key");
CREATE INDEX "cash_movements_session_idx" ON "cash_movements" ("session_id");
CREATE INDEX "cash_movements_tenant_device_created_idx" ON "cash_movements" ("tenant_id", "device_id", "created_at");
ALTER TABLE "cash_movements" ADD CONSTRAINT "cash_movements_tenant_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id");
ALTER TABLE "cash_movements" ADD CONSTRAINT "cash_movements_session_fkey" FOREIGN KEY ("tenant_id", "session_id") REFERENCES "cash_sessions"("tenant_id", "id");

-- a closed session and the movements are history: never changed, never deleted
CREATE FUNCTION cash_sessions_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'closed' THEN
    RAISE EXCEPTION 'cash session % is closed', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.opening_float <> OLD.opening_float OR NEW.opened_at <> OLD.opened_at OR NEW.device_id <> OLD.device_id THEN
    RAISE EXCEPTION 'cash session opening cannot change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cash_sessions_guard BEFORE UPDATE ON "cash_sessions" FOR EACH ROW EXECUTE FUNCTION cash_sessions_guard();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['cash_sessions','cash_movements']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant())', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON "cash_sessions" TO tos_app;
GRANT SELECT, INSERT ON "cash_movements" TO tos_app;

-- Phase 8 permissions for system roles of existing tenants (roles has FORCE RLS: lift it for this transaction).
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
UPDATE "roles" SET permissions = ARRAY(SELECT DISTINCT unnest(permissions || ARRAY['pos.drawer','cash.manage']))
  WHERE key IN ('owner', 'outlet_manager') AND is_system;
UPDATE "roles" SET permissions = ARRAY(SELECT DISTINCT unnest(permissions || ARRAY['pos.drawer']))
  WHERE key = 'cashier' AND is_system;
UPDATE "roles" SET permissions = ARRAY(SELECT DISTINCT unnest(permissions || ARRAY['cash.manage']))
  WHERE key = 'finance_staff' AND is_system;
ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
