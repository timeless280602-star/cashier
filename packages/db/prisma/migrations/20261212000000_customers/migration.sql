-- CreateEnum
CREATE TYPE "CustomerStatus" AS ENUM ('active', 'archived', 'erased');

-- CreateEnum
CREATE TYPE "ConsentPurpose" AS ENUM ('membership', 'marketing');

-- CreateEnum
CREATE TYPE "CustomerSource" AS ENUM ('pos', 'self_order', 'back_office');

-- CreateEnum
CREATE TYPE "LoyaltyKind" AS ENUM ('earn', 'redeem', 'redeem_reversal', 'clawback', 'adjust', 'expire', 'referral');

-- CreateEnum
CREATE TYPE "RewardKind" AS ENUM ('amount', 'free_item');

-- CreateEnum
CREATE TYPE "PromoKind" AS ENUM ('order_percent', 'order_amount', 'item_percent', 'item_amount', 'buy_x_get_y');

-- CreateEnum
CREATE TYPE "PromoStatus" AS ENUM ('active', 'paused', 'archived');

-- CreateEnum
CREATE TYPE "RedemptionStatus" AS ENUM ('applied', 'released');

-- CreateEnum
CREATE TYPE "ReferralStatus" AS ENUM ('pending', 'qualified');

-- AlterTable
ALTER TABLE "order_items" ADD COLUMN     "promo_discount" BIGINT NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "customer_id" UUID,
ADD COLUMN     "promo_discount" BIGINT NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "outlet_sales_settings" ADD COLUMN     "self_order_pay_online" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "payments" ALTER COLUMN "received_by" DROP NOT NULL;

-- CreateTable
CREATE TABLE "loyalty_settings" (
    "tenant_id" UUID NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "earn_per" BIGINT NOT NULL DEFAULT 10000,
    "expiry_months" INTEGER DEFAULT 12,
    "referral_enabled" BOOLEAN NOT NULL DEFAULT false,
    "referrer_bonus" INTEGER NOT NULL DEFAULT 0,
    "referee_bonus" INTEGER NOT NULL DEFAULT 0,
    "updated_by" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "loyalty_settings_pkey" PRIMARY KEY ("tenant_id")
);

-- CreateTable
CREATE TABLE "membership_tiers" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "min_spend" BIGINT NOT NULL,
    "earn_multiplier_bp" INTEGER NOT NULL DEFAULT 10000,
    "perks" TEXT,
    "color" TEXT,
    "status" "CatalogStatus" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "membership_tiers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customers" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "phone" TEXT,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "birth_date" DATE,
    "note" TEXT,
    "home_outlet_id" UUID,
    "tier_id" UUID,
    "points_balance" INTEGER NOT NULL DEFAULT 0,
    "lifetime_points" INTEGER NOT NULL DEFAULT 0,
    "total_spend" BIGINT NOT NULL DEFAULT 0,
    "visit_count" INTEGER NOT NULL DEFAULT 0,
    "first_visit_at" TIMESTAMPTZ(3),
    "last_visit_at" TIMESTAMPTZ(3),
    "last_points_at" TIMESTAMPTZ(3),
    "referral_code" TEXT NOT NULL,
    "referred_by_id" UUID,
    "marketing_opt_in" BOOLEAN NOT NULL DEFAULT false,
    "status" "CustomerStatus" NOT NULL DEFAULT 'active',
    "source" "CustomerSource" NOT NULL,
    "erased_at" TIMESTAMPTZ(3),
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "customers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_consents" (
    "id" BIGSERIAL NOT NULL,
    "tenant_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "purpose" "ConsentPurpose" NOT NULL,
    "granted" BOOLEAN NOT NULL,
    "source" "CustomerSource" NOT NULL,
    "recorded_by" UUID,
    "outlet_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_consents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "loyalty_ledger" (
    "id" BIGSERIAL NOT NULL,
    "tenant_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "kind" "LoyaltyKind" NOT NULL,
    "points" INTEGER NOT NULL,
    "balance_after" INTEGER NOT NULL DEFAULT 0,
    "order_id" UUID,
    "refund_id" UUID,
    "reward_id" UUID,
    "note" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "loyalty_ledger_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rewards" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "RewardKind" NOT NULL,
    "points_cost" INTEGER NOT NULL,
    "value" BIGINT NOT NULL DEFAULT 0,
    "product_id" UUID,
    "status" "CatalogStatus" NOT NULL DEFAULT 'active',
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "rewards_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "referrals" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "referrer_id" UUID NOT NULL,
    "referee_id" UUID NOT NULL,
    "status" "ReferralStatus" NOT NULL DEFAULT 'pending',
    "order_id" UUID,
    "qualified_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "referrals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_segments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "rules" JSONB NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "customer_segments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "promotions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "kind" "PromoKind" NOT NULL,
    "value" BIGINT NOT NULL,
    "max_discount" BIGINT,
    "buy_qty" INTEGER,
    "get_qty" INTEGER,
    "priority" INTEGER NOT NULL DEFAULT 100,
    "stackable" BOOLEAN NOT NULL DEFAULT true,
    "product_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "category_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "min_subtotal" BIGINT,
    "order_types" "OrderType"[] DEFAULT ARRAY[]::"OrderType"[],
    "channels" "OrderChannel"[] DEFAULT ARRAY[]::"OrderChannel"[],
    "outlet_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "days_of_week" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "time_start" TEXT,
    "time_end" TEXT,
    "starts_on" DATE,
    "ends_on" DATE,
    "member_only" BOOLEAN NOT NULL DEFAULT false,
    "tier_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "voucher_only" BOOLEAN NOT NULL DEFAULT false,
    "status" "PromoStatus" NOT NULL DEFAULT 'active',
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "promotions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vouchers" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "promotion_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "usage_limit" INTEGER,
    "used_count" INTEGER NOT NULL DEFAULT 0,
    "per_customer_limit" INTEGER,
    "starts_on" DATE,
    "ends_on" DATE,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "batch" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "vouchers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "voucher_redemptions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "voucher_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "customer_id" UUID,
    "amount" BIGINT NOT NULL,
    "status" "RedemptionStatus" NOT NULL DEFAULT 'applied',
    "released_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "voucher_redemptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_promotions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "source" TEXT NOT NULL,
    "promotion_id" UUID,
    "voucher_id" UUID,
    "reward_id" UUID,
    "name" TEXT NOT NULL,
    "amount" BIGINT NOT NULL,
    "lines" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_promotions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_reviews" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "order_item_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "outlet_id" UUID NOT NULL,
    "customer_id" UUID,
    "rating" INTEGER NOT NULL,
    "comment" TEXT,
    "hidden_at" TIMESTAMPTZ(3),
    "hidden_by" UUID,
    "hidden_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "product_reviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_feedback" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "outlet_id" UUID NOT NULL,
    "customer_id" UUID,
    "rating" INTEGER NOT NULL,
    "comment" TEXT,
    "hidden_at" TIMESTAMPTZ(3),
    "hidden_by" UUID,
    "hidden_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_feedback_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "membership_tiers_tenant_id_id_key" ON "membership_tiers"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "membership_tiers_tenant_id_name_key" ON "membership_tiers"("tenant_id", "name");

-- CreateIndex
CREATE INDEX "customers_tenant_id_name_idx" ON "customers"("tenant_id", "name");

-- CreateIndex
CREATE INDEX "customers_tenant_id_last_visit_at_idx" ON "customers"("tenant_id", "last_visit_at");

-- CreateIndex
CREATE UNIQUE INDEX "customers_tenant_id_id_key" ON "customers"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "customers_tenant_id_phone_key" ON "customers"("tenant_id", "phone");

-- CreateIndex
CREATE UNIQUE INDEX "customers_tenant_id_referral_code_key" ON "customers"("tenant_id", "referral_code");

-- CreateIndex
CREATE INDEX "customer_consents_customer_id_created_at_idx" ON "customer_consents"("customer_id", "created_at");

-- CreateIndex
CREATE INDEX "loyalty_ledger_customer_id_id_idx" ON "loyalty_ledger"("customer_id", "id");

-- CreateIndex
CREATE INDEX "loyalty_ledger_order_id_idx" ON "loyalty_ledger"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "rewards_tenant_id_id_key" ON "rewards"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "referrals_tenant_id_referrer_id_idx" ON "referrals"("tenant_id", "referrer_id");

-- CreateIndex
CREATE UNIQUE INDEX "referrals_tenant_id_referee_id_key" ON "referrals"("tenant_id", "referee_id");

-- CreateIndex
CREATE UNIQUE INDEX "customer_segments_tenant_id_name_key" ON "customer_segments"("tenant_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "promotions_tenant_id_id_key" ON "promotions"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "vouchers_tenant_id_promotion_id_idx" ON "vouchers"("tenant_id", "promotion_id");

-- CreateIndex
CREATE UNIQUE INDEX "vouchers_tenant_id_id_key" ON "vouchers"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "vouchers_tenant_id_code_key" ON "vouchers"("tenant_id", "code");

-- CreateIndex
CREATE INDEX "voucher_redemptions_voucher_id_customer_id_idx" ON "voucher_redemptions"("voucher_id", "customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "voucher_redemptions_voucher_id_order_id_key" ON "voucher_redemptions"("voucher_id", "order_id");

-- CreateIndex
CREATE INDEX "order_promotions_order_id_idx" ON "order_promotions"("order_id");

-- CreateIndex
CREATE INDEX "order_promotions_tenant_id_promotion_id_idx" ON "order_promotions"("tenant_id", "promotion_id");

-- CreateIndex
CREATE UNIQUE INDEX "product_reviews_order_item_id_key" ON "product_reviews"("order_item_id");

-- CreateIndex
CREATE INDEX "product_reviews_tenant_id_product_id_created_at_idx" ON "product_reviews"("tenant_id", "product_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "product_reviews_order_id_idx" ON "product_reviews"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "order_feedback_order_id_key" ON "order_feedback"("order_id");

-- CreateIndex
CREATE INDEX "order_feedback_tenant_id_created_at_idx" ON "order_feedback"("tenant_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "orders_tenant_id_customer_id_created_at_idx" ON "orders"("tenant_id", "customer_id", "created_at" DESC);

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_tenant_id_customer_id_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customers" ADD CONSTRAINT "customers_tenant_id_tier_id_fkey" FOREIGN KEY ("tenant_id", "tier_id") REFERENCES "membership_tiers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_consents" ADD CONSTRAINT "customer_consents_tenant_id_customer_id_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loyalty_ledger" ADD CONSTRAINT "loyalty_ledger_tenant_id_customer_id_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vouchers" ADD CONSTRAINT "vouchers_tenant_id_promotion_id_fkey" FOREIGN KEY ("tenant_id", "promotion_id") REFERENCES "promotions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voucher_redemptions" ADD CONSTRAINT "voucher_redemptions_tenant_id_voucher_id_fkey" FOREIGN KEY ("tenant_id", "voucher_id") REFERENCES "vouchers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_promotions" ADD CONSTRAINT "order_promotions_tenant_id_order_id_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "orders"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ================================================================ Phase 6: integrity rules the schema file cannot express

-- tenant-safe references (composite keys)
ALTER TABLE "customers" ADD CONSTRAINT "customers_home_outlet_fkey" FOREIGN KEY ("tenant_id", "home_outlet_id") REFERENCES "outlets"("tenant_id", "id");
ALTER TABLE "customers" ADD CONSTRAINT "customers_referred_by_fkey" FOREIGN KEY ("tenant_id", "referred_by_id") REFERENCES "customers"("tenant_id", "id");
ALTER TABLE "loyalty_ledger" ADD CONSTRAINT "loyalty_ledger_order_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "orders"("tenant_id", "id");
ALTER TABLE "loyalty_ledger" ADD CONSTRAINT "loyalty_ledger_reward_fkey" FOREIGN KEY ("tenant_id", "reward_id") REFERENCES "rewards"("tenant_id", "id");
ALTER TABLE "rewards" ADD CONSTRAINT "rewards_product_fkey" FOREIGN KEY ("tenant_id", "product_id") REFERENCES "products"("tenant_id", "id");
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_referrer_fkey" FOREIGN KEY ("tenant_id", "referrer_id") REFERENCES "customers"("tenant_id", "id");
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_referee_fkey" FOREIGN KEY ("tenant_id", "referee_id") REFERENCES "customers"("tenant_id", "id");
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_order_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "orders"("tenant_id", "id");
ALTER TABLE "voucher_redemptions" ADD CONSTRAINT "voucher_redemptions_order_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "orders"("tenant_id", "id");
ALTER TABLE "voucher_redemptions" ADD CONSTRAINT "voucher_redemptions_customer_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id");
ALTER TABLE "order_promotions" ADD CONSTRAINT "order_promotions_promotion_fkey" FOREIGN KEY ("tenant_id", "promotion_id") REFERENCES "promotions"("tenant_id", "id");
ALTER TABLE "order_promotions" ADD CONSTRAINT "order_promotions_voucher_fkey" FOREIGN KEY ("tenant_id", "voucher_id") REFERENCES "vouchers"("tenant_id", "id");
ALTER TABLE "order_promotions" ADD CONSTRAINT "order_promotions_reward_fkey" FOREIGN KEY ("tenant_id", "reward_id") REFERENCES "rewards"("tenant_id", "id");
ALTER TABLE "product_reviews" ADD CONSTRAINT "product_reviews_order_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "orders"("tenant_id", "id");
ALTER TABLE "product_reviews" ADD CONSTRAINT "product_reviews_item_fkey" FOREIGN KEY ("tenant_id", "order_item_id") REFERENCES "order_items"("tenant_id", "id");
ALTER TABLE "product_reviews" ADD CONSTRAINT "product_reviews_product_fkey" FOREIGN KEY ("tenant_id", "product_id") REFERENCES "products"("tenant_id", "id");
ALTER TABLE "product_reviews" ADD CONSTRAINT "product_reviews_customer_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id");
ALTER TABLE "order_feedback" ADD CONSTRAINT "order_feedback_order_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "orders"("tenant_id", "id");
ALTER TABLE "order_feedback" ADD CONSTRAINT "order_feedback_customer_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id");

-- value rules
-- Promotions and rewards sit between the item discounts and the manual order discount.
ALTER TABLE "orders" DROP CONSTRAINT "orders_money";
ALTER TABLE "orders" ADD CONSTRAINT "orders_money" CHECK (
  gross >= 0 AND item_discount >= 0 AND promo_discount >= 0 AND order_discount >= 0 AND service >= 0 AND tax >= 0
  AND subtotal = gross - item_discount
  AND net = subtotal - promo_discount - order_discount AND net >= 0
  AND total = net + service + tax
  AND paid_total >= 0 AND paid_total <= total
  AND refunded_total >= 0 AND refunded_total <= paid_total
);
ALTER TABLE "order_items" DROP CONSTRAINT "order_items_money";
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_money" CHECK (
  qty BETWEEN 1 AND 999 AND gross = unit_price * qty AND promo_discount >= 0
  AND net = gross - item_discount - promo_discount - order_discount AND net >= 0
  AND total = net + service + tax
);
ALTER TABLE "loyalty_settings" ADD CONSTRAINT "loyalty_settings_check" CHECK ("earn_per" > 0 AND ("expiry_months" IS NULL OR "expiry_months" BETWEEN 1 AND 120) AND "referrer_bonus" >= 0 AND "referee_bonus" >= 0);
ALTER TABLE "membership_tiers" ADD CONSTRAINT "membership_tiers_check" CHECK ("min_spend" >= 0 AND "earn_multiplier_bp" BETWEEN 0 AND 100000);
ALTER TABLE "customers" ADD CONSTRAINT "customers_points_check" CHECK ("points_balance" >= 0 AND "lifetime_points" >= 0 AND "visit_count" >= 0);
ALTER TABLE "customers" ADD CONSTRAINT "customers_phone_check" CHECK ("phone" IS NULL OR "phone" ~ '^\+62[2-9][0-9]{7,12}$');
ALTER TABLE "customers" ADD CONSTRAINT "customers_erased_check" CHECK (("status" = 'erased') = ("erased_at" IS NOT NULL) AND ("status" <> 'erased' OR "phone" IS NULL));
ALTER TABLE "loyalty_ledger" ADD CONSTRAINT "loyalty_ledger_points_check" CHECK ("points" <> 0 AND (
  ("kind" IN ('earn', 'redeem_reversal', 'referral') AND "points" > 0) OR
  ("kind" IN ('redeem', 'clawback', 'expire') AND "points" < 0) OR
  "kind" = 'adjust'));
ALTER TABLE "rewards" ADD CONSTRAINT "rewards_check" CHECK ("points_cost" > 0 AND (
  ("kind" = 'amount' AND "value" > 0 AND "product_id" IS NULL) OR ("kind" = 'free_item' AND "product_id" IS NOT NULL)));
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_self_check" CHECK ("referrer_id" <> "referee_id");
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_value_check" CHECK ("value" > 0 AND
  ("kind" IN ('order_amount', 'item_amount') OR "value" <= 100) AND
  ("kind" <> 'buy_x_get_y' OR ("buy_qty" >= 1 AND "get_qty" >= 1)) AND
  ("max_discount" IS NULL OR "max_discount" > 0) AND ("min_subtotal" IS NULL OR "min_subtotal" >= 0) AND
  ("time_start" IS NULL) = ("time_end" IS NULL) AND
  ("time_start" IS NULL OR ("time_start" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "time_end" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')) AND
  ("starts_on" IS NULL OR "ends_on" IS NULL OR "starts_on" <= "ends_on") AND
  "days_of_week" <@ ARRAY[0,1,2,3,4,5,6]);
-- the 101st use of a voucher limited to 100 is refused by the database itself
ALTER TABLE "vouchers" ADD CONSTRAINT "vouchers_usage_check" CHECK ("used_count" >= 0 AND ("usage_limit" IS NULL OR ("usage_limit" > 0 AND "used_count" <= "usage_limit")) AND ("per_customer_limit" IS NULL OR "per_customer_limit" > 0) AND "code" = upper("code") AND "code" ~ '^[A-Z0-9-]{3,24}$');
ALTER TABLE "voucher_redemptions" ADD CONSTRAINT "voucher_redemptions_check" CHECK ("amount" >= 0 AND ("status" = 'released') = ("released_at" IS NOT NULL));
ALTER TABLE "order_promotions" ADD CONSTRAINT "order_promotions_check" CHECK ("amount" > 0 AND "source" IN ('promotion', 'reward') AND (("source" = 'promotion') = ("promotion_id" IS NOT NULL)) AND (("source" = 'reward') = ("reward_id" IS NOT NULL)));
ALTER TABLE "product_reviews" ADD CONSTRAINT "product_reviews_rating_check" CHECK ("rating" BETWEEN 1 AND 5 AND ("hidden_at" IS NULL OR "hidden_reason" IS NOT NULL));
ALTER TABLE "order_feedback" ADD CONSTRAINT "order_feedback_rating_check" CHECK ("rating" BETWEEN 1 AND 5 AND ("hidden_at" IS NULL OR "hidden_reason" IS NOT NULL));

-- one earn, one redemption and one return of it per order; one take-back per refund; one referral bonus per person
CREATE UNIQUE INDEX "loyalty_ledger_earn_once" ON "loyalty_ledger" ("order_id") WHERE "kind" = 'earn';
CREATE UNIQUE INDEX "loyalty_ledger_redeem_once" ON "loyalty_ledger" ("order_id") WHERE "kind" = 'redeem';
CREATE UNIQUE INDEX "loyalty_ledger_redeem_reversal_once" ON "loyalty_ledger" ("order_id") WHERE "kind" = 'redeem_reversal';
CREATE UNIQUE INDEX "loyalty_ledger_clawback_once" ON "loyalty_ledger" ("refund_id") WHERE "kind" = 'clawback';
CREATE UNIQUE INDEX "loyalty_ledger_referral_once" ON "loyalty_ledger" ("order_id", "customer_id") WHERE "kind" = 'referral';
CREATE INDEX "orders_customer_paid" ON "orders" ("customer_id", "business_date") WHERE "customer_id" IS NOT NULL;

-- the points ledger is the truth: each entry moves the customer's balance in the same statement and the balance
-- can never go below zero (a redemption racing another one fails here)
CREATE FUNCTION loyalty_apply() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE bal int; st "CustomerStatus";
BEGIN
  SELECT points_balance, status INTO bal, st FROM customers WHERE id = NEW.customer_id AND tenant_id = NEW.tenant_id FOR UPDATE;
  IF bal IS NULL THEN RAISE EXCEPTION 'CUSTOMER_NOT_FOUND' USING ERRCODE = '23503'; END IF;
  IF st = 'erased' AND NEW.kind NOT IN ('expire', 'adjust') THEN RAISE EXCEPTION 'CUSTOMER_ERASED' USING ERRCODE = '23514'; END IF;
  IF bal + NEW.points < 0 THEN
    RAISE EXCEPTION 'POINTS_INSUFFICIENT: balance % cannot take %', bal, NEW.points USING ERRCODE = '23514';
  END IF;
  NEW.balance_after := bal + NEW.points;
  UPDATE customers SET points_balance = NEW.balance_after,
    lifetime_points = lifetime_points + CASE WHEN NEW.kind IN ('earn', 'referral') THEN NEW.points ELSE 0 END,
    last_points_at = now()
  WHERE id = NEW.customer_id;
  RETURN NEW;
END $$;
CREATE TRIGGER loyalty_ledger_apply BEFORE INSERT ON "loyalty_ledger" FOR EACH ROW EXECUTE FUNCTION loyalty_apply();

CREATE FUNCTION append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'APPEND_ONLY: % rows cannot be changed or deleted', TG_TABLE_NAME USING ERRCODE = '42501';
END $$;
CREATE TRIGGER loyalty_ledger_append_only BEFORE UPDATE OR DELETE ON "loyalty_ledger" FOR EACH ROW EXECUTE FUNCTION append_only();
CREATE TRIGGER customer_consents_append_only BEFORE UPDATE OR DELETE ON "customer_consents" FOR EACH ROW EXECUTE FUNCTION append_only();

-- the balance cache only moves through the ledger
CREATE FUNCTION customers_points_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.points_balance IS DISTINCT FROM OLD.points_balance OR NEW.lifetime_points IS DISTINCT FROM OLD.lifetime_points)
     AND pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'POINTS_LEDGER_ONLY: points change only through loyalty_ledger' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER customers_points_guard BEFORE UPDATE ON "customers" FOR EACH ROW EXECUTE FUNCTION customers_points_guard();
CREATE FUNCTION customers_points_start() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.points_balance := 0;
  NEW.lifetime_points := 0;
  RETURN NEW;
END $$;
CREATE TRIGGER customers_points_start BEFORE INSERT ON "customers" FOR EACH ROW EXECUTE FUNCTION customers_points_start();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['loyalty_settings','membership_tiers','customers','customer_consents','loyalty_ledger','rewards','referrals','customer_segments','promotions','vouchers','voucher_redemptions','order_promotions','product_reviews','order_feedback']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant())', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON "loyalty_settings", "membership_tiers", "customers", "rewards", "referrals", "promotions", "vouchers", "voucher_redemptions", "product_reviews", "order_feedback" TO tos_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "customer_segments" TO tos_app;
-- history that is final once written
GRANT SELECT, INSERT ON "customer_consents", "loyalty_ledger", "order_promotions" TO tos_app;
GRANT USAGE ON SEQUENCE "customer_consents_id_seq", "loyalty_ledger_id_seq" TO tos_app;
-- the daily loyalty sweep finds lapsed points across businesses, then works inside each business
GRANT SELECT ON "loyalty_settings", "customers" TO tos_system;

-- Phase 6 permissions for system roles of existing tenants (roles has FORCE RLS: lift it for this transaction).
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
UPDATE "roles" SET permissions = ARRAY(SELECT DISTINCT unnest(permissions || ARRAY['customers.read','customers.manage','loyalty.manage','promotions.manage','reviews.moderate']))
  WHERE key = 'owner' AND is_system;
UPDATE "roles" SET permissions = ARRAY(SELECT DISTINCT unnest(permissions || ARRAY['customers.read','customers.manage','reviews.moderate']))
  WHERE key = 'outlet_manager' AND is_system;
UPDATE "roles" SET permissions = ARRAY(SELECT DISTINCT unnest(permissions || ARRAY['customers.read']))
  WHERE key = 'auditor' AND is_system;
ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
