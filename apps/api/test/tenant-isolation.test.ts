/**
 * Cross-tenant access attempts. Tenant B's owner holds every permission inside B and tries every
 * Phase 1 endpoint against tenant A's ids. Each attempt must fail without revealing A's data.
 * The second block checks the same guarantee one layer down, directly against PostgreSQL RLS.
 */
import type { INestApplication } from '@nestjs/common';
import { Client as PgClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DbService } from '../src/infra/db.service';
import { TEST_ENV } from './env';
import { Client, createApp, inviteAndAccept, registerOwner, roleId, setPlan } from './helpers';

let app: INestApplication;
let A: Awaited<ReturnType<typeof registerOwner>>;
let B: Awaited<ReturnType<typeof registerOwner>>;
const ids: Record<string, string> = {};

beforeAll(async () => {
  app = await createApp();
  A = await registerOwner(app, { business: 'Tenant A', outlet: 'Alpha' });
  B = await registerOwner(app, { business: 'Tenant B', outlet: 'Beta' });
  await setPlan(app, A.tenantId, 'growth');
  ids.outletA = A.me.tenant.outlets[0].id;
  ids.outletB = B.me.tenant.outlets[0].id;
  ids.roleA = await roleId(A.c, 'cashier');
  const custom = await A.c.post('/roles', { name: 'Shift Lead', permissions: ['pos.access'] });
  ids.customRoleA = custom.body.id;
  const staff = await inviteAndAccept(app, A.c, 'cashier', { outletIds: [ids.outletA] });
  ids.memberA = staff.membershipId;
  const inv = await A.c.post('/invitations', { email: 'pending@a.dev', roleId: ids.roleA, outletIds: [ids.outletA] });
  ids.invitationA = inv.body.id;
  const dev = await A.c.post('/devices', { name: 'Kasir 1', type: 'pos', outletId: ids.outletA });
  ids.deviceA = dev.body.id;
});
afterAll(async () => {
  await app.close();
});

describe('API: tenant B cannot touch tenant A', () => {
  const attempts: [string, (c: Client) => Promise<{ status: number }>][] = [
    ['PATCH outlet', (c) => c.patch(`/outlets/${ids.outletA}`, { name: 'Hacked' })],
    ['archive outlet', (c) => c.post(`/outlets/${ids.outletA}/archive`)],
    ['restore outlet', (c) => c.post(`/outlets/${ids.outletA}/restore`)],
    ['PATCH member', (c) => c.patch(`/members/${ids.memberA}`, { status: 'suspended' })],
    ['PUT member pin', (c) => c.put(`/members/${ids.memberA}/pin`, { pin: '123456' })],
    ['PATCH role', (c) => c.patch(`/roles/${ids.customRoleA}`, { name: 'Pwned' })],
    ['DELETE role', (c) => c.delete(`/roles/${ids.customRoleA}`)],
    ['revoke invitation', (c) => c.post(`/invitations/${ids.invitationA}/revoke`)],
    ['revoke device', (c) => c.post(`/devices/${ids.deviceA}/revoke`)],
  ];
  for (const [name, call] of attempts)
    it(`${name} → 404`, async () => {
      const r = await call(B.c);
      expect(r.status).toBe(404);
    });

  it('cannot reference A outlets or roles from B', async () => {
    expect((await B.c.post('/devices', { name: 'X', type: 'pos', outletId: ids.outletA })).status).toBe(400);
    expect((await B.c.post('/invitations', { email: 'x@y.dev', roleId: ids.roleA, allOutlets: true })).status).toBe(400);
    const bCashier = await inviteAndAccept(app, B.c, 'cashier', { outletIds: [ids.outletB] });
    expect((await B.c.patch(`/members/${bCashier.membershipId}`, { outletIds: [ids.outletA] })).status).toBe(400);
    expect((await B.c.patch(`/members/${bCashier.membershipId}`, { roleId: ids.roleA })).status).toBe(400);
  });

  it('lists never contain A data', async () => {
    const bodies = await Promise.all(['/outlets?status=all', '/members?status=all', '/roles', '/invitations', '/devices', '/audit-logs?pageSize=100', '/tenant'].map((u) => B.c.get(u)));
    for (const r of bodies) {
      expect(r.status).toBe(200);
      const text = JSON.stringify(r.body);
      for (const [k, id] of Object.entries(ids).filter(([k]) => k !== 'outletB')) expect(text, `${r.req.path} leaks ${k}`).not.toContain(id);
      expect(text).not.toContain(A.tenantId);
    }
  });

  it('cannot switch into A, or use platform endpoints', async () => {
    expect((await B.c.post('/auth/switch-tenant', { tenantId: A.tenantId })).status).toBe(403);
    expect((await B.c.get('/platform/tenants')).status).toBe(403);
  });

  it('A data is unchanged after the attempts', async () => {
    const o = await A.c.get('/outlets');
    expect(o.body.items.find((x: any) => x.id === ids.outletA).name).toBe('Alpha');
    const m = await A.c.get('/members');
    expect(m.body.items.find((x: any) => x.id === ids.memberA).status).toBe('active');
  });
});

describe('PostgreSQL RLS (tos_app role)', () => {
  const TABLES = ['tenants', 'outlets', 'roles', 'tenant_memberships', 'membership_outlets', 'invitations', 'devices', 'audit_logs'];
  let pg: PgClient;
  beforeAll(async () => {
    pg = new PgClient({ connectionString: TEST_ENV.DATABASE_URL });
    await pg.connect();
  });
  afterAll(async () => {
    await pg.end();
  });
  const inTenant = async <T>(tenantId: string, fn: () => Promise<T>) => {
    await pg.query('BEGIN');
    await pg.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    try {
      return await fn();
    } finally {
      await pg.query('ROLLBACK');
    }
  };

  it('without a tenant context every tenant table is empty', async () => {
    for (const t of TABLES) {
      const r = await pg.query(`SELECT count(*)::int AS n FROM ${t}`);
      expect(r.rows[0].n, t).toBe(0);
    }
  });

  it('with tenant A set, only A rows are visible in every table', async () => {
    await inTenant(A.tenantId, async () => {
      for (const t of TABLES) {
        const col = t === 'tenants' ? 'id' : 'tenant_id';
        const r = await pg.query(`SELECT count(*)::int AS total, count(*) FILTER (WHERE ${col} <> $1)::int AS foreign FROM ${t}`, [A.tenantId]);
        expect(r.rows[0].foreign, t).toBe(0);
        if (t !== 'membership_outlets') expect(r.rows[0].total, t).toBeGreaterThan(0);
      }
    });
  });

  it('cannot insert a row for another tenant, or update/delete one', async () => {
    await pg.query('BEGIN');
    await pg.query(`SELECT set_config('app.tenant_id', $1, true)`, [A.tenantId]);
    await expect(pg.query(`INSERT INTO outlets (id, tenant_id, code, name, updated_at) VALUES (gen_random_uuid(), $1, 'EVIL', 'x', now())`, [B.tenantId])).rejects.toThrow(/row-level security/);
    await pg.query('ROLLBACK');
    await inTenant(A.tenantId, async () => {
      const u = await pg.query(`UPDATE outlets SET name = 'x' WHERE id = $1`, [ids.outletB]);
      expect(u.rowCount).toBe(0);
      const d = await pg.query(`DELETE FROM roles WHERE tenant_id = $1`, [B.tenantId]);
      expect(d.rowCount).toBe(0);
    });
  });

  it('composite foreign keys stop cross-tenant links even with BYPASSRLS', async () => {
    const sys = app.get(DbService).system;
    await expect(
      sys.membershipOutlet.create({ data: { tenantId: A.tenantId, membershipId: ids.memberA, outletId: ids.outletB } }),
    ).rejects.toThrow();
  });

  it('the app role cannot read password hashes, sessions, or rewrite the audit log', async () => {
    await expect(pg.query('SELECT password_hash FROM users LIMIT 1')).rejects.toThrow(/permission denied/);
    await expect(pg.query('SELECT * FROM sessions LIMIT 1')).rejects.toThrow(/permission denied/);
    await inTenant(A.tenantId, async () => {
      await expect(pg.query(`UPDATE audit_logs SET action = 'x'`)).rejects.toThrow(/permission denied/);
    });
    await inTenant(A.tenantId, async () => {
      await expect(pg.query(`DELETE FROM audit_logs`)).rejects.toThrow(/permission denied/);
    });
  });

  it('every table with a tenant_id has forced row-level security and a policy (sessions are system-only)', async () => {
    const r = await pg.query(`
      SELECT c.relname AS t, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced, (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policies
      FROM pg_class c
      WHERE c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace
        AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped)`);
    expect(r.rows.length).toBeGreaterThan(40);
    const unsafe = r.rows.filter((x: any) => x.t !== 'sessions' && !(x.rls && x.forced && x.policies > 0)).map((x: any) => x.t);
    expect(unsafe).toEqual([]);
  });

  it('the stock ledger, receipts and recipe versions are append-only for the app role', async () => {
    for (const t of ['stock_movements', 'goods_receipt_lines', 'recipe_versions', 'recipe_lines'])
      await inTenant(A.tenantId, async () => {
        await expect(pg.query(`UPDATE ${t} SET tenant_id = tenant_id`), t).rejects.toThrow(/permission denied/);
      });
    await inTenant(A.tenantId, async () => {
      await expect(pg.query(`DELETE FROM stock_movements`)).rejects.toThrow(/permission denied/);
    });
  });

  it('a transaction-local tenant setting does not leak to the next transaction on the same connection', async () => {
    await inTenant(A.tenantId, async () => undefined);
    const r = await pg.query(`SELECT count(*)::int AS n FROM outlets`);
    expect(r.rows[0].n).toBe(0);
  });
});
