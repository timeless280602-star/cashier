/** Phase 3: KDS routing and real-time, item-derived Ready, tables (one open session), split & merge bills, reservations. */
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { io as connect, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { priceOrder } from '@tenant-os/domain';
import { Client, createApp, inviteAndAccept, registerOwner } from './helpers';
import { TEST_ENV } from './env';
import { DbService } from '../src/infra/db.service';

let app: INestApplication;
let base: string;
beforeAll(async () => {
  app = await createApp();
  await new Promise<void>((r) => app.getHttpServer().listen(0, r));
  base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
});
afterAll(async () => {
  await app.close();
});

const PIN = '246810';

/** Restaurant: Kopi → Bar, Makanan → Kitchen (default), kitchen on order creation, two tables, a cashier POS and a Bar KDS. */
async function restaurant() {
  const o = await registerOwner(app);
  const outlet = o.me.tenant.outlets[0].id as string;
  await o.c.put(`/outlets/${outlet}/sales-settings`, { kitchenTrigger: 'on_create' });
  const kopi = (await o.c.post('/catalog/categories', { name: 'Kopi' })).body.id;
  const makanan = (await o.c.post('/catalog/categories', { name: 'Makanan' })).body.id;
  const mk = async (b: object) => (await o.c.post('/catalog/products', b)).body.id as string;
  const latte = await mk({ name: 'Kopi Susu', sku: 'KP-01', basePrice: 28_000, categoryId: kopi });
  const nasi = await mk({ name: 'Nasi Goreng', sku: 'MK-01', basePrice: 38_000, categoryId: makanan });
  const bar = await o.c.post('/stations', { outletId: outlet, name: 'Bar', kind: 'bar', categoryIds: [kopi] });
  expect(bar.status, JSON.stringify(bar.body)).toBe(201);
  const kitchen = await o.c.post('/stations', { outletId: outlet, name: 'Dapur', kind: 'kitchen', isDefault: true });
  const area = (await o.c.post('/floor/areas', { outletId: outlet, name: 'Indoor' })).body.id;
  const t1 = (await o.c.post('/floor/tables', { areaId: area, label: 'A1', seats: 4, x: 0, y: 0, w: 2, h: 2 })).body.id;
  const t2 = (await o.c.post('/floor/tables', { areaId: area, label: 'A2', seats: 2, x: 3, y: 0, w: 2, h: 2 })).body.id;

  const cashier = await inviteAndAccept(app, o.c, 'cashier', { outletIds: [outlet] });
  const barista = await inviteAndAccept(app, o.c, 'barista', { outletIds: [outlet] });
  await cashier.c.post('/auth/pin', { pin: PIN });
  await barista.c.post('/auth/pin', { pin: PIN });
  const device = async (type: 'pos' | 'kds', who: string, name: string) => {
    const d = await o.c.post('/devices', { name, type, outletId: outlet });
    const c = new Client(app);
    expect((await c.post('/pos/activate', { code: d.body.activationCode })).status).toBe(200);
    expect((await c.post('/pos/pin-login', { membershipId: who, pin: PIN })).status).toBe(200);
    return { c, id: d.body.id as string };
  };
  const pos = await device('pos', cashier.membershipId, 'Kasir');
  const pos2 = await device('pos', cashier.membershipId, 'Kasir 2');
  const kdsBar = await device('kds', barista.membershipId, 'Layar Bar');
  expect((await o.c.patch(`/devices/${kdsBar.id}/station`, { stationId: bar.body.id })).status).toBe(200);
  return { o, outlet, pos: pos.c, pos2: pos2.c, kdsBar: kdsBar.c, ids: { latte, nasi }, stations: { bar: bar.body.id as string, kitchen: kitchen.body.id as string }, tables: { t1, t2 } };
}

async function order(pos: Client, lines: { productId: string; qty: number }[], extra: Record<string, unknown> = {}) {
  const menu = (await pos.get('/pos/menu')).body;
  const type = (extra.type as any) ?? 'dine_in';
  const priced = priceOrder({ type, lines: lines.map((l) => ({ unitPrice: menu.products.find((p: any) => p.id === l.productId).price, qty: l.qty })) }, menu.settings);
  const r = await pos.post('/orders', { clientRef: randomUUID(), type, lines: lines.map((l) => ({ ...l, optionIds: [] })), expectedTotal: priced.total, ...extra });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body;
}

function socketFor(c: Client, headers: Record<string, string> = { Origin: TEST_ENV.WEB_ORIGIN! }, transports = ['websocket']): Promise<Socket> {
  // reuse the HTTP session cookie of this client
  const jar = (c.agent as any).jar;
  const cookie = jar.getCookies({ domain: '127.0.0.1', path: '/', secure: false, script: false }).toValueString?.() ?? '';
  return new Promise((resolve, reject) => {
    const s = connect(base, { path: '/api/v1/rt', addTrailingSlash: false, transports, extraHeaders: { ...headers, Cookie: cookie }, reconnection: false });
    s.on('connect', () => resolve(s));
    s.on('connect_error', reject);
  });
}

describe('real-time connection', () => {
  it('only the web app itself may open a socket, and only with a session', async () => {
    const r = await restaurant();
    await expect(socketFor(r.kdsBar, { Origin: 'https://evil.example' })).rejects.toBeTruthy();
    // a same-origin long-polling handshake carries no Origin; the browser marks it same-origin
    (await socketFor(r.kdsBar, { 'Sec-Fetch-Site': 'same-origin' }, ['polling'])).close();
    await expect(socketFor(r.kdsBar, { 'Sec-Fetch-Site': 'cross-site' }, ['polling'])).rejects.toBeTruthy();
    await expect(socketFor(new Client(app), { Origin: TEST_ENV.WEB_ORIGIN! })).rejects.toBeTruthy();
  });
});

describe('KDS routing and real-time', () => {
  it('drinks go to the Bar, food to the Kitchen; the Bar screen hears about a new order in < 2 s', async () => {
    const r = await restaurant();
    const sock = await socketFor(r.kdsBar);
    const heard = new Promise<number>((resolve) => {
      const t0 = Date.now();
      sock.on('changed', (e: { topic: string }) => e.topic === 'kds' && resolve(Date.now() - t0));
    });
    const o = await order(r.pos, [{ productId: r.ids.latte, qty: 2 }, { productId: r.ids.nasi, qty: 1 }], { tableLabel: '5' });
    expect(await heard).toBeLessThan(2000);
    sock.close();

    expect(o.items.find((i: any) => i.name === 'Kopi Susu').stationId).toBe(r.stations.bar);
    expect(o.items.find((i: any) => i.name === 'Nasi Goreng').stationId).toBe(r.stations.kitchen);
    // the Bar screen (station-bound device) sees only drinks
    const bar = (await r.kdsBar.get('/kds')).body;
    expect(bar.active).toHaveLength(1);
    expect(bar.active[0].items.map((i: any) => i.name)).toEqual(['Kopi Susu']);
    // the owner can look at the kitchen station from the back office
    const kitchen = (await r.o.c.get(`/kds?outletId=${r.outlet}&stationId=${r.stations.kitchen}`)).body;
    expect(kitchen.active[0].items.map((i: any) => i.name)).toEqual(['Nasi Goreng']);
  });

  it('an order is Ready only when every relevant item is ready; a station screen cannot bump another station', async () => {
    const r = await restaurant();
    const o = await order(r.pos, [{ productId: r.ids.latte, qty: 1 }, { productId: r.ids.nasi, qty: 1 }]);
    const nasi = o.items.find((i: any) => i.name === 'Nasi Goreng');
    expect((await r.kdsBar.post(`/kds/items/${nasi.id}`, { status: 'ready' })).status).toBe(403);

    const b1 = await r.kdsBar.post(`/kds/orders/${o.id}`, { status: 'ready' }); // the whole Bar ticket
    expect(b1.body.fulfillment).toBe('preparing');
    expect((await r.kdsBar.get('/kds')).body.recall).toHaveLength(1); // bumped ticket goes to recall
    const b2 = await r.pos.post(`/kds/items/${nasi.id}`, { status: 'preparing' });
    expect(b2.body.fulfillment).toBe('preparing');
    const b3 = await r.pos.post(`/kds/items/${nasi.id}`, { status: 'ready' });
    expect(b3.body.fulfillment).toBe('ready');
    const after = (await r.pos.get(`/orders/${o.id}`)).body;
    expect(after.fulfillmentStatus).toBe('ready');
    expect(after.items.every((i: any) => i.status === 'ready')).toBe(true);
    // recall the drink: back to preparing → the order is no longer ready
    const latte = o.items.find((i: any) => i.name === 'Kopi Susu');
    expect((await r.kdsBar.post(`/kds/items/${latte.id}`, { status: 'preparing' })).body.fulfillment).toBe('preparing');
  });

  it('tickets forgotten for more than 12 hours drop off the screens', async () => {
    const r = await restaurant();
    const old = await order(r.pos, [{ productId: r.ids.latte, qty: 1 }], { tableLabel: '1' });
    const fresh = await order(r.pos, [{ productId: r.ids.latte, qty: 1 }], { tableLabel: '2' });
    await app.get(DbService).system.order.update({ where: { id: old.id }, data: { sentToKitchenAt: new Date(Date.now() - 13 * 3_600_000) } });
    const ids = (await r.kdsBar.get('/kds')).body.active.map((t: any) => t.orderId);
    expect(ids).toContain(fresh.id);
    expect(ids).not.toContain(old.id);
  });

  it('on-paid outlets send nothing to the kitchen until the order is paid', async () => {
    const r = await restaurant();
    await r.o.c.put(`/outlets/${r.outlet}/sales-settings`, { kitchenTrigger: 'on_paid' });
    const o = await order(r.pos, [{ productId: r.ids.latte, qty: 1 }], { type: 'takeaway' });
    expect(o.items[0].stationId).toBeNull();
    expect((await r.kdsBar.get('/kds')).body.active).toHaveLength(0);
    await r.pos.agent.post(`/api/v1/orders/${o.id}/payments`).set('Origin', TEST_ENV.WEB_ORIGIN!).set('Idempotency-Key', randomUUID()).send({ method: 'cash', amount: 100_000 });
    expect((await r.kdsBar.get('/kds')).body.active).toHaveLength(1);
  });
});

describe('tables', () => {
  it('two devices opening the same table at once: one succeeds, the other gets a conflict', async () => {
    const r = await restaurant();
    const [a, b] = await Promise.all([
      r.pos.post('/table-sessions', { tableId: r.tables.t1, guestCount: 2 }),
      r.pos2.post('/table-sessions', { tableId: r.tables.t1, guestCount: 3 }),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect([a, b].find((x) => x.status === 409)!.body.error.code).toBe('TABLE_OCCUPIED');
    const floor = (await r.pos.get('/floor')).body;
    const t1 = floor[0].tables.find((t: any) => t.label === 'A1');
    expect(t1.session.guestCount).toBeGreaterThan(1);
    expect(floor[0].tables.find((t: any) => t.label === 'A2').session).toBeNull();
  });

  it('rounds on one table, split and merge bills with exact totals, then close after payment', async () => {
    const r = await restaurant();
    const ses = (await r.pos.post('/table-sessions', { tableId: r.tables.t1, guestCount: 3 })).body;
    const round1 = await order(r.pos, [{ productId: r.ids.latte, qty: 3 }, { productId: r.ids.nasi, qty: 2 }], { tableSessionId: ses.id });
    const round2 = await order(r.pos, [{ productId: r.ids.latte, qty: 1 }], { tableSessionId: ses.id, discount: { type: 'percent', value: 10 } }).catch(() => null);
    expect(round1.tableLabel).toBe('A1');
    expect(round2).toBeNull(); // cashier discount needs a manager — not part of this scenario
    const round2b = await order(r.pos, [{ productId: r.ids.latte, qty: 1 }], { tableSessionId: ses.id });

    // split: one guest pays for 1 Kopi Susu + 1 Nasi Goreng separately
    const latteLine = round1.items.find((i: any) => i.name === 'Kopi Susu');
    const nasiLine = round1.items.find((i: any) => i.name === 'Nasi Goreng');
    const sp = await r.pos.post(`/orders/${round1.id}/split`, { items: [{ itemId: latteLine.id, qty: 1 }, { itemId: nasiLine.id, qty: 1 }] });
    expect(sp.status, JSON.stringify(sp.body)).toBe(201);
    const settings = (await r.pos.get('/pos/menu')).body.settings;
    const expected = (lines: [number, number][]) => priceOrder({ type: 'dine_in', lines: lines.map(([unitPrice, qty]) => ({ unitPrice, qty })) }, settings).total;
    expect(sp.body.from.total).toBe(expected([[28_000, 2], [38_000, 1]]));
    expect(sp.body.to.total).toBe(expected([[28_000, 1], [38_000, 1]]));
    expect(sp.body.to.tableSessionId).toBe(ses.id);
    // kitchen state travels with the items
    expect(sp.body.to.items.map((i: any) => i.stationId).sort()).toEqual([r.stations.bar, r.stations.kitchen].sort());

    // merge round 2 into the remainder of round 1: one bill
    const mg = await r.pos.post(`/orders/${round1.id}/merge`, { orderIds: [round2b.id] });
    expect(mg.status, JSON.stringify(mg.body)).toBe(200);
    expect(mg.body.total).toBe(expected([[28_000, 2], [38_000, 1], [28_000, 1]]));
    expect((await r.pos.get(`/orders/${round2b.id}`)).body).toMatchObject({ fulfillmentStatus: 'cancelled', total: 0 });

    let bill = (await r.pos.get(`/table-sessions/${ses.id}`)).body;
    expect(bill.bill.due).toBe(mg.body.total + sp.body.to.total);
    expect((await r.pos.post(`/table-sessions/${ses.id}/close`)).body.error.code).toBe('TABLE_HAS_DUE');
    const pay = (id: string, amount: number) => r.pos.agent.post(`/api/v1/orders/${id}/payments`).set('Origin', TEST_ENV.WEB_ORIGIN!).set('Idempotency-Key', randomUUID()).send({ method: 'cash', amount });
    await pay(round1.id, mg.body.total);
    await pay(sp.body.to.id, sp.body.to.total);
    // a paid bill can no longer be split or merged
    expect((await r.pos.post(`/orders/${round1.id}/split`, { items: [{ itemId: latteLine.id, qty: 1 }] })).body.error.code).toBe('ORDER_HAS_PAYMENTS');
    bill = (await r.pos.get(`/table-sessions/${ses.id}`)).body;
    expect(bill.bill.due).toBe(0);
    expect((await r.pos.post(`/table-sessions/${ses.id}/close`)).status).toBe(200);
    expect((await r.pos.get('/floor')).body[0].tables.find((t: any) => t.label === 'A1').session).toBeNull();
    expect((await r.pos.get(`/orders/${round1.id}`)).body.fulfillmentStatus).toBe('completed');
  });

  it('move to a free table, merge two occupied tables', async () => {
    const r = await restaurant();
    const s1 = (await r.pos.post('/table-sessions', { tableId: r.tables.t1, guestCount: 2 })).body;
    await order(r.pos, [{ productId: r.ids.nasi, qty: 1 }], { tableSessionId: s1.id });
    const moved = await r.pos.post(`/table-sessions/${s1.id}/move`, { toTableId: r.tables.t2 });
    expect(moved.body.table.label).toBe('A2');
    expect(moved.body.orders[0].tableLabel).toBe('A2');
    const s2 = (await r.pos.post('/table-sessions', { tableId: r.tables.t1, guestCount: 2 })).body;
    expect((await r.pos.post(`/table-sessions/${s2.id}/move`, { toTableId: r.tables.t2 })).body.error.code).toBe('TABLE_OCCUPIED');
    await order(r.pos, [{ productId: r.ids.latte, qty: 2 }], { tableSessionId: s2.id });
    const merged = await r.pos.post(`/table-sessions/${s2.id}/merge`, { intoSessionId: s1.id });
    expect(merged.body.guestCount).toBe(4);
    expect(merged.body.orders).toHaveLength(2);
    expect(merged.body.orders.every((o: any) => o.tableLabel === 'A2')).toBe(true);
  });
});

describe('reservations', () => {
  it('a table cannot be booked twice for overlapping times; seating opens the table', async () => {
    const r = await restaurant();
    const at = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
    const a = await r.pos.post('/reservations', { outletId: r.outlet, tableId: r.tables.t1, customerName: 'Rani', partySize: 4, startsAt: at(1), durationMin: 90 });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    const clash = await r.pos.post('/reservations', { outletId: r.outlet, tableId: r.tables.t1, customerName: 'Dimas', partySize: 2, startsAt: at(2), durationMin: 60 });
    expect(clash.body.error.code).toBe('TABLE_BOOKED');
    const later = await r.pos.post('/reservations', { outletId: r.outlet, tableId: r.tables.t1, customerName: 'Dimas', partySize: 2, startsAt: at(3), durationMin: 60 });
    expect(later.status).toBe(201);
    // cancelling frees the slot
    await r.pos.patch(`/reservations/${later.body.id}`, { status: 'cancelled' });
    expect((await r.pos.post('/reservations', { outletId: r.outlet, tableId: r.tables.t1, customerName: 'Sari', partySize: 2, startsAt: at(3), durationMin: 60 })).status).toBe(201);
    expect((await r.pos.get('/floor')).body[0].tables.find((t: any) => t.label === 'A1').reservation.customerName).toBe('Rani');

    const seated = await r.pos.post('/table-sessions', { tableId: r.tables.t1, guestCount: 4, reservationId: a.body.id });
    expect(seated.status).toBe(201);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date(a.body.startsAt));
    const list = (await r.pos.get(`/reservations?outletId=${r.outlet}&date=${today}`)).body;
    expect(list.find((x: any) => x.id === a.body.id)).toMatchObject({ status: 'seated', sessionId: seated.body.id, tableLabel: 'A1' });
  });
});

describe('tenant isolation (Phase 3 tables)', () => {
  it('another business cannot see or open my tables, stations, or reservations', async () => {
    const r = await restaurant();
    const x = await registerOwner(app);
    expect((await x.c.post('/table-sessions', { tableId: r.tables.t1, guestCount: 1 })).status).toBe(404);
    expect((await x.c.get(`/floor?outletId=${r.outlet}`)).status).toBe(404);
    expect((await x.c.get(`/stations?outletId=${r.outlet}`)).status).toBe(404);
    expect((await x.c.get(`/kds?outletId=${r.outlet}`)).status).toBe(404);
    expect((await x.c.get(`/reservations?outletId=${r.outlet}&date=2026-12-09`)).status).toBe(404);
    expect((await x.c.post(`/floor/areas`, { outletId: r.outlet, name: 'Hack' })).status).toBe(404);
    expect((await x.c.patch(`/stations/${r.stations.bar}`, { name: 'x' })).status).toBe(404);
    const xo = x.me.tenant.outlets[0].id;
    expect((await x.c.post('/stations', { outletId: xo, name: 'Bar', kind: 'bar', categoryIds: [] })).status).toBe(201);
    expect((await x.c.get(`/kds?outletId=${xo}`)).body.active).toEqual([]);
  });
});
