/** Role permissions, outlet scoping, and privilege-escalation attempts inside one tenant. */
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp, inviteAndAccept, registerOwner, roleId } from './helpers';

let app: INestApplication;
beforeAll(async () => {
  app = await createApp();
});
afterAll(async () => {
  await app.close();
});

describe('Phase 1 acceptance: owner, two outlets, cashier on one outlet', () => {
  it('runs the full scenario', async () => {
    const owner = await registerOwner(app, { business: 'Kopi Senja Uji', outlet: 'Kemang' });
    const kemang = owner.me.tenant.outlets[0].id;

    // Starter plan allows 1 outlet; the second is refused until the plan changes.
    const refused = await owner.c.post('/outlets', { name: 'Senopati', code: 'SNP' });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('PLAN_LIMIT');

    const admin = await (await import('./helpers')).loginAs(app, process.env.SEED_ADMIN_EMAIL!, process.env.SEED_ADMIN_PASSWORD!);
    const plans = await admin.get('/platform/plans');
    const growth = plans.body.find((p: any) => p.code === 'growth');
    expect((await admin.patch(`/platform/tenants/${owner.tenantId}`, { planId: growth.id })).status).toBe(200);

    const sen = await owner.c.post('/outlets', { name: 'Senopati', code: 'snp' });
    expect(sen.status).toBe(201);
    expect(sen.body.code).toBe('SNP');
    expect((await owner.c.post('/outlets', { name: 'Dup', code: 'SNP' })).status).toBe(409);

    const cashier = await inviteAndAccept(app, owner.c, 'cashier', { outletIds: [kemang] });
    expect(cashier.me.tenant.role.key).toBe('cashier');
    expect(cashier.me.tenant.outlets.map((o: any) => o.id)).toEqual([kemang]);
    const outlets = await cashier.c.get('/outlets');
    expect(outlets.body.items.map((o: any) => o.id)).toEqual([kemang]);
    expect((await cashier.c.get('/members')).status).toBe(403);
    expect((await cashier.c.post('/outlets', { name: 'X', code: 'XX' })).status).toBe(403);
    expect((await cashier.c.patch(`/outlets/${sen.body.id}`, { name: 'X' })).status).toBe(403);

    const audit = await owner.c.get('/audit-logs?pageSize=50');
    const actions = audit.body.items.map((a: any) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['tenant.created', 'outlet.created', 'invitation.created', 'invitation.accepted', 'platform.tenant_updated']));
  });
});

describe('privilege escalation', () => {
  let owner: Awaited<ReturnType<typeof registerOwner>>;
  let lead: Awaited<ReturnType<typeof inviteAndAccept>>;
  let ownerMembershipId: string;
  let outlet: string;

  beforeAll(async () => {
    owner = await registerOwner(app);
    outlet = owner.me.tenant.outlets[0].id;
    // A custom role that may manage staff but not devices, roles, or settings. It holds every
    // cashier permission, so inviting a cashier is not an escalation.
    const r = await owner.c.post('/roles', { name: 'Supervisor', permissions: ['member.read', 'member.manage', 'pos.access', 'catalog.availability', 'reservations.manage', 'pos.drawer'] });
    expect(r.status).toBe(201);
    const email = `sup${Date.now()}@test.dev`;
    const inv = await owner.c.post('/invitations', { email, roleId: r.body.id, outletIds: [outlet] });
    const { Client } = await import('./helpers');
    const c = new Client(app);
    const acc = await c.post(`/invitations/token/${inv.body.link.split('/invite/')[1]}/accept`, { name: 'Sup', password: 'kopisusu-12345' });
    lead = { c, email, membershipId: acc.body.membershipId, me: (await c.get('/auth/me')).body };
    const members = await owner.c.get('/members');
    ownerMembershipId = members.body.items.find((m: any) => m.isSelf).id;
  });

  it('cannot invite someone with a role above its own', async () => {
    for (const key of ['owner', 'outlet_manager', 'auditor']) {
      const r = await lead.c.post('/invitations', { email: `x${key}@t.dev`, roleId: await roleId(owner.c, key), outletIds: [outlet] });
      expect(r.status, key).toBe(403);
    }
    expect((await lead.c.post('/invitations', { email: 'ok@t.dev', roleId: await roleId(owner.c, 'cashier'), outletIds: [outlet] })).status).toBe(201);
  });

  it('cannot grant all-outlet access when limited to one outlet', async () => {
    const r = await lead.c.post('/invitations', { email: 'all@t.dev', roleId: await roleId(owner.c, 'cashier'), allOutlets: true });
    expect(r.status).toBe(403);
  });

  it('cannot change the owner, or promote a cashier to owner', async () => {
    expect((await lead.c.patch(`/members/${ownerMembershipId}`, { status: 'suspended' })).status).toBe(403);
    expect((await lead.c.put(`/members/${ownerMembershipId}/pin`, { pin: '111111' })).status).toBe(403);
    const cashier = await inviteAndAccept(app, owner.c, 'cashier', { outletIds: [outlet] });
    expect((await lead.c.patch(`/members/${cashier.membershipId}`, { roleId: await roleId(owner.c, 'owner') })).status).toBe(403);
  });

  it('cannot edit its own role or membership', async () => {
    expect((await lead.c.patch(`/members/${lead.membershipId}`, { allOutlets: true })).status).toBe(403);
    expect((await lead.c.post('/roles', { name: 'Mine', permissions: ['member.read'] })).status).toBe(403); // no role.manage
  });

  it('owners cannot change themselves; a second owner can demote the first', async () => {
    expect((await owner.c.patch(`/members/${ownerMembershipId}`, { status: 'suspended' })).status).toBe(403); // self
    const second = await inviteAndAccept(app, owner.c, 'owner', { allOutlets: true });
    // second owner tries to demote the first: allowed, because one active owner remains
    const r = await second.c.patch(`/members/${ownerMembershipId}`, { roleId: await roleId(owner.c, 'cashier'), allOutlets: false, outletIds: [outlet] });
    expect(r.status).toBe(200);
  });

  it('suspending a member ends their sessions immediately', async () => {
    const o = await registerOwner(app);
    const c = await inviteAndAccept(app, o.c, 'cashier', { outletIds: [o.me.tenant.outlets[0].id] });
    expect((await c.c.get('/outlets')).status).toBe(200);
    expect((await o.c.patch(`/members/${c.membershipId}`, { status: 'suspended' })).status).toBe(200);
    expect((await c.c.get('/outlets')).status).toBe(401);
    expect((await o.c.patch(`/members/${c.membershipId}`, { status: 'active' })).status).toBe(200);
  });

  it('role editing is limited to permissions the editor holds', async () => {
    const o = await registerOwner(app);
    const mgr = await inviteAndAccept(app, o.c, 'outlet_manager', { outletIds: [o.me.tenant.outlets[0].id] });
    // grant the manager role.manage through a custom role, but without tenant.settings.manage
    const r = await o.c.post('/roles', { name: 'Role Admin', permissions: ['role.manage', 'member.read', 'member.manage'] });
    expect((await o.c.patch(`/members/${mgr.membershipId}`, { roleId: r.body.id })).status).toBe(200);
    const evil = await mgr.c.post('/roles', { name: 'Evil', permissions: ['tenant.settings.manage'] });
    expect(evil.status).toBe(403);
    const cashierRole = await roleId(o.c, 'cashier');
    expect((await mgr.c.patch(`/roles/${cashierRole}`, { permissions: ['pos.access', 'device.manage'] })).status).toBe(403);
    expect((await mgr.c.patch(`/roles/${await roleId(o.c, 'owner')}`, { name: 'Boss' })).status).toBe(403);
    expect((await mgr.c.patch(`/roles/${r.body.id}`, { permissions: ['role.manage'] })).status).toBe(403); // own role
  });

  it('unknown permissions are rejected', async () => {
    const r = await owner.c.post('/roles', { name: 'Bad', permissions: ['finance.everything'] });
    expect([400, 403]).toContain(r.status);
  });
});

describe('invitations', () => {
  it('can be used once, can be revoked, and existing accounts must sign in first', async () => {
    const o = await registerOwner(app);
    const outlet = o.me.tenant.outlets[0].id;
    const cashierRole = await roleId(o.c, 'cashier');
    const { Client } = await import('./helpers');

    const inv = await o.c.post('/invitations', { email: 'once@t.dev', roleId: cashierRole, outletIds: [outlet] });
    const token = inv.body.link.split('/invite/')[1];
    const pv = await new Client(app).get(`/invitations/token/${token}`);
    expect(pv.body).toMatchObject({ email: 'once@t.dev', accountExists: false, roleName: 'Cashier' });
    expect((await new Client(app).post(`/invitations/token/${token}/accept`, { name: 'Once', password: 'kopisusu-12345' })).status).toBe(200);
    expect((await new Client(app).post(`/invitations/token/${token}/accept`, { name: 'Twice', password: 'kopisusu-12345' })).status).toBe(404);

    const inv2 = await o.c.post('/invitations', { email: 'gone@t.dev', roleId: cashierRole, outletIds: [outlet] });
    expect((await o.c.post(`/invitations/${inv2.body.id}/revoke`)).status).toBe(200);
    expect((await new Client(app).get(`/invitations/token/${inv2.body.link.split('/invite/')[1]}`)).status).toBe(404);

    // an existing user of another tenant
    const other = await registerOwner(app);
    const inv3 = await o.c.post('/invitations', { email: other.email, roleId: cashierRole, outletIds: [outlet] });
    const t3 = inv3.body.link.split('/invite/')[1];
    const anon = await new Client(app).post(`/invitations/token/${t3}/accept`, {});
    expect(anon.status).toBe(401);
    expect(anon.body.error.code).toBe('LOGIN_REQUIRED');
    const ok = await other.c.post(`/invitations/token/${t3}/accept`, {});
    expect(ok.status).toBe(200);
    const me = await other.c.get('/auth/me');
    expect(me.body.memberships).toHaveLength(2);
    expect(me.body.tenant.id).toBe(o.tenantId);
    expect((await other.c.post('/auth/switch-tenant', { tenantId: other.tenantId })).status).toBe(200);

    expect((await o.c.post('/invitations', { email: other.email, roleId: cashierRole, outletIds: [outlet] })).status).toBe(409);
  });
});
