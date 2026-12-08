# TENANT OS

Multi-tenant POS and business management platform for F&B (coffee shops, restaurants, cloud kitchens, franchises).

Status: **Phase 1 — foundation** (database with tenant isolation, authentication, MFA, roles and permissions, tenants, outlets, staff invitations, POS/KDS device registration with PIN sign-in, audit log, platform admin). Selling (catalog, cart, orders, payments) starts in Phase 2. See [docs/phase-1-report.md](docs/phase-1-report.md).

## Stack

| Layer | Choice |
| --- | --- |
| Web | Next.js 15 (App Router), React 19, TypeScript, Tailwind CSS 4, Radix primitives in shadcn/ui style |
| API | NestJS 11 modular monolith, REST under `/api/v1`, OpenAPI at `/api/docs` (non-production) |
| Data | PostgreSQL 16 with Row-Level Security, Prisma 6 |
| Cache / rate limits | Redis 7 |
| Tests | Vitest (unit + integration against real Postgres/Redis), Playwright (E2E) |
| Deploy | Docker Compose |

## Repository layout

```
apps/api            NestJS API (auth, tenant, members, devices, audit, platform)
apps/web            Next.js back-office, POS lock screen, platform admin
packages/db         Prisma schema, migrations (incl. RLS policies and grants), seed
packages/contracts  Zod schemas and the permission catalogue shared by API and web
infra/              Dockerfile, Postgres role bootstrap
docs/               Architecture, database, deployment, phase reports, OpenAPI
```

## Local development

Requirements: Node 22, pnpm 10, PostgreSQL 16, Redis 7.

```bash
pnpm install
# 1. create the database roles and database once (as the Postgres superuser)
sudo -u postgres env TOS_DB_NAME=tenant_os_dev TOS_OWNER_PASSWORD=... TOS_APP_PASSWORD=... TOS_SYSTEM_PASSWORD=... \
  bash infra/postgres/init-roles.sh
# 2. copy and fill in .env (see .env.example), then
pnpm build
pnpm db:migrate        # uses DATABASE_OWNER_URL
SEED_DEMO=1 pnpm db:seed
pnpm dev               # web on :3000, API on :4000
```

Demo data (`SEED_DEMO=1`): `owner@kopisenja.test` (Kopi Senja, 2 outlets) and `owner@rumahmakanlaras.test`, password from `SEED_DEMO_PASSWORD`. Platform admin: `SEED_ADMIN_EMAIL`.

## Tests

```bash
pnpm test                                   # unit + integration (needs Postgres superuser access for the throwaway test DB)
pnpm --filter @tenant-os/web test:e2e       # Playwright against a running stack (E2E_BASE_URL)
```

Integration tests create a fresh `tenant_os_test` database each run, apply every migration, and exercise the real HTTP stack. The tenant-isolation suite attacks every endpoint with another tenant's credentials and checks RLS directly in SQL.

## Deployment

See [docs/deployment.md](docs/deployment.md). Never deploy to production without explicit approval.
