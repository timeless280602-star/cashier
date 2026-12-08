# Architecture (Phase 1)

The full design is in the Phase 0 document. This file records what exists in code.

## Request path

```
browser ──► Next.js (web) ──/api/*──► NestJS API ──► PostgreSQL (tos_app, RLS)
                                         │      └──► PostgreSQL (tos_system, BYPASSRLS: auth + platform only)
                                         └─────────► Redis (rate limits, TOTP replay guard)
```

The browser only talks to the web origin; Next.js proxies `/api/*` to the API, so the session cookie is first-party (`HttpOnly`, `SameSite=Lax`, `Secure` in production) and no CORS is configured.

## Tenant isolation, layer by layer

| Layer | Mechanism | Code |
| --- | --- | --- |
| Session | Tenant comes from the server-side session, never from the request body or URL | `apps/api/src/common/auth.guard.ts` |
| Database | Every tenant table has RLS `tenant_id = app_current_tenant()`; `FORCE ROW LEVEL SECURITY`; the API role has `NOBYPASSRLS` | `packages/db/prisma/migrations/*_rls_and_grants` |
| Transaction | `runInTenant()` sets `app.tenant_id` with `set_config(..., true)` (transaction-local) | `packages/db/src/tenant-db.ts` |
| Relations | Composite foreign keys `(tenant_id, x_id)` | `packages/db/prisma/schema.prisma` |
| Columns | The API role can read only public columns of `users`, nothing of `sessions`, and cannot UPDATE/DELETE `audit_logs` | migration grants |
| Cross-tenant code | Only the auth, device sign-in and platform modules use the `tos_system` connection | `DbService.system` |

## Sessions

- Web: opaque 256-bit token in a cookie; only its SHA-256 is stored. Idle timeout 12 h, absolute 14 days (configurable).
- Devices: a POS/KDS device is registered with a one-time 8-character code (24 h). It then holds a long-lived device cookie. Staff sign in on it with a 6-digit PIN; that session is bound to the device and its outlet and is limited to `pos.access` / `kds.access`, whatever the person's role allows elsewhere.
- MFA: TOTP (RFC 6238). Secrets encrypted with AES-256-GCM (`MFA_ENCRYPTION_KEY`). Each code is accepted once.

## Permissions

Permission codes live in `packages/contracts/src/permissions.ts`. Roles store a list of codes. System roles are created for every tenant from templates; `owner` holds every permission and cannot be edited. Anyone editing roles or staff can only grant permissions they hold themselves, cannot touch the owner unless they are an owner, cannot change their own membership, and a tenant always keeps one active owner.

## Rate limits

| What | Limit |
| --- | --- |
| Login per email | 5 failures / 15 min, then 429 with `Retry-After` |
| Login per IP | 50 failures / 15 min |
| PIN per staff member | 5 failures / 15 min (reset when a manager sets a new PIN) |
| MFA verify per session | 5 failures / 15 min |
| Device activation per IP | 10 failures / 15 min |
| Registration per IP | 20 / hour |

## CSRF

State-changing requests must carry an `Origin` (or `Referer`) equal to `WEB_ORIGIN`; combined with `SameSite=Lax` cookies. Payment webhooks (Phase 2) will be mounted outside this check and verified by signature.

## Audit log

Written in the same transaction as the change it records (`AuditService.log(tx, …)`), append-only for the application. Covers sign-ins, PIN sign-ins and lockouts, MFA changes, password changes, tenant/outlet/role/member/invitation/device changes, and platform admin actions.
