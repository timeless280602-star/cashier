-- Visual direction changed to Hospitality Precision (rust #943F2D). Businesses that never picked a
-- colour still carry the old red default: move them to the new default. A colour an owner chose is kept.
ALTER TABLE "tenants" ALTER COLUMN "brand_color" SET DEFAULT '#943F2D';
ALTER TABLE "tenants" NO FORCE ROW LEVEL SECURITY;
UPDATE "tenants" SET brand_color = '#943F2D' WHERE upper(brand_color) = '#DC2626';
ALTER TABLE "tenants" FORCE ROW LEVEL SECURITY;
