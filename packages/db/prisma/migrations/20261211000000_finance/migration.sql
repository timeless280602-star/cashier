-- CreateEnum
CREATE TYPE "PurchaseOrderStatus" AS ENUM ('draft', 'submitted', 'approved', 'partially_received', 'received', 'closed', 'cancelled');

-- CreateEnum
CREATE TYPE "PurchasePayment" AS ENUM ('cash', 'bank', 'payable');

-- CreateEnum
CREATE TYPE "SupplierBillStatus" AS ENUM ('open', 'partially_paid', 'paid', 'void');

-- CreateEnum
CREATE TYPE "AccountType" AS ENUM ('asset', 'liability', 'equity', 'revenue', 'cogs', 'expense', 'other_income', 'other_expense');

-- CreateEnum
CREATE TYPE "ReturnSettlement" AS ENUM ('credit', 'cash', 'bank');

-- AlterTable
ALTER TABLE "goods_receipt_lines" ADD COLUMN     "po_line_id" UUID;

-- AlterTable
ALTER TABLE "goods_receipts" ADD COLUMN     "due_on" DATE,
ADD COLUMN     "pay_account_id" UUID,
ADD COLUMN     "payment" "PurchasePayment" NOT NULL DEFAULT 'cash',
ADD COLUMN     "purchase_order_id" UUID,
ADD COLUMN     "supplier_id" UUID;

-- CreateTable
CREATE TABLE "doc_counters" (
    "tenant_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "last_no" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "doc_counters_pkey" PRIMARY KEY ("tenant_id","kind")
);

-- CreateTable
CREATE TABLE "suppliers" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "contact_name" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "address" TEXT,
    "payment_terms_days" INTEGER NOT NULL DEFAULT 0,
    "tax_id" TEXT,
    "bank_account" TEXT,
    "note" TEXT,
    "status" "CatalogStatus" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "suppliers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_items" (
    "tenant_id" UUID NOT NULL,
    "supplier_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "supplier_sku" TEXT,
    "unit_name" TEXT NOT NULL,
    "unit_factor" DECIMAL(18,3) NOT NULL,
    "last_price" BIGINT,
    "last_price_at" TIMESTAMPTZ(3),
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "supplier_items_pkey" PRIMARY KEY ("supplier_id","item_id")
);

-- CreateTable
CREATE TABLE "purchase_orders" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "supplier_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "status" "PurchaseOrderStatus" NOT NULL DEFAULT 'draft',
    "expected_on" DATE,
    "note" TEXT,
    "total" BIGINT NOT NULL DEFAULT 0,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submitted_by" UUID,
    "submitted_at" TIMESTAMPTZ(3),
    "approved_by" UUID,
    "approved_at" TIMESTAMPTZ(3),
    "closed_by" UUID,
    "closed_at" TIMESTAMPTZ(3),
    "close_reason" TEXT,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "purchase_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_order_lines" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "purchase_order_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "item_id" UUID NOT NULL,
    "unit_name" TEXT NOT NULL,
    "unit_factor" DECIMAL(18,3) NOT NULL,
    "unit_qty" DECIMAL(18,3) NOT NULL,
    "unit_price" BIGINT NOT NULL,
    "value" BIGINT NOT NULL,
    "received_qty" DECIMAL(18,3) NOT NULL DEFAULT 0,

    CONSTRAINT "purchase_order_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_bills" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "supplier_id" UUID NOT NULL,
    "source_type" TEXT NOT NULL,
    "source_id" UUID NOT NULL,
    "reference" TEXT,
    "issued_on" DATE NOT NULL,
    "due_on" DATE NOT NULL,
    "total" BIGINT NOT NULL,
    "paid" BIGINT NOT NULL DEFAULT 0,
    "credited" BIGINT NOT NULL DEFAULT 0,
    "status" "SupplierBillStatus" NOT NULL DEFAULT 'open',
    "note" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "supplier_bills_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_payments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "client_ref" UUID NOT NULL,
    "bill_id" UUID NOT NULL,
    "supplier_id" UUID NOT NULL,
    "paid_on" DATE NOT NULL,
    "amount" BIGINT NOT NULL,
    "account_id" UUID NOT NULL,
    "reference" TEXT,
    "note" TEXT,
    "journal_id" UUID NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_returns" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "client_ref" UUID NOT NULL,
    "supplier_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "receipt_id" UUID,
    "bill_id" UUID,
    "settlement" "ReturnSettlement" NOT NULL,
    "account_id" UUID,
    "total" BIGINT NOT NULL,
    "stock_value" BIGINT NOT NULL DEFAULT 0,
    "reason" TEXT NOT NULL,
    "note" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "purchase_returns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_return_lines" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "return_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "item_id" UUID NOT NULL,
    "unit_name" TEXT NOT NULL,
    "unit_qty" DECIMAL(18,3) NOT NULL,
    "qty" DECIMAL(18,3) NOT NULL,
    "unit_price" BIGINT NOT NULL,
    "value" BIGINT NOT NULL,

    CONSTRAINT "purchase_return_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "AccountType" NOT NULL,
    "system_key" TEXT,
    "is_cash" BOOLEAN NOT NULL DEFAULT false,
    "description" TEXT,
    "status" "CatalogStatus" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "journal_entries" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "entry_date" DATE NOT NULL,
    "original_date" DATE,
    "description" TEXT NOT NULL,
    "source_type" TEXT NOT NULL,
    "source_key" TEXT NOT NULL,
    "source_id" TEXT,
    "reversal_of" UUID,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "journal_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "journal_lines" (
    "id" BIGSERIAL NOT NULL,
    "tenant_id" UUID NOT NULL,
    "entry_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "account_id" UUID NOT NULL,
    "outlet_id" UUID,
    "debit" BIGINT NOT NULL DEFAULT 0,
    "credit" BIGINT NOT NULL DEFAULT 0,
    "memo" TEXT,

    CONSTRAINT "journal_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "expenses" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "client_ref" UUID NOT NULL,
    "outlet_id" UUID,
    "account_id" UUID NOT NULL,
    "spent_on" DATE NOT NULL,
    "amount" BIGINT NOT NULL,
    "description" TEXT NOT NULL,
    "payment" "PurchasePayment" NOT NULL,
    "pay_account_id" UUID,
    "supplier_id" UUID,
    "due_on" DATE,
    "reference" TEXT,
    "journal_id" UUID NOT NULL,
    "voided_at" TIMESTAMPTZ(3),
    "voided_by" UUID,
    "void_reason" TEXT,
    "void_journal_id" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "expenses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "finance_settings" (
    "tenant_id" UUID NOT NULL,
    "closed_through" DATE,
    "closed_by" UUID,
    "closed_at" TIMESTAMPTZ(3),
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "finance_settings_pkey" PRIMARY KEY ("tenant_id")
);

-- CreateTable
CREATE TABLE "finance_queue" (
    "id" BIGSERIAL NOT NULL,
    "tenant_id" UUID NOT NULL,
    "source_type" TEXT NOT NULL,
    "source_key" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "next_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "finance_queue_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "suppliers_tenant_id_name_idx" ON "suppliers"("tenant_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "suppliers_tenant_id_id_key" ON "suppliers"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "supplier_items_tenant_id_item_id_idx" ON "supplier_items"("tenant_id", "item_id");

-- CreateIndex
CREATE INDEX "purchase_orders_tenant_id_status_idx" ON "purchase_orders"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "purchase_orders_tenant_id_supplier_id_idx" ON "purchase_orders"("tenant_id", "supplier_id");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_orders_tenant_id_id_key" ON "purchase_orders"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_orders_tenant_id_number_key" ON "purchase_orders"("tenant_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_order_lines_purchase_order_id_position_key" ON "purchase_order_lines"("purchase_order_id", "position");

-- CreateIndex
CREATE INDEX "supplier_bills_tenant_id_status_due_on_idx" ON "supplier_bills"("tenant_id", "status", "due_on");

-- CreateIndex
CREATE INDEX "supplier_bills_tenant_id_supplier_id_idx" ON "supplier_bills"("tenant_id", "supplier_id");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_bills_tenant_id_id_key" ON "supplier_bills"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_bills_tenant_id_number_key" ON "supplier_bills"("tenant_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_bills_tenant_id_source_type_source_id_key" ON "supplier_bills"("tenant_id", "source_type", "source_id");

-- CreateIndex
CREATE INDEX "supplier_payments_bill_id_idx" ON "supplier_payments"("bill_id");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_payments_tenant_id_id_key" ON "supplier_payments"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_payments_tenant_id_number_key" ON "supplier_payments"("tenant_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_payments_tenant_id_client_ref_key" ON "supplier_payments"("tenant_id", "client_ref");

-- CreateIndex
CREATE INDEX "purchase_returns_tenant_id_created_at_idx" ON "purchase_returns"("tenant_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "purchase_returns_tenant_id_id_key" ON "purchase_returns"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_returns_tenant_id_number_key" ON "purchase_returns"("tenant_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_returns_tenant_id_client_ref_key" ON "purchase_returns"("tenant_id", "client_ref");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_return_lines_return_id_position_key" ON "purchase_return_lines"("return_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "accounts_tenant_id_id_key" ON "accounts"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "accounts_tenant_id_code_key" ON "accounts"("tenant_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "accounts_tenant_id_system_key_key" ON "accounts"("tenant_id", "system_key");

-- CreateIndex
CREATE UNIQUE INDEX "journal_entries_reversal_of_key" ON "journal_entries"("reversal_of");

-- CreateIndex
CREATE INDEX "journal_entries_tenant_id_entry_date_idx" ON "journal_entries"("tenant_id", "entry_date");

-- CreateIndex
CREATE UNIQUE INDEX "journal_entries_tenant_id_id_key" ON "journal_entries"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "journal_entries_tenant_id_number_key" ON "journal_entries"("tenant_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "journal_entries_tenant_id_source_type_source_key_key" ON "journal_entries"("tenant_id", "source_type", "source_key");

-- CreateIndex
CREATE INDEX "journal_lines_tenant_id_account_id_idx" ON "journal_lines"("tenant_id", "account_id");

-- CreateIndex
CREATE UNIQUE INDEX "journal_lines_entry_id_position_key" ON "journal_lines"("entry_id", "position");

-- CreateIndex
CREATE INDEX "expenses_tenant_id_spent_on_idx" ON "expenses"("tenant_id", "spent_on" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "expenses_tenant_id_id_key" ON "expenses"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "expenses_tenant_id_number_key" ON "expenses"("tenant_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "expenses_tenant_id_client_ref_key" ON "expenses"("tenant_id", "client_ref");

-- CreateIndex
CREATE INDEX "finance_queue_tenant_id_next_at_id_idx" ON "finance_queue"("tenant_id", "next_at", "id");

-- CreateIndex
CREATE UNIQUE INDEX "finance_queue_tenant_id_source_type_source_key_key" ON "finance_queue"("tenant_id", "source_type", "source_key");

-- AddForeignKey
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_tenant_id_purchase_order_id_fkey" FOREIGN KEY ("tenant_id", "purchase_order_id") REFERENCES "purchase_orders"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_return_lines" ADD CONSTRAINT "purchase_return_lines_tenant_id_return_id_fkey" FOREIGN KEY ("tenant_id", "return_id") REFERENCES "purchase_returns"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_tenant_id_entry_id_fkey" FOREIGN KEY ("tenant_id", "entry_id") REFERENCES "journal_entries"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------------------------------------------------------------- hand-written: keys, invariants, journal rules, RLS, grants, backfill
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_supplier_fkey" FOREIGN KEY ("tenant_id", "supplier_id") REFERENCES "suppliers"("tenant_id", "id");
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_po_fkey" FOREIGN KEY ("tenant_id", "purchase_order_id") REFERENCES "purchase_orders"("tenant_id", "id");
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_pay_account_fkey" FOREIGN KEY ("tenant_id", "pay_account_id") REFERENCES "accounts"("tenant_id", "id");
ALTER TABLE "supplier_items" ADD CONSTRAINT "supplier_items_supplier_fkey" FOREIGN KEY ("tenant_id", "supplier_id") REFERENCES "suppliers"("tenant_id", "id") ON DELETE CASCADE;
ALTER TABLE "supplier_items" ADD CONSTRAINT "supplier_items_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "inventory_items"("tenant_id", "id");
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_supplier_fkey" FOREIGN KEY ("tenant_id", "supplier_id") REFERENCES "suppliers"("tenant_id", "id");
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_location_fkey" FOREIGN KEY ("tenant_id", "location_id") REFERENCES "stock_locations"("tenant_id", "id");
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "inventory_items"("tenant_id", "id");
ALTER TABLE "supplier_bills" ADD CONSTRAINT "supplier_bills_supplier_fkey" FOREIGN KEY ("tenant_id", "supplier_id") REFERENCES "suppliers"("tenant_id", "id");
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_bill_fkey" FOREIGN KEY ("tenant_id", "bill_id") REFERENCES "supplier_bills"("tenant_id", "id");
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_supplier_fkey" FOREIGN KEY ("tenant_id", "supplier_id") REFERENCES "suppliers"("tenant_id", "id");
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_account_fkey" FOREIGN KEY ("tenant_id", "account_id") REFERENCES "accounts"("tenant_id", "id");
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_journal_fkey" FOREIGN KEY ("tenant_id", "journal_id") REFERENCES "journal_entries"("tenant_id", "id");
ALTER TABLE "purchase_returns" ADD CONSTRAINT "purchase_returns_supplier_fkey" FOREIGN KEY ("tenant_id", "supplier_id") REFERENCES "suppliers"("tenant_id", "id");
ALTER TABLE "purchase_returns" ADD CONSTRAINT "purchase_returns_location_fkey" FOREIGN KEY ("tenant_id", "location_id") REFERENCES "stock_locations"("tenant_id", "id");
ALTER TABLE "purchase_returns" ADD CONSTRAINT "purchase_returns_receipt_fkey" FOREIGN KEY ("tenant_id", "receipt_id") REFERENCES "goods_receipts"("tenant_id", "id");
ALTER TABLE "purchase_returns" ADD CONSTRAINT "purchase_returns_bill_fkey" FOREIGN KEY ("tenant_id", "bill_id") REFERENCES "supplier_bills"("tenant_id", "id");
ALTER TABLE "purchase_returns" ADD CONSTRAINT "purchase_returns_account_fkey" FOREIGN KEY ("tenant_id", "account_id") REFERENCES "accounts"("tenant_id", "id");
ALTER TABLE "purchase_return_lines" ADD CONSTRAINT "purchase_return_lines_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "inventory_items"("tenant_id", "id");
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_reversal_fkey" FOREIGN KEY ("tenant_id", "reversal_of") REFERENCES "journal_entries"("tenant_id", "id");
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_account_fkey" FOREIGN KEY ("tenant_id", "account_id") REFERENCES "accounts"("tenant_id", "id");
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_outlet_fkey" FOREIGN KEY ("tenant_id", "outlet_id") REFERENCES "outlets"("tenant_id", "id");
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_outlet_fkey" FOREIGN KEY ("tenant_id", "outlet_id") REFERENCES "outlets"("tenant_id", "id");
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_account_fkey" FOREIGN KEY ("tenant_id", "account_id") REFERENCES "accounts"("tenant_id", "id");
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_pay_account_fkey" FOREIGN KEY ("tenant_id", "pay_account_id") REFERENCES "accounts"("tenant_id", "id");
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_supplier_fkey" FOREIGN KEY ("tenant_id", "supplier_id") REFERENCES "suppliers"("tenant_id", "id");
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_journal_fkey" FOREIGN KEY ("tenant_id", "journal_id") REFERENCES "journal_entries"("tenant_id", "id");
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_void_journal_fkey" FOREIGN KEY ("tenant_id", "void_journal_id") REFERENCES "journal_entries"("tenant_id", "id");

-- invariants the services rely on
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_terms" CHECK (payment_terms_days BETWEEN 0 AND 365);
ALTER TABLE "supplier_items" ADD CONSTRAINT "supplier_items_unit" CHECK (unit_factor > 0 AND (last_price IS NULL OR last_price >= 0));
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_total" CHECK (total >= 0 AND number >= 1);
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_qty" CHECK (unit_factor > 0 AND unit_qty > 0 AND unit_price >= 0 AND value >= 0 AND received_qty >= 0 AND received_qty <= unit_qty);
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_payable" CHECK (payment <> 'payable' OR supplier_id IS NOT NULL);
ALTER TABLE "supplier_bills" ADD CONSTRAINT "supplier_bills_amounts" CHECK (total > 0 AND paid >= 0 AND credited >= 0 AND paid + credited <= total AND source_type IN ('receipt', 'expense') AND due_on >= issued_on);
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_amount" CHECK (amount > 0);
ALTER TABLE "purchase_returns" ADD CONSTRAINT "purchase_returns_amounts" CHECK (total >= 0 AND stock_value >= 0 AND (settlement = 'credit') = (bill_id IS NOT NULL) AND (settlement = 'credit' OR account_id IS NOT NULL));
ALTER TABLE "purchase_return_lines" ADD CONSTRAINT "purchase_return_lines_qty" CHECK (qty > 0 AND unit_qty > 0 AND unit_price >= 0 AND value >= 0);
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_code" CHECK (code ~ '^[0-9A-Za-z.-]{1,20}$' AND (NOT is_cash OR type = 'asset'));
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_side" CHECK (debit >= 0 AND credit >= 0 AND (debit = 0) <> (credit = 0));
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_number" CHECK (number >= 1);
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_amount" CHECK (amount > 0 AND CASE WHEN payment = 'payable' THEN supplier_id IS NOT NULL AND pay_account_id IS NULL ELSE pay_account_id IS NOT NULL END);
ALTER TABLE "finance_queue" ADD CONSTRAINT "finance_queue_type" CHECK (source_type IN ('stock_movement', 'order', 'refund', 'waste'));
CREATE INDEX "goods_receipts_po" ON "goods_receipts" ("purchase_order_id") WHERE purchase_order_id IS NOT NULL;
CREATE INDEX "journal_lines_entry" ON "journal_lines" ("entry_id");

-- ---------------------------------------------------------------- journal rules enforced by the database
-- 1. every entry balances (debit = credit, at least two lines); checked at commit so lines can follow the header
CREATE FUNCTION journal_balance_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d bigint; c bigint; n int; eid uuid;
BEGIN
  IF TG_TABLE_NAME = 'journal_entries' THEN eid := NEW.id; ELSE eid := NEW.entry_id; END IF;
  SELECT coalesce(sum(debit), 0), coalesce(sum(credit), 0), count(*) INTO d, c, n FROM journal_lines WHERE entry_id = eid;
  IF n < 2 OR d <> c OR d = 0 THEN
    RAISE EXCEPTION 'JOURNAL_UNBALANCED: entry % has debit % and credit % over % lines', eid, d, c, n USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER journal_entries_balanced AFTER INSERT ON "journal_entries" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION journal_balance_check();
CREATE CONSTRAINT TRIGGER journal_lines_balanced AFTER INSERT ON "journal_lines" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION journal_balance_check();

-- 2. posted journals are final: no UPDATE or DELETE for anyone (not even the owner role); correct with a reversal
CREATE FUNCTION journal_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'JOURNAL_IMMUTABLE: posted journals cannot be changed or deleted, only reversed' USING ERRCODE = '42501';
END $$;
CREATE TRIGGER journal_entries_immutable BEFORE UPDATE OR DELETE ON "journal_entries" FOR EACH ROW EXECUTE FUNCTION journal_immutable();
CREATE TRIGGER journal_lines_immutable BEFORE UPDATE OR DELETE ON "journal_lines" FOR EACH ROW EXECUTE FUNCTION journal_immutable();

-- 3. nothing is dated inside a closed period
CREATE FUNCTION journal_open_period() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE closed date;
BEGIN
  SELECT closed_through INTO closed FROM finance_settings WHERE tenant_id = NEW.tenant_id;
  IF closed IS NOT NULL AND NEW.entry_date <= closed THEN
    RAISE EXCEPTION 'PERIOD_CLOSED: books are closed through %, entry dated %', closed, NEW.entry_date USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER journal_entries_open_period BEFORE INSERT ON "journal_entries" FOR EACH ROW EXECUTE FUNCTION journal_open_period();

-- 4. a journal is reversed at most once (unique reversal_of) and never reverses a reversal
CREATE FUNCTION journal_reversal_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.reversal_of IS NOT NULL AND EXISTS (SELECT 1 FROM journal_entries WHERE id = NEW.reversal_of AND reversal_of IS NOT NULL) THEN
    RAISE EXCEPTION 'JOURNAL_REVERSAL_OF_REVERSAL' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER journal_entries_reversal BEFORE INSERT ON "journal_entries" FOR EACH ROW EXECUTE FUNCTION journal_reversal_check();

-- ---------------------------------------------------------------- posting queue, filled by triggers
CREATE FUNCTION finance_enqueue() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE kind text := TG_ARGV[0];
BEGIN
  INSERT INTO finance_queue (tenant_id, source_type, source_key) VALUES (NEW.tenant_id, kind, NEW.id::text)
  ON CONFLICT (tenant_id, source_type, source_key) DO NOTHING;
  RETURN NULL;
END $$;
CREATE TRIGGER stock_movements_post AFTER INSERT ON "stock_movements" FOR EACH ROW EXECUTE FUNCTION finance_enqueue('stock_movement');
CREATE TRIGGER orders_post_paid_insert AFTER INSERT ON "orders" FOR EACH ROW WHEN (NEW.payment_status = 'paid') EXECUTE FUNCTION finance_enqueue('order');
CREATE TRIGGER orders_post_paid AFTER UPDATE OF payment_status ON "orders" FOR EACH ROW
  WHEN (NEW.payment_status = 'paid' AND OLD.payment_status IS DISTINCT FROM 'paid') EXECUTE FUNCTION finance_enqueue('order');
CREATE TRIGGER refunds_post AFTER INSERT ON "refunds" FOR EACH ROW EXECUTE FUNCTION finance_enqueue('refund');
CREATE TRIGGER waste_records_post AFTER INSERT ON "waste_records" FOR EACH ROW WHEN (NEW.source_type <> 'manual') EXECUTE FUNCTION finance_enqueue('waste');

-- ---------------------------------------------------------------- default chart of accounts, for every business
CREATE FUNCTION seed_finance(t uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO accounts (tenant_id, code, name, type, system_key, is_cash, updated_at)
  SELECT t, a.code, a.name, a.type::"AccountType", a.skey, a.cash, now() FROM (VALUES
    ('1-1100', 'Kas outlet', 'asset', 'CASH', true),
    ('1-1110', 'Kas kecil', 'asset', 'PETTY_CASH', true),
    ('1-1200', 'Bank', 'asset', 'BANK', true),
    ('1-1250', 'Saldo payment gateway', 'asset', 'GATEWAY', true),
    ('1-1300', 'Persediaan bahan', 'asset', 'INVENTORY', false),
    ('1-1310', 'Persediaan dalam perjalanan', 'asset', 'INVENTORY_TRANSIT', false),
    ('1-1500', 'Biaya dibayar di muka', 'asset', NULL, false),
    ('1-2100', 'Peralatan & perlengkapan usaha', 'asset', NULL, false),
    ('2-1100', 'Hutang usaha', 'liability', 'AP', false),
    ('2-1200', 'Hutang pajak (PBJT)', 'liability', 'TAX', false),
    ('2-1300', 'Hutang gaji', 'liability', NULL, false),
    ('3-1000', 'Modal pemilik', 'equity', 'CAPITAL', false),
    ('3-1100', 'Ekuitas saldo awal', 'equity', 'OPENING_EQUITY', false),
    ('3-1200', 'Prive (penarikan pemilik)', 'equity', 'DRAWINGS', false),
    ('3-2000', 'Laba ditahan', 'equity', 'RETAINED', false),
    ('4-1000', 'Penjualan', 'revenue', 'SALES', false),
    ('4-1100', 'Pendapatan service', 'revenue', 'SERVICE', false),
    ('4-1900', 'Diskon penjualan', 'revenue', 'DISCOUNT', false),
    ('4-1910', 'Refund penjualan', 'revenue', 'RETURNS', false),
    ('5-1000', 'HPP bahan', 'cogs', 'COGS', false),
    ('5-1100', 'Selisih harga pembelian', 'cogs', 'PURCHASE_VARIANCE', false),
    ('5-2000', 'Waste & bahan terbuang', 'cogs', 'WASTE', false),
    ('5-2100', 'Selisih persediaan (opname)', 'cogs', 'INV_VARIANCE', false),
    ('6-1000', 'Gaji & upah', 'expense', NULL, false),
    ('6-1100', 'Sewa tempat', 'expense', NULL, false),
    ('6-1200', 'Listrik, air & internet', 'expense', NULL, false),
    ('6-1300', 'Perlengkapan & kebersihan', 'expense', NULL, false),
    ('6-1400', 'Pemasaran & promosi', 'expense', NULL, false),
    ('6-1500', 'Biaya payment gateway & bank', 'expense', 'GATEWAY_FEE', false),
    ('6-1600', 'Perbaikan & perawatan', 'expense', NULL, false),
    ('6-1700', 'Transportasi & pengiriman', 'expense', NULL, false),
    ('6-1900', 'Beban operasional lain', 'expense', NULL, false),
    ('7-1000', 'Pendapatan lain-lain', 'other_income', 'OTHER_INCOME', false),
    ('8-1000', 'Beban lain-lain & pembulatan', 'other_expense', 'OTHER_EXPENSE', false)
  ) AS a(code, name, type, skey, cash)
  ON CONFLICT DO NOTHING;
  INSERT INTO finance_settings (tenant_id, updated_at) VALUES (t, now()) ON CONFLICT DO NOTHING;
END $$;
CREATE FUNCTION tenant_seed_finance() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM seed_finance(NEW.id);
  RETURN NULL;
END $$;
CREATE TRIGGER tenants_seed_finance AFTER INSERT ON "tenants" FOR EACH ROW EXECUTE FUNCTION tenant_seed_finance();

-- existing businesses: accounts, settings, and every past movement, paid order, refund and order/transfer waste queued
-- for posting (these tables have FORCE RLS: lift it for this transaction to see every tenant's rows)
ALTER TABLE "tenants" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "stock_movements" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "orders" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "refunds" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "waste_records" NO FORCE ROW LEVEL SECURITY;
SELECT seed_finance(id) FROM tenants;
INSERT INTO finance_queue (tenant_id, source_type, source_key, created_at)
  SELECT tenant_id, 'stock_movement', id::text, created_at FROM stock_movements ORDER BY id;
INSERT INTO finance_queue (tenant_id, source_type, source_key, created_at)
  SELECT tenant_id, 'order', id::text, created_at FROM orders WHERE payment_status IN ('paid', 'partially_refunded', 'refunded') ORDER BY created_at;
INSERT INTO finance_queue (tenant_id, source_type, source_key, created_at)
  SELECT tenant_id, 'refund', id::text, created_at FROM refunds ORDER BY created_at;
INSERT INTO finance_queue (tenant_id, source_type, source_key, created_at)
  SELECT tenant_id, 'waste', id::text, created_at FROM waste_records WHERE source_type <> 'manual' ORDER BY created_at;
ALTER TABLE "tenants" FORCE ROW LEVEL SECURITY;
ALTER TABLE "stock_movements" FORCE ROW LEVEL SECURITY;
ALTER TABLE "orders" FORCE ROW LEVEL SECURITY;
ALTER TABLE "refunds" FORCE ROW LEVEL SECURITY;
ALTER TABLE "waste_records" FORCE ROW LEVEL SECURITY;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['doc_counters','suppliers','supplier_items','purchase_orders','purchase_order_lines','supplier_bills','supplier_payments','purchase_returns','purchase_return_lines','accounts','journal_entries','journal_lines','expenses','finance_settings','finance_queue']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant())', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON "doc_counters", "suppliers", "purchase_orders", "supplier_bills", "accounts", "expenses", "finance_settings" TO tos_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "supplier_items", "purchase_order_lines", "finance_queue" TO tos_app;
-- documents that are final once written
GRANT SELECT, INSERT ON "supplier_payments", "purchase_returns", "purchase_return_lines", "journal_entries", "journal_lines" TO tos_app;
GRANT USAGE ON SEQUENCE "journal_lines_id_seq", "finance_queue_id_seq" TO tos_app;
-- new businesses get their accounts from tenant provisioning (tos_system); the poster finds pending work across businesses
GRANT SELECT, INSERT ON "accounts", "finance_settings", "finance_queue" TO tos_system;
GRANT USAGE ON SEQUENCE "finance_queue_id_seq" TO tos_system;

-- Phase 5 permissions for system roles of existing tenants (roles has FORCE RLS: lift it for this transaction).
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
UPDATE "roles" SET permissions = ARRAY(SELECT DISTINCT unnest(permissions || ARRAY['purchasing.read','purchasing.manage','purchasing.approve','finance.read','finance.expense','finance.manage','finance.close']))
  WHERE key = 'owner' AND is_system;
UPDATE "roles" SET permissions = ARRAY(SELECT DISTINCT unnest(permissions || ARRAY['purchasing.read','purchasing.manage','purchasing.approve','finance.expense']))
  WHERE key = 'outlet_manager' AND is_system;
UPDATE "roles" SET permissions = ARRAY(SELECT DISTINCT unnest(permissions || ARRAY['purchasing.read','purchasing.manage']))
  WHERE key = 'inventory_staff' AND is_system;
UPDATE "roles" SET permissions = ARRAY(SELECT DISTINCT unnest(permissions || ARRAY['purchasing.read','finance.read','finance.expense','finance.manage']))
  WHERE key = 'finance_staff' AND is_system;
UPDATE "roles" SET permissions = ARRAY(SELECT DISTINCT unnest(permissions || ARRAY['purchasing.read','finance.read']))
  WHERE key = 'auditor' AND is_system;
ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
