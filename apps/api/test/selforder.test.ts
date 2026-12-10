/** Phase 3b: self-order from a table/counter QR, paid at the cashier (code lookup, queue, expiry). */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { priceOrder, resolveSelection } from '@tenant-os/domain';
import { Client, createApp, inviteAndAccept, registerOwner } from './helpers';
import { TEST_ENV } from './env';
import { DbService } from '../src/infra/db.service';
import { RedisService } from '../src/infra/redis.service';
import { SelfOrderService } from '../src/modules/selforder/selforder.service';

let app: INestApplication;
beforeAll(async () => {
  app = await createApp();
});
afterAll(async () => {
  await app.close();
});
// every test places orders from 127.0.0.1: start each with a clean per-IP budget
beforeEach(async () => {
  const r = app.get(RedisService).client;
  const keys = await r.keys('rl:so:*');
  if (keys.length) await r.del(...keys);
});

const PIN = '246810';

/** Coffee shop that pays first (kitchen after payment), self-order on, a table QR, a counter QR and a cashier POS. */
async function shop(opts: { kitchenTrigger?: 'on_paid' | 'on_create' } = {}) {
  const o = await registerOwner(app);
  const outlet = o.me.tenant.outlets[0].id as string;
  const kopi = (await o.c.post('/catalog/categories', { name: 'Kopi' })).body.id;
  const size = await o.c.post('/catalog/modifier-groups', {
    name: 'Ukuran',
    minSelect: 1,
    maxSelect: 1,
    options: [{ name: 'Reguler', priceDelta: 0, isDefault: true }, { name: 'Besar', priceDelta: 5000 }],
  });
  expect(size.status, JSON.stringify(size.body)).toBe(201);
  const groups = (await o.c.get('/catalog/modifier-groups')).body;
  const besar = groups[0].options.find((x: any) => x.name === 'Besar').id as string;
  const latte = (await o.c.post('/catalog/products', { name: 'Kopi Susu', sku: 'KP-01', basePrice: 28_000, categoryId: kopi, modifierGroupIds: [size.body.id] })).body.id;
  const area = (await o.c.post('/floor/areas', { outletId: outlet, name: 'Indoor' })).body.id;
  const table = (await o.c.post('/floor/tables', { areaId: area, label: 'A1', seats: 4, x: 0, y: 0, w: 2, h: 2 })).body.id as string;
  const set = await o.c.put(`/outlets/${outlet}/sales-settings`, { selfOrderEnabled: true, selfOrderExpiryMin: 10, kitchenTrigger: opts.kitchenTrigger ?? 'on_paid' });
  expect(set.status, JSON.stringify(set.body)).toBe(200);
  const tableQr = await o.c.post('/self-order/points', { outletId: outlet, tableId: table });
  expect(tableQr.status, JSON.stringify(tableQr.body)).toBe(201);
  const counterQr = (await o.c.post('/self-order/points', { outletId: outlet, tableId: null })).body;

  const cashier = await inviteAndAccept(app, o.c, 'cashier', { outletIds: [outlet] });
  await cashier.c.post('/auth/pin', { pin: PIN });
  const d = await o.c.post('/devices', { name: 'Kasir', type: 'pos', outletId: outlet });
  const pos = new Client(app);
  expect((await pos.post('/pos/activate', { code: d.body.activationCode })).status).toBe(200);
  expect((await pos.post('/pos/pin-login', { membershipId: cashier.membershipId, pin: PIN })).status).toBe(200);
  const token = (url: string) => url.split('/o/')[1]!;
  return { o, outlet, pos, table, ids: { latte, besar }, qr: { table: token(tableQr.body.url), counter: token(counterQr.url), tableId: tableQr.body.id as string } };
}

/** What the guest's phone does: read the menu, price locally, submit. Guests have no session cookie. */
async function guestOrder(token: string, cart: { productId: string; qty: number; optionIds?: string[] }[], extra: Record<string, unknown> = {}) {
  const guest = new Client(app);
  const menu = (await guest.get(`/public/so/${token}`)).body;
  const type = (extra.type as 'dine_in' | 'takeaway') ?? 'dine_in';
  // like the phone UI: options marked default are pre-selected
  const lines = cart.map((l) => {
    const p = menu.products.find((x: any) => x.id === l.productId);
    const optionIds = l.optionIds ?? p.groups.flatMap((g: any) => g.options.filter((o: any) => o.isDefault).map((o: any) => o.id));
    return { ...l, optionIds, unitPrice: resolveSelection(p.price, p.groups, optionIds).unitPrice };
  });
  const priced = priceOrder({ type, lines: lines.map((l) => ({ unitPrice: l.unitPrice, qty: l.qty })) }, menu.pricing);
  const body = { clientRef: randomUUID(), type, customerName: 'Sari', lines: lines.map(({ unitPrice: _u, ...l }) => l), expectedTotal: priced.total, ...extra };
  const res = await guest.post(`/public/so/${token}/orders`, body);
  return { res, body, guest, menu };
}

const payCash = (c: Client, id: string, amount: number) =>
  c.agent.post(`/api/v1/orders/${id}/payments`).set('Origin', TEST_ENV.WEB_ORIGIN).set('Idempotency-Key', randomUUID()).send({ method: 'cash', amount });

describe('self-order menu', () => {
  it('a QR shows the outlet menu without internal data; off by default; table QR is dine-in only', async () => {
    const s = await shop();
    const guest = new Client(app);
    const m = await guest.get(`/public/so/${s.qr.table}`);
    expect(m.status, JSON.stringify(m.body)).toBe(200);
    expect(m.headers['cache-control']).toBe('no-store');
    expect(m.body.table).toEqual({ label: 'A1' });
    expect(m.body.orderTypes).toEqual(['dine_in']);
    expect(m.body.kitchenAfterPaid).toBe(true);
    expect(m.body.expiryMin).toBe(10);
    expect(m.body.products[0]).not.toHaveProperty('sku');
    expect(JSON.stringify(m.body)).not.toContain(s.outlet); // no internal outlet id

    expect((await guest.get(`/public/so/${s.qr.counter}`)).body.orderTypes).toEqual(['dine_in', 'takeaway']);
    expect((await guest.get('/public/so/not-a-real-token-at-all-xx')).status).toBe(404);

    await s.o.c.put(`/outlets/${s.outlet}/sales-settings`, { selfOrderEnabled: false });
    const off = await guest.get(`/public/so/${s.qr.table}`);
    expect(off.status).toBe(409);
    expect(off.body.error.code).toBe('SELF_ORDER_OFF');
  });
});

describe('guest order → cashier', () => {
  it('guest orders with a server-checked total; resubmits are idempotent; the guest view has no ids or phone', async () => {
    const s = await shop();
    const { res, body, guest } = await guestOrder(s.qr.table, [{ productId: s.ids.latte, qty: 2, optionIds: [s.ids.besar] }], { customerPhone: '0812-3456-7890', note: 'Gula sedikit' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.code).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
    expect(res.body.trackToken).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(res.body.stage).toBe('awaiting_payment');
    expect(res.body.subtotal).toBe(66_000);
    expect(res.body.tableLabel).toBe('A1');
    expect(res.body.items[0].modifiers).toEqual(['Besar']);
    expect(JSON.stringify(res.body)).not.toMatch(/0812|"id"|outletId|tenantId/);
    expect(new Date(res.body.expiresAt).getTime() - Date.now()).toBeGreaterThan(9 * 60_000);

    const again = await guest.post(`/public/so/${s.qr.table}/orders`, body);
    expect(again.body.code).toBe(res.body.code);
    expect(again.body.replayed).toBe(true);

    // the price on the phone must match the server's
    const wrong = await guest.post(`/public/so/${s.qr.table}/orders`, { ...body, clientRef: randomUUID(), expectedTotal: 1000 });
    expect(wrong.status).toBe(409);
    expect(wrong.body.error.code).toBe('TOTAL_MISMATCH');
    // takeaway is not offered from a table
    expect((await guest.post(`/public/so/${s.qr.table}/orders`, { ...body, clientRef: randomUUID(), type: 'takeaway' })).body.error.code).toBe('ORDER_TYPE_NOT_ALLOWED');

    // the cashier sees it in the queue (phone masked), finds it by code and takes cash; then it goes to the kitchen
    const q = (await s.pos.get('/pos/self-orders')).body.items;
    expect(q).toHaveLength(1);
    expect(q[0]).toMatchObject({ code: res.body.code, customerName: 'Sari', tableLabel: 'A1', total: res.body.total, customerPhone: '0812••••890' });
    const floor = (await s.pos.get(`/floor?outletId=${s.outlet}`)).body;
    expect(floor[0].tables[0].selfOrdersWaiting).toBe(1);

    const found = await s.pos.get(`/pos/orders/by-code/${res.body.code.toLowerCase()}`);
    expect(found.status, JSON.stringify(found.body)).toBe(200);
    expect(found.body).toMatchObject({ channel: 'self_order', customerPhone: '081234567890', note: 'Gula sedikit', stage: 'awaiting_payment', sentToKitchenAt: null });
    const paid = await payCash(s.pos, found.body.id, 100_000);
    expect(paid.status, JSON.stringify(paid.body)).toBe(201);
    expect(paid.body.order.paymentStatus).toBe('paid');
    expect(paid.body.order.sentToKitchenAt).not.toBeNull();
    expect((await s.pos.get('/pos/self-orders')).body.items).toHaveLength(0);

    // the guest's page follows along
    const t = await new Client(app).get(`/public/track/${res.body.trackToken}`);
    expect(t.body).toMatchObject({ stage: 'queued', paymentStatus: 'paid', due: 0, code: res.body.code });
    expect(t.headers['cache-control']).toBe('no-store');
  });

  it('a QR token never reads orders; rotating a QR kills the old print; codes are per business', async () => {
    const s = await shop();
    const { res } = await guestOrder(s.qr.table, [{ productId: s.ids.latte, qty: 1 }]);
    const anon = new Client(app);
    expect((await anon.get(`/public/track/${s.qr.table}`)).status).toBe(404); // a point token is not a tracking token
    expect((await anon.get(`/public/track/${'A'.repeat(32)}`)).status).toBe(404);

    const rotated = await s.o.c.post('/self-order/points', { outletId: s.outlet, tableId: s.table });
    expect(rotated.status).toBe(201);
    expect((await anon.get(`/public/so/${s.qr.table}`)).status).toBe(404);
    expect((await anon.get(`/public/so/${rotated.body.url.split('/o/')[1]}`)).status).toBe(200);
    // the order placed before the rotation is still trackable
    expect((await anon.get(`/public/track/${res.body.trackToken}`)).status).toBe(200);

    // another business's cashier cannot find this order by its code
    const other = await shop();
    expect((await other.pos.get(`/pos/orders/by-code/${res.body.code}`)).status).toBe(404);
    // QR management is for managers, not the POS
    expect((await s.pos.post('/self-order/points', { outletId: s.outlet, tableId: null })).status).toBe(403);
    expect((await s.pos.get(`/self-order/points?outletId=${s.outlet}`)).status).toBe(403);
    const list = (await s.o.c.get(`/self-order/points?outletId=${s.outlet}`)).body;
    expect(list.tables[0]).toMatchObject({ label: 'A1', point: { id: rotated.body.id } });
    expect(list.counter.url).toContain('/o/');
  });
});

describe('expiry', () => {
  it('an unpaid self-order lapses: payment refused, the sweeper cancels it once, the guest sees "expired"', async () => {
    const s = await shop();
    const { res } = await guestOrder(s.qr.counter, [{ productId: s.ids.latte, qty: 1 }], { type: 'takeaway' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const db = app.get(DbService);
    const row = await db.system.order.findFirstOrThrow({ where: { trackToken: res.body.trackToken } });

    // the cashier opening the code holds a nearly-due order for 10 more minutes
    await db.system.order.update({ where: { id: row.id }, data: { expiresAt: new Date(Date.now() + 60_000) } });
    const held = (await s.pos.get(`/pos/orders/by-code/${res.body.code}`)).body;
    expect(new Date(held.expiresAt).getTime() - Date.now()).toBeGreaterThan(9 * 60_000);

    await db.system.order.update({ where: { id: row.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const pay = await payCash(s.pos, row.id, 100_000);
    expect(pay.status).toBe(409);
    expect(pay.body.error.code).toBe('ORDER_EXPIRED');
    expect((await s.pos.get('/pos/self-orders')).body.items).toHaveLength(0);
    expect((await new Client(app).get(`/public/track/${res.body.trackToken}`)).body.stage).toBe('expired');

    const so = app.get(SelfOrderService);
    expect(await so.sweep()).toBeGreaterThanOrEqual(1);
    const after = await db.system.order.findUniqueOrThrow({ where: { id: row.id }, include: { items: true } });
    expect(after.fulfillmentStatus).toBe('cancelled');
    expect(after.items.every((i) => i.status === 'cancelled')).toBe(true);
    expect(await db.system.auditLog.count({ where: { entityId: row.id, action: 'order.expired' } })).toBe(1);
    await so.sweep();
    expect(await db.system.auditLog.count({ where: { entityId: row.id, action: 'order.expired' } })).toBe(1);
    expect((await new Client(app).get(`/public/track/${res.body.trackToken}`)).body.stage).toBe('expired');
  });

  it('pay-later outlets cook right away, never expire, and join the open table bill', async () => {
    const s = await shop({ kitchenTrigger: 'on_create' });
    const ses = await s.pos.post('/table-sessions', { tableId: s.table, guestCount: 2 });
    expect(ses.status, JSON.stringify(ses.body)).toBe(201);
    const { res } = await guestOrder(s.qr.table, [{ productId: s.ids.latte, qty: 1 }]);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ stage: 'queued', expiresAt: null, kitchenAfterPaid: false });
    const bill = (await s.pos.get(`/table-sessions/${ses.body.id}`)).body;
    expect(bill.orders.map((o: any) => o.code)).toContain(res.body.code);
  });
});

describe('abuse limits', () => {
  it('a table QR takes at most 15 orders per 10 minutes; the counter QR is not held back by it', async () => {
    const s = await shop();
    const statuses: number[] = [];
    for (let i = 0; i < 16; i++) statuses.push((await guestOrder(s.qr.table, [{ productId: s.ids.latte, qty: 1 }])).res.status);
    expect(statuses.slice(0, 15).every((x) => x === 201)).toBe(true);
    expect(statuses[15]).toBe(429);
    expect((await guestOrder(s.qr.counter, [{ productId: s.ids.latte, qty: 1 }])).res.status).toBe(201);
  });
});
