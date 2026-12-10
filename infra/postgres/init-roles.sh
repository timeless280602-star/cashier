#!/usr/bin/env bash
# Creates the three database roles TENANT OS uses. Runs once as the Postgres superuser
# (docker-entrypoint-initdb.d, or manually: see docs/database.md).
#
#   tos_owner   owns the schema; used only by migrations.
#   tos_app     the API's everyday role. NOBYPASSRLS: every tenant table is filtered by RLS.
#   tos_system  BYPASSRLS; used only by the auth and platform modules for cross-tenant
#               lookups (login, invitation tokens, device tokens, platform admin).
set -euo pipefail
: "${TOS_DB_NAME:=tenant_os}"
: "${TOS_OWNER_PASSWORD:?TOS_OWNER_PASSWORD is required}"
: "${TOS_APP_PASSWORD:?TOS_APP_PASSWORD is required}"
: "${TOS_SYSTEM_PASSWORD:?TOS_SYSTEM_PASSWORD is required}"

psql -v ON_ERROR_STOP=1 --username "${POSTGRES_USER:-postgres}" --dbname "${POSTGRES_DB:-postgres}" \
  -v owner_pw="$TOS_OWNER_PASSWORD" -v app_pw="$TOS_APP_PASSWORD" -v sys_pw="$TOS_SYSTEM_PASSWORD" \
  -v dbname="$TOS_DB_NAME" <<'SQL'
SELECT format('CREATE ROLE tos_owner LOGIN PASSWORD %L', :'owner_pw')
  WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tos_owner') \gexec
SELECT format('CREATE ROLE tos_app LOGIN NOBYPASSRLS PASSWORD %L', :'app_pw')
  WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tos_app') \gexec
SELECT format('CREATE ROLE tos_system LOGIN BYPASSRLS PASSWORD %L', :'sys_pw')
  WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tos_system') \gexec
SELECT format('CREATE DATABASE %I OWNER tos_owner', :'dbname')
  WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = :'dbname') \gexec
\connect :dbname
ALTER SCHEMA public OWNER TO tos_owner;
GRANT USAGE ON SCHEMA public TO tos_app, tos_system;
-- Table-level grants are made explicitly in migrations, never by default privileges,
-- so a new table is inaccessible until a migration decides who may touch it.
SQL
