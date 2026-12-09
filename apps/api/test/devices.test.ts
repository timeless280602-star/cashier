/** POS/KDS device registration, PIN sign-in on a shared device, and platform admin controls. */
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, createApp, inviteAndAccept, loginAs, registerOwner, setPlan } from './helpers';

let app: INestApplication;
beforeAll(async () => {
  app = await createApp();
});
afterAll(async () => {
  await app.close();
});

async function setup() {
  const o = await registerOwner(app);
  await setPlan(app, o.tenantId, 'growth');
  const outlet = o.me.tenant.outlets[0].id;
  const other = await o.c.post('/outlets', { name: 'Lain', code: 'LAIN' });
  const cashier = await inviteAndAccept(app, o.c, 'cashier', { outletIds: [outlet] });
  const manager = await inviteAndAccept(app, o.c, 'outlet_manager', { outletIds: [outlet] });
  const elsewhere = await inviteAndAccept(app, o.c, 'cashier', { outletIds: [other.body.id] });
  for (const m of [cashier, manager, elsewhere]) expect((await m.c.post('/auth/pin', { pin: '246810' })).status).toBe(200);
  const dev = await o.c.post('/devices', { name: 'Kasir Depan', type: 'pos', outletId: outlet });
  expect(dev.status).toBe(201);
  expect(dev.body.activationCode).toMatch(/^[A-Z0-9]{8}$/);
  return { o, outlet, otherOutlet: other.body.id as string, cashier, manager, elsewhere, dev: dev.body };
}

describe('device activation and PIN login', () => {
  it('activates once with the code, then lists only eligible staff', async () => {
    const s = await setup();
    const tablet = new Client(app);
    expect((await tablet.get('/pos/device')).status).toBe(401);
    expect((await tablet.post('/pos/activate', { code: 'ZZZZZZZZ' })).status).toBe(400);
    const act = await tablet.post('/pos/activate', { code: s.dev.activationCode });
    expect(act.status).toBe(200);
    expect(String(act.headers['set-cookie'])).toMatch(/tos_device=.*HttpOnly/);
    expect((await new Client(app).post('/pos/activate', { code: s.dev.activationCode })).status).toBe(400); // single use

    const info = await tablet.get('/pos/device');
    expect(info.body.outlet.id).toBe(s.outlet);
    const names = info.body.staff.map((x: any) => x.membershipId);
    expect(names).toContain(s.cashier.membershipId);
    expect(names).toContain(s.manager.membershipId);
    expect(names).not.toContain(s.elsewhere.membershipId); // other outlet
  });

  it('PIN session is scoped to the device outlet and to POS permissions only', async () => {
    const s = await setup();
    const tablet = new Client(app);
    await tablet.post('/pos/activate', { code: s.dev.activationCode });
    expect((await tablet.post('/pos/pin-login', { membershipId: s.elsewhere.membershipId, pin: '246810' })).status).toBe(401);
    const login = await tablet.post('/pos/pin-login', { membershipId: s.manager.membershipId, pin: '246810' });
    expect(login.status).toBe(200);
    const me = await tablet.get('/auth/me');
    expect(me.body.device.outletId).toBe(s.outlet);
    // device sessions are capped at POS/KDS work, plus the sales and cash approvals the manager's role holds
    expect(me.body.tenant.permissions.sort()).toEqual(['cash.manage', 'catalog.availability', 'kds.access', 'pos.access', 'pos.drawer', 'reservations.manage', 'sales.discount', 'sales.refund', 'sales.review', 'sales.void']);
    // the manager can see members on a laptop, but not from the shared tablet
    expect((await s.manager.c.get('/members')).status).toBe(200);
    expect((await tablet.get('/members')).status).toBe(403);
    expect((await tablet.get('/devices')).status).toBe(403);
    expect((await tablet.post('/auth/switch-tenant', { tenantId: s.o.tenantId })).status).toBe(403);
  });

  it('locks a PIN after 5 wrong attempts', async () => {
    const s = await setup();
    const tablet = new Client(app);
    await tablet.post('/pos/activate', { code: s.dev.activationCode });
    for (let i = 0; i < 5; i++) expect((await tablet.post('/pos/pin-login', { membershipId: s.cashier.membershipId, pin: '000000' })).status).toBe(401);
    const locked = await tablet.post('/pos/pin-login', { membershipId: s.cashier.membershipId, pin: '246810' });
    expect(locked.status).toBe(429);
    // a manager resetting the PIN clears the lock
    expect((await s.o.c.put(`/members/${s.cashier.membershipId}/pin`, { pin: '135790' })).status).toBe(200);
    expect((await tablet.post('/pos/pin-login', { membershipId: s.cashier.membershipId, pin: '135790' })).status).toBe(200);
  });

  it('revoking the device ends its sessions; archiving the outlet revokes its devices', async () => {
    const s = await setup();
    const tablet = new Client(app);
    await tablet.post('/pos/activate', { code: s.dev.activationCode });
    await tablet.post('/pos/pin-login', { membershipId: s.cashier.membershipId, pin: '246810' });
    expect((await tablet.get('/auth/me')).status).toBe(200);
    expect((await s.o.c.post(`/devices/${s.dev.id}/revoke`)).status).toBe(200);
    expect((await tablet.get('/auth/me')).status).toBe(401);
    expect((await tablet.get('/pos/device')).status).toBe(401);

    const dev2 = await s.o.c.post('/devices', { name: 'KDS', type: 'kds', outletId: s.otherOutlet });
    const kds = new Client(app);
    await kds.post('/pos/activate', { code: dev2.body.activationCode });
    expect((await kds.get('/pos/device')).status).toBe(200);
    expect((await s.o.c.post(`/outlets/${s.otherOutlet}/archive`)).status).toBe(200);
    expect((await kds.get('/pos/device')).status).toBe(401);
  });
});

describe('platform admin', () => {
  it('suspends and reactivates a tenant; members are blocked meanwhile', async () => {
    const o = await registerOwner(app);
    const admin = await loginAs(app, process.env.SEED_ADMIN_EMAIL!, process.env.SEED_ADMIN_PASSWORD!);
    const list = await admin.get(`/platform/tenants?q=${encodeURIComponent(o.me.tenant.slug)}`);
    expect(list.body.items[0]).toMatchObject({ id: o.tenantId, owner: { email: o.email }, usage: { outlets: 1, members: 1 } });
    expect((await admin.get('/platform/overview')).body.tenants).toBeGreaterThan(0);

    expect((await admin.patch(`/platform/tenants/${o.tenantId}`, { status: 'suspended' })).status).toBe(200);
    const blocked = await o.c.get('/outlets');
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('TENANT_SUSPENDED');
    expect((await admin.patch(`/platform/tenants/${o.tenantId}`, { status: 'active' })).status).toBe(200);
    expect((await o.c.get('/outlets')).status).toBe(200);
    const audit = await o.c.get('/audit-logs?action=platform.');
    expect(audit.body.items.length).toBe(2);
  });

  it('is not reachable by tenant owners', async () => {
    const o = await registerOwner(app);
    expect((await o.c.get('/platform/overview')).status).toBe(403);
    expect((await o.c.patch(`/platform/tenants/${o.tenantId}`, { status: 'suspended' })).status).toBe(403);
  });
});
