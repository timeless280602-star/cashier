/** Phase 8d: the notification centre: facts become one notification each, seen by role, outlet and mute settings. */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { priceOrder } from '@tenant-os/domain';
import { NotificationsService } from '../src/modules/notifications/notifications.service';
import { Client, createApp, inviteAndAccept, registerOwner } from './helpers';
import { TEST_ENV } from './env';

let app: INestApplication;
beforeAll(async () => {
  app = await createApp();
});
afterAll(async () => {
  await app.close();
});

const PIN = '135790';
const MGR_PIN = '864200';

async function shop() {
  const o = await registerOwner(app);
  const outlet = o.me.tenant.outlets[0].id as string;
  const product = (await o.c.post('/catalog/products', { name: 'Croissant', sku: 'NT-01', basePrice: 25_000 })).body.id as string;
  const cashier = await inviteAndAccept(app, o.c, 'cashier', { outletIds: [outlet] });
  const manager = await inviteAndAccept(app, o.c, 'outlet_manager', { outletIds: [outlet] });
  expect((await cashier.c.post('/auth/pin', { pin: PIN })).status).toBe(200);
  expect((await manager.c.post('/auth/pin', { pin: MGR_PIN })).status).toBe(200);
  const dev = await o.c.post('/devices', { name: 'Kasir Notif', type: 'pos', outletId: outlet });
  const pos = new Client(app);
  expect((await pos.post('/pos/activate', { code: dev.body.activationCode })).status).toBe(200);
  expect((await pos.post('/pos/pin-login', { membershipId: cashier.membershipId, pin: PIN })).status).toBe(200);
  const menu = (await pos.get('/pos/menu')).body;
  return { o, pos, cashier, product, menu, mgr: { membershipId: manager.membershipId, pin: MGR_PIN } };
}

const scan = () => app.get(NotificationsService).scan();

describe('notification centre', () => {
  it('a refund and a short drawer notify the owner once; the cashier sees neither; read and mute are per person', async () => {
    const s = await shop();
    const other = await registerOwner(app);
    // a cash sale, refunded with a manager's PIN
    const total = priceOrder({ type: 'takeaway', lines: [{ unitPrice: 25_000, qty: 1 }] }, s.menu.settings).total;
    const order = await s.pos.post('/orders', { clientRef: randomUUID(), type: 'takeaway', lines: [{ productId: s.product, qty: 1, optionIds: [] }], expectedTotal: total });
    expect(order.status).toBe(201);
    const pay = (await s.pos.agent.post(`/api/v1/orders/${order.body.id}/payments`).set('Origin', TEST_ENV.WEB_ORIGIN).set('Idempotency-Key', randomUUID()).send({ method: 'cash', amount: total })).status;
    expect(pay).toBe(201);
    const rf = await s.pos.agent.post(`/api/v1/orders/${order.body.id}/refunds`).set('Origin', TEST_ENV.WEB_ORIGIN).set('Idempotency-Key', randomUUID())
      .send({ amount: total, reason: 'Salah pesan', approver: s.mgr });
    expect(rf.status, JSON.stringify(rf.body)).toBe(201);
    // a drawer counted Rp5.000 short
    expect((await s.pos.post('/pos/drawer/open', { openingFloat: 100_000 })).status).toBe(201);
    const close = await s.pos.post('/pos/drawer/close', { countedCash: 95_000, note: 'Kurang kembalian', approver: s.mgr });
    expect(close.status, JSON.stringify(close.body)).toBe(200);

    await scan();
    await scan(); // the same facts never notify twice
    const list = (await s.o.c.get('/notifications')).body;
    const kinds = list.items.map((i: { kind: string }) => i.kind).sort();
    expect(kinds).toEqual(['refund', 'suspicious']);
    expect(list.unread).toBe(2);
    const drawer = list.items.find((i: { kind: string }) => i.kind === 'suspicious');
    expect(drawer).toMatchObject({ severity: 'warning', title: 'Selisih laci kurang Rp5.000', href: '/app/finance/cash', read: false });
    expect(drawer.body).toContain('Kurang kembalian');
    expect(list.items.find((i: { kind: string }) => i.kind === 'refund').href).toBe(`/app/orders?q=${order.body.code}`);

    // a cashier has no sales, cash or audit permission in the back office: nothing to see
    expect((await s.cashier.c.get('/notifications')).body).toMatchObject({ unread: 0, items: [] });
    // another business never sees them
    expect((await other.c.get('/notifications')).body.items).toEqual([]);

    // read one, then everything
    expect((await s.o.c.post('/notifications/read', { ids: [drawer.id] })).body).toEqual({ marked: 1 });
    expect((await s.o.c.get('/notifications')).body.unread).toBe(1);
    expect((await s.o.c.get('/notifications?unread=1')).body.items.map((i: { kind: string }) => i.kind)).toEqual(['refund']);
    await s.o.c.post('/notifications/read', {});
    expect((await s.o.c.get('/notifications')).body.unread).toBe(0);

    // mute refunds: they no longer show
    expect((await s.o.c.patch('/auth/me/preferences', { notifications: { mute: ['refund'] } })).status).toBe(200);
    const muted = (await s.o.c.get('/notifications')).body;
    expect(muted.mute).toEqual(['refund']);
    expect(muted.items.map((i: { kind: string }) => i.kind)).toEqual(['suspicious']);
    expect((await s.o.c.patch('/auth/me/preferences', { notifications: { mute: ['nope'] } })).status).toBe(400);
  });
});
