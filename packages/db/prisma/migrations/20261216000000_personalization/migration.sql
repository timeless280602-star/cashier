-- Phase 8+: personal appearance and onboarding per user; tenant logo and cover photo.
ALTER TABLE "users" ADD COLUMN "preferences" JSONB NOT NULL DEFAULT '{}';
ALTER TABLE "users" ADD CONSTRAINT "users_preferences_object" CHECK (jsonb_typeof(preferences) = 'object' AND octet_length(preferences::text) <= 8192);
-- the app may read a user's own preferences with the public profile; writes go through the system role
GRANT SELECT (preferences) ON "users" TO tos_app;

ALTER TABLE "tenants" ADD COLUMN "logo_key" TEXT;
ALTER TABLE "tenants" ADD COLUMN "cover_key" TEXT;
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_logo_key_format" CHECK (logo_key IS NULL OR logo_key ~ '^[a-z0-9]{24}\.webp$');
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_cover_key_format" CHECK (cover_key IS NULL OR cover_key ~ '^[a-z0-9]{24}\.webp$');
