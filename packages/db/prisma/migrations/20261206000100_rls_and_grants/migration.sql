-- Tenant isolation enforced by PostgreSQL.
--
-- The API sets `app.tenant_id` with set_config(..., true) at the start of every transaction
-- (see packages/db/src/tenant-db.ts). The tos_app role has NOBYPASSRLS, so a query that forgets
-- the tenant filter still only sees the current tenant's rows, and a query with no tenant set
-- sees nothing at all.

CREATE FUNCTION app_current_tenant() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.tenant_id', true), '')::uuid $$;

ALTER TABLE "users" ADD CONSTRAINT "users_email_lowercase" CHECK (email = lower(email));
ALTER TABLE "outlets" ADD CONSTRAINT "outlets_code_format" CHECK (code ~ '^[A-Z0-9]{2,8}$');

-- tenants: a tenant can see only itself
ALTER TABLE "tenants" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tenants" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "tenants"
  USING (id = app_current_tenant()) WITH CHECK (id = app_current_tenant());

-- every table with a tenant_id column
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['outlets','roles','tenant_memberships','membership_outlets','invitations','devices','audit_logs']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant())', t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------- grants: tos_app
GRANT SELECT ON "plans" TO tos_app;
GRANT SELECT, INSERT, UPDATE ON "tenants" TO tos_app;
GRANT SELECT, INSERT, UPDATE ON "outlets" TO tos_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "roles" TO tos_app;
GRANT SELECT, INSERT, UPDATE ON "tenant_memberships" TO tos_app;
GRANT SELECT, INSERT, DELETE ON "membership_outlets" TO tos_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "invitations" TO tos_app;
GRANT SELECT, INSERT, UPDATE ON "devices" TO tos_app;
-- audit log is append-only for the application
GRANT SELECT, INSERT ON "audit_logs" TO tos_app;
GRANT USAGE ON SEQUENCE "audit_logs_id_seq" TO tos_app;
-- users are global identities: the app may read public profile columns only, never hashes or MFA secrets
GRANT SELECT (id, email, name, status, mfa_enabled, created_at) ON "users" TO tos_app;
-- sessions: no access for tos_app

-- ---------------------------------------------------------------- grants: tos_system (BYPASSRLS)
GRANT SELECT, INSERT, UPDATE, DELETE ON
  "plans", "users", "sessions", "tenants", "outlets", "roles", "tenant_memberships",
  "membership_outlets", "invitations", "devices"
TO tos_system;
GRANT SELECT, INSERT ON "audit_logs" TO tos_system;
GRANT USAGE ON SEQUENCE "audit_logs_id_seq" TO tos_system;
