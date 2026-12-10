/**
 * Phase 8: cash sales the till made while offline, synced later.
 * Acceptance: "Transaksi tunai offline tersinkron tanpa duplikat setelah 3 kali putus-sambung".
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clockAt, priceOrder, resolveSelection } from '@tenant-os/domain';
import { DbService } from '../src/infra/db.service';
import { FinancePoster } from '../src/modules/finance/journal.service';
import { Client, createApp, inviteAndAccept, registerOwner } from './helpers';
import { TEST_ENV } from './env';

let app: INestApplication;
beforeAll(async () => {
  app = await createApp();
});
afterAll(async () => {
  await app.close();
});

const PIN = '246810';
const HOUR = 3_600_000;

async function shop() {
  const o = await registerOwner(app);
  const outlet = o.me.tenant.outlets[0].id as string;
  const kopi = (await o.c.post('/catalog/categories', { name: 'Kopi' })).body.id;
  const suhu = await o.c.post('/catalog/modifier-groups', {
    name: 'Suhu',
    minSelect: 1,
    maxSelect: 1,
    options: [{ name: 'Panas', priceDelta: 0, isDefault: true }, { name: 'Es', priceDelta: 2000 }],
  });
  const mk = async (b: object) => {
    const r = await o.c.post('/catalog/products', b);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.id as string;
  };
  const americano = await mk({ name: 'Americano', sku: 'KP-01', basePrice: 22_000, categoryId: kopi, modifierGroupIds: [suhu.body.id] });
  const croissant = await mk({ name: 'Butter Croissant', sku: 'PS-01', basePrice: 25_000, categoryId: kopi });
  const groups = (await o.c.get('/catalog/modifier-groups')).body;
  const opt = (n: string) => groups.find((g: any) => g.id === suhu.body.id).options.find((x: any) => x.name === n).id as string;
  const es = opt('Es');
  const panas = opt('Panas');

  const cashier = await inviteAndAccept(app, o.c, 'cashier', { outletIds: [outlet] });
  const manager = await inviteAndAccept(app, o.c, 'outlet_manager', { outletIds: [outlet] });
  expect((await cashier.c.post('/auth/pin', { pin: PIN })).status).toBe(200);
  const dev = await o.c.post('/devices', { name: 'Kasir Depan', type: 'pos', outletId: outlet });
  const pos = new Client(app);
  expect((await pos.post('/pos/activate', { code: dev.body.activationCode })).status).toBe(200);
  expect((await pos.post('/pos/pin-login', { membershipId: cashier.membershipId, pin: PIN })).status).toBe(200);
  // what the till cached while it was still online
  const menu = (await pos.get('/pos/menu')).body;
  return { o, outlet, pos, cashier, manager, deviceId: dev.body.id as string, menu, ids: { americano, croissant }, es, panas };
}
type Shop = Awaited<ReturnType<typeof shop>>;

let seq = 0;
/** What the till queues: the sale priced from its cached menu with the shared domain package, paid in cash. */
function sale(s: Shop, cart: { productId: string; qty: number; optionIds?: string[]; discount?: object }[], o: { at?: Date; type?: string; discount?: object; tendered?: number; clientRef?: string; total?: number; key?: string; promo?: boolean } = {}) {
  const type = o.type ?? 'takeaway';
  const lines = cart.map((l) => {
    const p = s.menu.products.find((x: any) => x.id === l.productId);
    const sel = resolveSelection(p.price, p.groups, l.optionIds ?? []);
    return { p, l, sel };
  });
  const st = s.menu.settings;
  const settings = {
    taxEnabled: st.taxEnabled,
    taxName: st.taxName,
    taxRateBp: st.taxRateBp,
    taxIncludesService: st.taxIncludesService,
    serviceEnabled: st.serviceEnabled,
    serviceRateBp: st.serviceRateBp,
    serviceOrderTypes: st.serviceOrderTypes,
  };
  const at = o.at ?? new Date();
  // the till runs the promotion rules it cached with the menu, at the moment of the sale
  const promo = o.promo
    ? { rules: s.menu.promotions, ctx: { outletId: s.outlet, channel: 'pos' as const, type: type as any, clock: clockAt(at, 'Asia/Jakarta'), member: null }, lines: lines.map(({ p }) => ({ productId: p.id, categoryId: p.categoryId })) }
    : null;
  const priced = priceOrder(
    { type: type as any, discount: (o.discount as any) ?? null, lines: lines.map(({ l, sel }) => ({ unitPrice: sel.unitPrice, qty: l.qty, discount: (l.discount as any) ?? null })), promo },
    settings,
  );
  const total = o.total ?? priced.total;
  return {
    clientRef: o.clientRef ?? randomUUID(),
    localRef: `K7QF-${String(++seq).padStart(4, '0')}`,
    occurredAt: at.toISOString(),
    operatorMembershipId: s.cashier.membershipId,
    type,
    lines: lines.map(({ p, l, sel }, i) => ({
      productId: l.productId,
      qty: l.qty,
      optionIds: l.optionIds ?? [],
      discount: l.discount ?? null,
      unitPrice: sel.unitPrice,
      promoDiscount: priced.lines[i]!.promoDiscount,
      name: p.name,
      modifiers: sel.modifiers.map((m: any) => ({ optionId: m.optionId, groupId: m.groupId, name: m.name, priceDelta: m.priceDelta })),
    })),
    discount: o.discount ?? null,
    promotions: priced.promotions.map((x) => ({ promotionId: x.promotionId, name: x.name, amount: x.amount, lines: x.lines })),
    settings,
    expectedTotal: total,
    payment: { idempotencyKey: o.key ?? randomUUID(), tendered: o.tendered ?? Math.ceil(total / 10_000) * 10_000 },
  };
}

const jakartaDate = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);

async function rows(tenantId: string, clientRefs: string[]) {
  const db = app.get(DbService);
  return db.system.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    const orders = await tx.order.findMany({ where: { tenantId, clientRef: { in: clientRefs } }, include: { payments: true, items: true } });
    return orders;
  });
}

describe('offline cash sales', () => {
  it('three reconnects, two of them at once: each sale is recorded once, at the moment and business date it happened', async () => {
    const s = await shop();
    const yesterday = new Date(Date.now() - 30 * HOUR);
    const a = sale(s, [{ productId: s.ids.americano, qty: 2, optionIds: [s.es] }], { at: yesterday });
    const b = sale(s, [{ productId: s.ids.croissant, qty: 1 }], { at: new Date(yesterday.getTime() + 60_000) });

    // the line comes back and drops again before the answer arrives: the till sends the batch, and again while the
    // first request is still running (a retry racing a slow request, or a second tab) ...
    const [r1, r2] = await Promise.all([s.pos.post('/pos/sync', { sales: [b, a] }), s.pos.post('/pos/sync', { sales: [a, b] })]);
    // ... and a third time after reconnecting
    const r3 = await s.pos.post('/pos/sync', { sales: [a, b] });
    for (const r of [r1, r2, r3]) expect(r.status, JSON.stringify(r.body)).toBe(200);
    const byRef = (r: any, ref: string) => r.body.results.find((x: any) => x.clientRef === ref);
    for (const x of [a, b]) {
      const seen = [byRef(r1, x.clientRef), byRef(r2, x.clientRef), byRef(r3, x.clientRef)];
      expect(seen.map((y) => y.status).sort()).toEqual(['created', 'exists', 'exists']);
      expect(new Set(seen.map((y) => y.orderId)).size).toBe(1);
    }
    expect(r3.body.results.map((x: any) => x.status)).toEqual(['exists', 'exists']);

    const recorded = await rows(s.o.tenantId, [a.clientRef, b.clientRef]);
    expect(recorded).toHaveLength(2);
    expect(recorded.flatMap((o) => o.payments)).toHaveLength(2);
    const first = recorded.find((o) => o.clientRef === a.clientRef)!;
    // the older sale got the lower number, on the day it happened
    expect(first.number).toBeLessThan(recorded.find((o) => o.clientRef === b.clientRef)!.number);
    expect(first.createdAt.toISOString()).toBe(a.occurredAt);
    expect(first.businessDate.toISOString().slice(0, 10)).toBe(jakartaDate(yesterday));
    expect(first.payments[0]!.paidAt!.toISOString()).toBe(a.occurredAt);
    expect(first).toMatchObject({ offlineRef: a.localRef, syncFlags: [], paymentStatus: 'paid', fulfillmentStatus: 'completed', total: BigInt(a.expectedTotal) });
    expect(first.payments[0]).toMatchObject({ method: 'cash', amount: BigInt(a.expectedTotal), tendered: BigInt(a.payment.tendered) });

    // the order detail tells the back office where it came from; a late sale never reached the kitchen screen
    const d = (await s.o.c.get(`/orders/${first.id}`)).body;
    expect(d.offline).toMatchObject({ ref: a.localRef, flags: [], info: { lateSync: true, device: 'Kasir Depan', operator: 'Staf cashier' } });
    const kds = (await s.pos.get('/kds')).body;
    expect(JSON.stringify(kds)).not.toContain(first.id);
    // searchable by the number on the offline receipt
    const found = (await s.o.c.get(`/orders?q=${a.localRef}`)).body;
    expect(found.items.map((x: any) => x.id)).toEqual([first.id]);
  });

  it('a sale from a minute ago goes to the kitchen', async () => {
    const s = await shop();
    const r = await s.pos.post('/pos/sync', { sales: [sale(s, [{ productId: s.ids.americano, qty: 1, optionIds: [s.panas] }], { at: new Date(Date.now() - 60_000) })] });
    expect(r.body.results[0], JSON.stringify(r.body)).toMatchObject({ status: 'created', flags: [] });
    const d = (await s.pos.get(`/orders/${r.body.results[0].orderId}`)).body;
    expect(d).toMatchObject({ paymentStatus: 'paid', fulfillmentStatus: 'pending' });
    expect(d.sentToKitchenAt).not.toBeNull();
    const kds = (await s.pos.get('/kds')).body;
    expect(JSON.stringify(kds)).toContain(r.body.results[0].orderId);
  });

  it('records what changed while offline as sold, flagged for a manager to review', async () => {
    const s = await shop();
    // while the till was offline: the price went up, the croissant sold out, and tax changed
    expect((await s.o.c.patch(`/catalog/products/${s.ids.americano}`, { basePrice: 24_000 })).status).toBe(200);
    expect((await s.o.c.post('/catalog/availability', { outletId: s.outlet, productId: s.ids.croissant, isAvailable: false })).status).toBe(201);
    const sales = [
      sale(s, [{ productId: s.ids.americano, qty: 1 }], { at: new Date(Date.now() - 2 * HOUR) }), // price_changed
      sale(s, [{ productId: s.ids.croissant, qty: 1 }], { at: new Date(Date.now() - 2 * HOUR) }), // unavailable
      sale(s, [{ productId: s.ids.americano, qty: 1, optionIds: [s.es] }], { at: new Date(Date.now() + 20 * 60_000) }), // clock ahead
      sale(s, [{ productId: s.ids.americano, qty: 1, optionIds: [s.es] }], { at: new Date(Date.now() - 100 * HOUR) }), // past 72 h
      sale(s, [{ productId: s.ids.americano, qty: 1, optionIds: [s.es], discount: { type: 'percent', value: 10 } }], { at: new Date(Date.now() - HOUR) }), // cashier may not discount
    ];
    const r = await s.pos.post('/pos/sync', { sales });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const flags = r.body.results.map((x: any) => (x.status === 'created' ? x.flags : x.status));
    expect(flags[0]).toContain('price_changed');
    expect(flags[1]).toContain('unavailable');
    expect(flags[2]).toContain('clock_skew');
    expect(flags[3]).toContain('stale');
    expect(flags[4]).toContain('discount_unapproved');

    // the clock-skewed sale is re-timed to when it reached the server
    const skew = (await s.o.c.get(`/orders/${r.body.results[2].orderId}`)).body;
    expect(Math.abs(Date.parse(skew.createdAt) - Date.now())).toBeLessThan(60_000);
    expect(skew.offline.info.deviceClock).toBe(sales[2]!.occurredAt);

    // tax changed after the snapshot: the receipt's own settings still price it, and it is flagged
    expect((await s.o.c.put(`/outlets/${s.outlet}/sales-settings`, { taxRateBp: 1100 })).status).toBe(200);
    const t = await s.pos.post('/pos/sync', { sales: [sale(s, [{ productId: s.ids.americano, qty: 1, optionIds: [s.es] }])] });
    expect(t.body.results[0].flags).toContain('settings_changed');
    const tOrder = (await s.o.c.get(`/orders/${t.body.results[0].orderId}`)).body;
    expect(tOrder.total).toBe(Math.round(24_000 * 1.1)); // device: 22.000 + 2.000 at 10%, not 11%

    // review queue: managers see it, cashiers cannot clear it
    const queue = (await s.manager.c.get('/sales/offline-review')).body;
    expect(queue.total).toBe(6);
    expect((await s.o.c.get('/orders?offline=flagged')).body.total).toBe(6);
    expect((await s.cashier.c.post(`/orders/${r.body.results[0].orderId}/offline-review`, { note: 'ok' })).status).toBe(403);
    const rev = await s.manager.c.post(`/orders/${r.body.results[0].orderId}/offline-review`, { note: 'Harga lama, sudah dicek' });
    expect(rev.status, JSON.stringify(rev.body)).toBe(200);
    expect((await s.manager.c.get('/sales/offline-review')).body.total).toBe(5);
    const reviewed = (await s.o.c.get(`/orders/${r.body.results[0].orderId}`)).body;
    expect(reviewed.offline.reviewedAt).not.toBeNull();
    expect(reviewed.offline.info.reviewNote).toBe('Harga lama, sudah dicek');
    expect((await s.o.c.get('/orders?offline=synced')).body.total).toBe(6);
  });

  it('an order made online and paid in cash while offline is settled, never paid twice', async () => {
    const s = await shop();
    const cart = [{ productId: s.ids.croissant, qty: 2 }];
    const offline = sale(s, cart);
    const online = await s.pos.post('/orders', { clientRef: offline.clientRef, type: 'takeaway', lines: cart.map((l) => ({ ...l, optionIds: [] })), expectedTotal: offline.expectedTotal });
    expect(online.status, JSON.stringify(online.body)).toBe(201);

    const r = await s.pos.post('/pos/sync', { sales: [offline] });
    expect(r.body.results[0]).toMatchObject({ status: 'created', orderId: online.body.id, number: online.body.number });
    expect((await s.pos.post('/pos/sync', { sales: [offline] })).body.results[0].status).toBe('exists');
    // the same order paid again with a different payment from another queue entry: refused, the cash goes back
    const twice = await s.pos.post('/pos/sync', { sales: [{ ...offline, payment: { ...offline.payment, idempotencyKey: randomUUID() } }] });
    expect(twice.body.results[0]).toMatchObject({ status: 'rejected', error: { code: 'ALREADY_PAID' } });
    const [o] = await rows(s.o.tenantId, [offline.clientRef]);
    expect(o!.payments).toHaveLength(1);
    expect(o!.paymentStatus).toBe('paid');
  });

  it('a payment the server took while the till lost the answer: the offline receipt finds that order, nothing is paid twice', async () => {
    const s = await shop();
    const cart = [{ productId: s.ids.croissant, qty: 1 }];
    const offline = sale(s, cart);
    const o = await s.pos.post('/orders', { clientRef: offline.clientRef, type: 'takeaway', lines: cart.map((l) => ({ ...l, optionIds: [] })), expectedTotal: offline.expectedTotal });
    const paid = await s.pos.agent
      .post(`/api/v1/orders/${o.body.id}/payments`)
      .set('Origin', TEST_ENV.WEB_ORIGIN)
      .set('Idempotency-Key', offline.payment.idempotencyKey)
      .send({ method: 'cash', amount: offline.payment.tendered });
    expect(paid.status).toBe(201);
    const r = await s.pos.post('/pos/sync', { sales: [offline] });
    expect(r.body.results[0]).toMatchObject({ status: 'exists', orderId: o.body.id });
    const [row] = await rows(s.o.tenantId, [offline.clientRef]);
    expect(row!.payments).toHaveLength(1);
    expect(row!.offlineRef).toBe(offline.localRef);
    expect((await s.o.c.get(`/orders?q=${offline.localRef}`)).body.items.map((x: any) => x.id)).toEqual([o.body.id]);
  });

  it('keeps the promotions the till applied; a promotion ended while offline is flagged', async () => {
    const s = await shop();
    const promo = await s.o.c.post('/promotions', { name: 'Beli 2 croissant gratis 1', kind: 'buy_x_get_y', value: 100, buyQty: 2, getQty: 1, productIds: [s.ids.croissant] });
    expect(promo.status, JSON.stringify(promo.body)).toBe(201);
    s.menu = (await s.pos.get('/pos/menu')).body;
    const a = sale(s, [{ productId: s.ids.croissant, qty: 3 }], { promo: true, at: new Date(Date.now() - 60_000) });
    expect(a.promotions).toEqual([{ promotionId: promo.body.id, name: 'Beli 2 croissant gratis 1', amount: 25_000, lines: [25_000] }]);
    const r = await s.pos.post('/pos/sync', { sales: [a] });
    expect(r.body.results[0], JSON.stringify(r.body)).toMatchObject({ status: 'created', flags: [] });
    const d = (await s.o.c.get(`/orders/${r.body.results[0].orderId}`)).body;
    expect(d).toMatchObject({ subtotal: 75_000, promoDiscount: 25_000, net: 50_000, total: 55_000 });
    expect(d.promotions.map((x: any) => [x.name, x.amount])).toEqual([['Beli 2 croissant gratis 1', 25_000]]);

    // paused at the office while the till was offline: the customer still got it, and a manager sees why
    expect((await s.o.c.patch(`/promotions/${promo.body.id}`, { status: 'paused' })).status).toBe(200);
    const b = await s.pos.post('/pos/sync', { sales: [sale(s, [{ productId: s.ids.croissant, qty: 3 }], { promo: true })] });
    expect(b.body.results[0]).toMatchObject({ status: 'created', flags: ['promo_changed'] });
    expect((await s.o.c.get(`/orders/${b.body.results[0].orderId}`)).body.total).toBe(55_000);
  });

  it('refuses what cannot be a real sale, one entry at a time, and only from an active till', async () => {
    const s = await shop();
    const other = await shop();
    const good = sale(s, [{ productId: s.ids.americano, qty: 1 }]);
    const wrongTotal = sale(s, [{ productId: s.ids.americano, qty: 1 }], { total: 30_000 });
    const unknownProduct = { ...sale(s, [{ productId: s.ids.americano, qty: 1 }]), clientRef: randomUUID() };
    unknownProduct.lines[0]!.productId = other.ids.americano;
    const foreignOperator = { ...sale(s, [{ productId: s.ids.americano, qty: 1 }]), operatorMembershipId: other.cashier.membershipId };
    const reusedKey = sale(s, [{ productId: s.ids.croissant, qty: 1 }], { key: good.payment.idempotencyKey });
    const malformed = { clientRef: randomUUID(), lines: [] };

    const r = await s.pos.post('/pos/sync', { sales: [good, wrongTotal, unknownProduct, foreignOperator, malformed] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.results.map((x: any) => x.status === 'rejected' ? x.error.code : x.status)).toEqual(['created', 'TOTAL_MISMATCH', 'PRODUCT_UNKNOWN', 'OPERATOR_UNKNOWN', 'VALIDATION']);
    const k = await s.pos.post('/pos/sync', { sales: [reusedKey] });
    expect(k.body.results[0]).toMatchObject({ status: 'rejected', error: { code: 'IDEMPOTENCY_KEY_REUSED' } });

    // the other business's till cannot replay this one's sale into its own books
    expect((await other.pos.post('/pos/sync', { sales: [good] })).body.results[0].status).not.toBe('exists');
    expect((await rows(s.o.tenantId, [good.clientRef]))).toHaveLength(1);

    // no device cookie, a staff session alone, or a revoked till: refused
    expect((await new Client(app).post('/pos/sync', { sales: [good] })).status).toBe(401);
    expect((await s.o.c.post('/pos/sync', { sales: [good] })).status).toBe(401);
    expect((await s.o.c.post(`/devices/${s.deviceId}/revoke`)).status).toBe(200);
    expect((await s.pos.post('/pos/sync', { sales: [good] })).status).toBe(401);
  });

  it('offline sales land in the journal on the day they happened', async () => {
    const s = await shop();
    const yesterday = new Date(Date.now() - 26 * HOUR);
    const a = sale(s, [{ productId: s.ids.americano, qty: 3, optionIds: [s.es] }], { at: yesterday });
    const r = await s.pos.post('/pos/sync', { sales: [a] });
    expect(r.body.results[0].status).toBe('created');
    await app.get(FinancePoster).drain(s.o.tenantId);
    const j = (await s.o.c.get('/finance/journals?pageSize=50')).body;
    const sales = j.items.filter((e: any) => e.sourceType === 'order');
    expect(sales).toHaveLength(1);
    expect(sales[0].date).toBe(jakartaDate(yesterday));
    const d = (await s.o.c.get(`/orders/${r.body.results[0].orderId}`)).body;
    const credit = sales[0].lines.filter((l: any) => l.credit > 0).reduce((x: number, l: any) => x + l.credit, 0);
    const debit = sales[0].lines.reduce((x: number, l: any) => x + l.debit, 0);
    expect(debit).toBe(credit);
    expect(debit).toBe(d.total);
  });
});
