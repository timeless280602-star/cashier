-- Phase 3 permissions for system roles of existing tenants (roles has FORCE RLS: lift it for this transaction).
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
UPDATE "roles" SET permissions = ARRAY(SELECT DISTINCT unnest(permissions || ARRAY['floor.manage','reservations.manage']))
  WHERE key IN ('owner', 'outlet_manager') AND is_system;
UPDATE "roles" SET permissions = ARRAY(SELECT DISTINCT unnest(permissions || ARRAY['reservations.manage']))
  WHERE key IN ('cashier', 'waiter') AND is_system;
ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
