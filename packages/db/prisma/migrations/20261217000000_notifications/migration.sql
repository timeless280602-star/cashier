-- Phase 8d: notification centre. Notifications are generated from the state of the business by a scanner
-- (idempotent: one row per dedupe key), shown to everyone holding the notification's permission at its outlet,
-- read state per person.
CREATE TABLE "notifications" (
  "id"         UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id"  UUID NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "outlet_id"  UUID REFERENCES "outlets"("id") ON DELETE CASCADE,
  "kind"       TEXT NOT NULL CHECK ("kind" IN ('order_new','low_stock','expiring','po_approval','bill_due','refund','suspicious','sync_failed','daily_summary')),
  "severity"   TEXT NOT NULL DEFAULT 'info' CHECK ("severity" IN ('info','warning','critical')),
  "title"      TEXT NOT NULL,
  "body"       TEXT NOT NULL DEFAULT '',
  "href"       TEXT,
  "perm"       TEXT NOT NULL,
  "dedupe_key" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "notifications_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "notifications_dedupe" UNIQUE ("tenant_id", "dedupe_key")
);
CREATE INDEX "notifications_tenant_created_idx" ON "notifications" ("tenant_id", "created_at" DESC);

CREATE TABLE "notification_reads" (
  "tenant_id"       UUID NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "notification_id" UUID NOT NULL REFERENCES "notifications"("id") ON DELETE CASCADE,
  "user_id"         UUID NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "read_at"         TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "notification_reads_pkey" PRIMARY KEY ("notification_id", "user_id")
);
CREATE INDEX "notification_reads_user_idx" ON "notification_reads" ("tenant_id", "user_id");

ALTER TABLE "notifications" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "notifications" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "notifications" USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());
ALTER TABLE "notification_reads" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "notification_reads" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "notification_reads" USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

GRANT SELECT ON "notifications" TO tos_app;
GRANT SELECT, INSERT ON "notification_reads" TO tos_app;
-- the scanner (system role) writes for every tenant and prunes old rows
GRANT SELECT, INSERT, DELETE ON "notifications" TO tos_system;

-- money as shown to people: Rp25.000
CREATE OR REPLACE FUNCTION tos_rp(n BIGINT) RETURNS TEXT LANGUAGE sql IMMUTABLE AS
$$ SELECT CASE WHEN n < 0 THEN '-' ELSE '' END || 'Rp' || replace(to_char(abs(n), 'FM999,999,999,999,990'), ',', '.') $$;
GRANT EXECUTE ON FUNCTION tos_rp(BIGINT) TO tos_app, tos_system;
