/** Phase 2: catalog, POS orders, payments (cash + gateway adapter), void and refund. */
import { createHmac, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_PRICING_SETTINGS, priceOrder, resolveSelection } from '@tenant-os/domain';
import { DbService } from '../src/infra/db.service';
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
const MGR_PIN = '975310';

/** Owner with a small coffee-shop menu, a cashier and a manager with PINs, and an activated POS where the cashier is signed in. */
async function shop() {
  const o = await registerOwner(app);
  const outlet = o.me.tenant.outlets[0].id as string;
  const kopi = (await o.c.post('/catalog/categories', { name: 'Kopi' })).body.id;
  const pastry = (await o.c.post('/catalog/categories', { name: 'Pastry' })).body.id;
  const suhu = await o.c.post('/catalog/modifier-groups', {
    name: 'Suhu',
    minSelect: 1,
    maxSelect: 1,
    options: [{ name: 'Panas', priceDelta: 0, isDefault: true }, { name: 'Es', priceDelta: 2000 }],
  });
  expect(suhu.status).toBe(201);
  const ekstra = await o.c.post('/catalog/modifier-groups', {
    name: 'Ekstra',
    minSelect: 0,
    maxSelect: 2,
    options: [{ name: 'Oat milk', priceDelta: 6000 }, { name: 'Extra shot', priceDelta: 5000 }],
  });
  const groups = (await o.c.get('/catalog/modifier-groups')).body;
  const opt = (g: string, n: string) => groups.find((x: any) => x.name === g).options.find((y: any) => y.name === n).id as string;
  const mk = async (b: object) => {
    const r = await o.c.post('/catalog/products', b);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.id as string;
  };
  const americano = await mk({ name: 'Americano', sku: 'KP-01', basePrice: 22_000, categoryId: kopi, modifierGroupIds: [suhu.body.id] });
  const latte = await mk({ name: 'Oat Latte', sku: 'KP-02', basePrice: 34_000, categoryId: kopi, modifierGroupIds: [suhu.body.id, ekstra.body.id] });
  const croissant = await mk({ name: 'Butter Croissant', sku: 'PS-01', basePrice: 25_000, categoryId: pastry });

  const cashier = await inviteAndAccept(app, o.c, 'cashier', { outletIds: [outlet] });
  const manager = await inviteAndAccept(app, o.c, 'outlet_manager', { outletIds: [outlet] });
  expect((await cashier.c.post('/auth/pin', { pin: PIN })).status).toBe(200);
  expect((await manager.c.post('/auth/pin', { pin: MGR_PIN })).status).toBe(200);
  const dev = await o.c.post('/devices', { name: 'Kasir Depan', type: 'pos', outletId: outlet });
  const pos = new Client(app);
  expect((await pos.post('/pos/activate', { code: dev.body.activationCode })).status).toBe(200);
  expect((await pos.post('/pos/pin-login', { membershipId: cashier.membershipId, pin: PIN })).status).toBe(200);
  return { o, outlet, pos, cashier, manager, ids: { americano, latte, croissant }, opt };
}

/** What the POS does: price the cart locally with the shared domain package, then submit it. */
async function order(pos: Client, menu: any, cart: { productId: string; qty: number; optionIds?: string[]; discount?: any }[], extra: Record<string, unknown> = {}) {
  const lines = cart.map((l) => {
    const p = menu.products.find((x: any) => x.id === l.productId);
    const sel = resolveSelection(p.price, p.groups, l.optionIds ?? []);
    return { unitPrice: sel.unitPrice, qty: l.qty, discount: l.discount };
  });
  const type = (extra.type as any) ?? 'takeaway';
  const expected = priceOrder({ type, lines, discount: extra.discount as any }, menu.settings);
  const res = await pos.post('/orders', { clientRef: randomUUID(), type, lines: cart.map((l) => ({ ...l, optionIds: l.optionIds ?? [] })), expectedTotal: expected.total, ...extra });
  return { res, expected };
}

const payCash = (c: Client, id: string, amount: number, key = randomUUID()) =>
  c.agent.post(`/api/v1/orders/${id}/payments`).set('Origin', TEST_ENV.WEB_ORIGIN).set('Idempotency-Key', key).send({ method: 'cash', amount });

describe('catalog', () => {
  it('owner manages menu; POS sees effective outlet price and sold-out flags; cashier cannot edit the catalog', async () => {
    const s = await shop();
    expect((await s.o.c.post('/catalog/products', { name: 'Dup', sku: 'KP-01', basePrice: 1 })).status).toBe(409);
    expect((await s.o.c.post('/catalog/products', { name: 'Bad', sku: 'bad sku!', basePrice: 1 })).status).toBe(400);
    expect((await s.o.c.put(`/catalog/products/${s.ids.croissant}/outlets/${s.outlet}`, { priceOverride: 27_000 })).status).toBe(200);
    const menu = (await s.pos.get('/pos/menu')).body;
    expect(menu.products.find((p: any) => p.id === s.ids.croissant).price).toBe(27_000);
    expect(menu.settings).toMatchObject({ taxEnabled: true, taxRateBp: 1000, serviceRateBp: 500, serviceOrderTypes: ['dine_in'], isDefault: true });

    // cashier at the till may mark sold out, but not change prices
    expect((await s.pos.post('/catalog/availability', { outletId: s.outlet, productId: s.ids.croissant, isAvailable: false })).status).toBe(201);
    expect((await s.pos.post('/catalog/products', { name: 'X', sku: 'X-1', basePrice: 1 })).status).toBe(403);
    expect((await s.pos.get('/pos/menu')).body.products.find((p: any) => p.id === s.ids.croissant).isAvailable).toBe(false);
    const { res } = await order(s.pos, (await s.pos.get('/pos/menu')).body, [{ productId: s.ids.croissant, qty: 1 }]);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('PRODUCT_SOLD_OUT');

    // hidden from this outlet → not on the POS menu
    await s.o.c.put(`/catalog/products/${s.ids.croissant}/outlets/${s.outlet}`, { isListed: false });
    expect((await s.pos.get('/pos/menu')).body.products.some((p: any) => p.id === s.ids.croissant)).toBe(false);
  });

  it('outlet sales settings are configurable and audited', async () => {
    const s = await shop();
    const r = await s.o.c.put(`/outlets/${s.outlet}/sales-settings`, { serviceEnabled: false, taxRateBp: 1100, kitchenTrigger: 'on_create' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ serviceEnabled: false, taxRateBp: 1100, kitchenTrigger: 'on_create', isDefault: false });
    expect((await s.pos.put(`/outlets/${s.outlet}/sales-settings`, { taxRateBp: 0 })).status).toBe(403);
    expect((await s.o.c.put(`/outlets/${s.outlet}/sales-settings`, { taxRateBp: 10_001 })).status).toBe(400);
    const audit = await s.o.c.get('/audit-logs?action=outlet.sales_settings_updated');
    expect(audit.body.items[0].data.taxRateBp).toEqual({ from: 1000, to: 1100 });
  });
});

describe('orders: POS and server compute identical totals', () => {
  it('variants, modifiers, item + order discount, service and tax: server total equals POS total, with line snapshot', async () => {
    const s = await shop();
    const menu = (await s.pos.get('/pos/menu')).body;
    // the manager signs in on the till so discounts need no extra approval
    await s.pos.post('/auth/logout');
    expect((await s.pos.post('/pos/pin-login', { membershipId: s.manager.membershipId, pin: MGR_PIN })).status).toBe(200);
    const { res, expected } = await order(
      s.pos,
      menu,
      [
        { productId: s.ids.americano, qty: 2, optionIds: [s.opt('Suhu', 'Es')] },
        { productId: s.ids.latte, qty: 1, optionIds: [s.opt('Suhu', 'Panas'), s.opt('Ekstra', 'Oat milk'), s.opt('Ekstra', 'Extra shot')], discount: { type: 'amount', value: 5_000 } },
        { productId: s.ids.croissant, qty: 3, discount: { type: 'percent', value: 10 } },
      ],
      { type: 'dine_in', tableLabel: '4', discount: { type: 'percent', value: 10 } },
    );
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const o = res.body;
    expect(o.total).toBe(expected.total);
    expect(o.service).toBeGreaterThan(0);
    expect(o).toMatchObject({ gross: expected.gross, itemDiscount: expected.itemDiscount, orderDiscount: expected.orderDiscount, tax: expected.tax, paymentStatus: 'unpaid', fulfillmentStatus: 'pending', tableLabel: '4' });
    expect(o.items.reduce((a: number, i: any) => a + i.total, 0)).toBe(o.total);
    expect(o.items[1]).toMatchObject({ name: 'Oat Latte', unitPrice: 45_000 });
    expect(o.items[1].modifiers.map((m: any) => m.name)).toEqual(['Panas', 'Oat milk', 'Extra shot']);
    expect(o.code).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
    expect(o.number).toBe(1);

    // a later price change does not touch the saved order (snapshot)
    await s.o.c.patch(`/catalog/products/${s.ids.latte}`, { basePrice: 40_000 });
    expect((await s.pos.get(`/orders/${o.id}`)).body.items[1].unitPrice).toBe(45_000);
  });

  it('refuses an order whose POS total differs, an invalid modifier selection, and a replayed client reference returns the same order', async () => {
    const s = await shop();
    const menu = (await s.pos.get('/pos/menu')).body;
    const bad = await s.pos.post('/orders', { clientRef: randomUUID(), type: 'takeaway', lines: [{ productId: s.ids.croissant, qty: 1 }], expectedTotal: 1 });
    expect(bad.status).toBe(409);
    expect(bad.body.error.code).toBe('TOTAL_MISMATCH');
    expect(bad.body.error.details.serverTotal).toBe(27_500);

    const noVariant = await s.pos.post('/orders', { clientRef: randomUUID(), type: 'takeaway', lines: [{ productId: s.ids.americano, qty: 1 }], expectedTotal: 24_200 });
    expect(noVariant.status).toBe(400);
    expect(noVariant.body.error.code).toBe('INVALID_MODIFIERS');

    const ref = randomUUID();
    const body = { clientRef: ref, type: 'takeaway', lines: [{ productId: s.ids.croissant, qty: 1 }], expectedTotal: 27_500 };
    const [a, b] = await Promise.all([s.pos.post('/orders', body), s.pos.post('/orders', body)]);
    expect([a.status, b.status].sort()).toEqual([201, 201]);
    expect(a.body.id).toBe(b.body.id);
    void menu;
  });

  it('a cashier needs a manager PIN for manual discounts', async () => {
    const s = await shop();
    const menu = (await s.pos.get('/pos/menu')).body;
    const cart = [{ productId: s.ids.croissant, qty: 2 }];
    const denied = await order(s.pos, menu, cart, { discount: { type: 'amount', value: 5_000 } });
    expect(denied.res.status).toBe(403);
    expect(denied.res.body.error.code).toBe('APPROVAL_REQUIRED');
    const wrong = await order(s.pos, menu, cart, { discount: { type: 'amount', value: 5_000 }, approver: { membershipId: s.manager.membershipId, pin: '000000' } });
    expect(wrong.res.body.error.code).toBe('APPROVAL_DENIED');
    const cashierSelf = await order(s.pos, menu, cart, { discount: { type: 'amount', value: 5_000 }, approver: { membershipId: s.cashier.membershipId, pin: PIN } });
    expect(cashierSelf.res.body.error.code).toBe('APPROVAL_DENIED');
    const ok = await order(s.pos, menu, cart, { discount: { type: 'amount', value: 5_000 }, approver: { membershipId: s.manager.membershipId, pin: MGR_PIN } });
    expect(ok.res.status).toBe(201);
    expect(ok.res.body.total).toBe(ok.expected.total);
    const audit = await s.o.c.get('/audit-logs?action=order.created');
    expect(audit.body.items[0].data.discount.approvedBy).toBe(s.manager.me.user.id);
  });

  it('numbers orders per outlet per day', async () => {
    const s = await shop();
    const menu = (await s.pos.get('/pos/menu')).body;
    const n = [];
    for (let i = 0; i < 3; i++) n.push((await order(s.pos, menu, [{ productId: s.ids.croissant, qty: 1 }])).res.body.number);
    expect(n).toEqual([1, 2, 3]);
    const found = await s.pos.get(`/pos/orders?q=${(await order(s.pos, menu, [{ productId: s.ids.croissant, qty: 1 }])).res.body.code}`);
    expect(found.body.items).toHaveLength(1);
  });
});

describe('payments', () => {
  it('cash: change is computed, the same request twice takes money once, and the order goes to the kitchen when paid', async () => {
    const s = await shop();
    const menu = (await s.pos.get('/pos/menu')).body;
    const o = (await order(s.pos, menu, [{ productId: s.ids.americano, qty: 2, optionIds: [s.opt('Suhu', 'Panas')] }, { productId: s.ids.latte, qty: 1, optionIds: [s.opt('Suhu', 'Panas')] }])).res.body;
    expect(o.total).toBe(85_800); // (44.000 + 34.000) + 10% PBJT, takeaway: no service
    expect(o.sentToKitchenAt).toBeNull();

    const key = randomUUID();
    const [p1, p2] = await Promise.all([payCash(s.pos, o.id, 100_000, key), payCash(s.pos, o.id, 100_000, key)]);
    expect([p1.status, p2.status].sort()).toEqual([201, 201]);
    expect(p1.body.payment.id).toBe(p2.body.payment.id);
    expect(p1.body.payment).toMatchObject({ method: 'cash', amount: 85_800, tendered: 100_000, change: 14_200, status: 'succeeded' });
    const after = (await s.pos.get(`/orders/${o.id}`)).body;
    expect(after.payments).toHaveLength(1);
    expect(after).toMatchObject({ paymentStatus: 'paid', paidTotal: 85_800, fulfillmentStatus: 'pending' });
    expect(after.sentToKitchenAt).not.toBeNull();

    const again = await payCash(s.pos, o.id, 100_000);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('ALREADY_PAID');
    expect((await s.pos.agent.post(`/api/v1/orders/${o.id}/payments`).set('Origin', TEST_ENV.WEB_ORIGIN).send({ method: 'cash', amount: 1 })).status).toBe(400); // no key

    // DB invariant: one succeeded payment, outbox has order.paid
    const db = app.get(DbService);
    const events = await db.app.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${s.o.tenantId}, true)`;
      return tx.outboxEvent.findMany({ where: { aggregateId: o.id } });
    });
    expect(events.map((e) => e.type)).toEqual(['order.created', 'order.paid']);
  });

  it('split cash: partial payment, then the rest', async () => {
    const s = await shop();
    const o = (await order(s.pos, (await s.pos.get('/pos/menu')).body, [{ productId: s.ids.croissant, qty: 2 }])).res.body;
    expect(o.total).toBe(55_000);
    const a = await payCash(s.pos, o.id, 20_000);
    expect(a.body.order).toMatchObject({ paymentStatus: 'partially_paid', due: 35_000 });
    const b = await payCash(s.pos, o.id, 50_000);
    expect(b.body.payment.change).toBe(15_000);
    expect(b.body.order).toMatchObject({ paymentStatus: 'paid', due: 0 });
  });

  it('QRIS: pending until a correctly signed webhook; forged webhooks are rejected; there is no manual mark-paid', async () => {
    const s = await shop();
    const o = (await order(s.pos, (await s.pos.get('/pos/menu')).body, [{ productId: s.ids.croissant, qty: 1 }])).res.body;
    const qris = () => s.pos.agent.post(`/api/v1/orders/${o.id}/payments`).set('Origin', TEST_ENV.WEB_ORIGIN).set('Idempotency-Key', randomUUID()).send({ method: 'qris' });
    // no gateway chosen by this business yet: cash only
    expect((await qris()).body.error.code).toBe('GATEWAY_NOT_CONFIGURED');
    expect((await s.pos.get('/pos/menu')).body.payments.gateway).toBeNull();

    const SECRET = 'tenant-own-mock-secret-123';
    const cfg = await s.o.c.put('/payment-gateway', { provider: 'mock', environment: 'sandbox', credentials: { secret: SECRET } });
    expect(cfg.status, JSON.stringify(cfg.body)).toBe(200);
    expect(JSON.stringify(cfg.body)).not.toContain(SECRET); // write-only
    expect(cfg.body).toMatchObject({ configured: true, active: true, provider: 'mock', credentialsHint: 'Secret ••••-123' });
    const hookPath = new URL(cfg.body.webhookUrl).pathname;
    expect(hookPath).toBe(`/api/v1/payments/webhooks/mock/${cfg.body.id}`);
    expect((await s.pos.get('/pos/menu')).body.payments.gateway).toMatchObject({ code: 'mock', sandbox: true });

    const q = await qris();
    expect(q.status, JSON.stringify(q.body)).toBe(201);
    expect(q.body.payment.status).toBe('pending');
    expect(q.body.payment.display.kind).toBe('qr');
    expect(q.body.order.paymentStatus).toBe('unpaid');
    const paymentId = q.body.payment.id as string;
    const db = app.get(DbService);

    // cash is refused while the QR is outstanding
    expect((await payCash(s.pos, o.id, 50_000)).body.error.code).toBe('PAYMENT_PENDING');

    const hook = (body: object, sig?: string, path = hookPath) => {
      const raw = JSON.stringify(body);
      const r = request(app.getHttpServer()).post(path).set('Content-Type', 'application/json');
      return (sig === undefined ? r : r.set('x-tos-signature', sig)).send(raw);
    };
    const sign = (raw: string, secret = SECRET) => `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
    const ev = { eventId: `ev_${randomUUID()}`, reference: paymentId, status: 'succeeded', amount: o.total };

    expect((await hook(ev)).status).toBe(401); // unsigned
    expect((await hook(ev, sign(JSON.stringify(ev), 'wrong-secret-xxxxxxxx'))).status).toBe(401); // forged
    const tampered = { ...ev, amount: 1 };
    expect((await hook(tampered, sign(JSON.stringify(ev)))).status).toBe(401); // body changed after signing
    expect((await hook(ev, sign(JSON.stringify(ev)), `/api/v1/payments/webhooks/mock/${randomUUID()}`)).status).toBe(404); // unknown gateway
    expect((await s.pos.get(`/orders/${o.id}`)).body.paymentStatus).toBe('unpaid');

    // another business's gateway, correctly signed with its own secret, cannot pay this order
    const x = await registerOwner(app);
    const xcfg = (await x.c.put('/payment-gateway', { provider: 'mock', environment: 'sandbox', credentials: { secret: 'other-business-secret-1' } })).body;
    const xev = { ...ev, eventId: `ev_${randomUUID()}` };
    const cross = await hook(xev, sign(JSON.stringify(xev), 'other-business-secret-1'), new URL(xcfg.webhookUrl).pathname);
    expect(cross.body.outcome).toBe('unknown_payment');

    const wrongAmount = { ...ev, eventId: `ev_${randomUUID()}`, amount: o.total - 1 };
    expect((await hook(wrongAmount, sign(JSON.stringify(wrongAmount)))).body.outcome).toBe('amount_mismatch');
    expect((await s.pos.get(`/orders/${o.id}`)).body.paymentStatus).toBe('unpaid');

    const ok = await hook(ev, sign(JSON.stringify(ev)));
    expect(ok.status).toBe(200);
    expect(ok.body.outcome).toBe('applied');
    expect((await hook(ev, sign(JSON.stringify(ev)))).body.outcome).toBe('duplicate');
    const paid = (await s.pos.get(`/orders/${o.id}`)).body;
    expect(paid).toMatchObject({ paymentStatus: 'paid', paidTotal: o.total });
    expect(paid.payments[0].status).toBe('succeeded');
    const rows = await db.system.paymentWebhookEvent.findMany({ where: { payload: { path: ['reference'], equals: paymentId } } });
    expect(rows.filter((r) => !r.signatureValid)).toHaveLength(3);
  });

  it('gateway settings: owner only, credentials write-only, disabling falls back to cash', async () => {
    const s = await shop();
    expect((await s.manager.c.get('/payment-gateway')).status).toBe(403);
    expect((await s.cashier.c.put('/payment-gateway', { provider: 'mock', environment: 'sandbox', credentials: { secret: 'x'.repeat(20) } })).status).toBe(403);
    expect((await s.o.c.get('/payment-gateway')).body).toMatchObject({ configured: false, mockAllowed: true });
    // credentials are required the first time
    expect((await s.o.c.put('/payment-gateway', { provider: 'midtrans', environment: 'sandbox' })).body.error.code).toBe('CREDENTIALS_REQUIRED');
    const m = await s.o.c.put('/payment-gateway', { provider: 'midtrans', environment: 'sandbox', credentials: { serverKey: 'SB-Mid-server-abcdefgh1234' } });
    expect(m.body).toMatchObject({ provider: 'midtrans', environment: 'sandbox', credentialsHint: 'Server key ••••1234', methods: ['qris'] });
    // stored encrypted, never in clear
    const row = await app.get(DbService).system.paymentGateway.findUniqueOrThrow({ where: { id: m.body.id } });
    expect(row.credentialsEnc).not.toContain('abcdefgh1234');
    // update without credentials keeps them; switching provider needs new ones
    expect((await s.o.c.put('/payment-gateway', { provider: 'midtrans', environment: 'production' })).body.credentialsHint).toBe('Server key ••••1234');
    expect((await s.o.c.put('/payment-gateway', { provider: 'xendit', environment: 'production' })).body.error.code).toBe('CREDENTIALS_REQUIRED');
    // disabled → POS is cash only
    await s.o.c.put('/payment-gateway', { provider: 'midtrans', environment: 'production', enabled: false });
    expect((await s.pos.get('/pos/menu')).body.payments.gateway).toBeNull();
    expect((await s.o.c.delete('/payment-gateway')).body.configured).toBe(false);
    const audit = (await s.o.c.get('/audit-logs')).body.items.map((i: any) => i.action);
    expect(audit).toEqual(expect.arrayContaining(['payment_gateway.created', 'payment_gateway.updated', 'payment_gateway.removed']));
  });
});

describe('void and refund', () => {
  it('void needs a reason and authorisation, and only before payment', async () => {
    const s = await shop();
    const menu = (await s.pos.get('/pos/menu')).body;
    const o = (await order(s.pos, menu, [{ productId: s.ids.croissant, qty: 1 }])).res.body;
    expect((await s.pos.post(`/orders/${o.id}/void`, { reason: 'Salah input' })).body.error.code).toBe('APPROVAL_REQUIRED');
    const v = await s.pos.post(`/orders/${o.id}/void`, { reason: 'Salah input', approver: { membershipId: s.manager.membershipId, pin: MGR_PIN } });
    expect(v.status).toBe(200);
    expect(v.body.fulfillmentStatus).toBe('cancelled');
    expect((await payCash(s.pos, o.id, 50_000)).body.error.code).toBe('ORDER_CANCELLED');

    const paid = (await order(s.pos, menu, [{ productId: s.ids.croissant, qty: 1 }])).res.body;
    await payCash(s.pos, paid.id, 50_000);
    expect((await s.pos.post(`/orders/${paid.id}/void`, { reason: 'x yz', approver: { membershipId: s.manager.membershipId, pin: MGR_PIN } })).body.error.code).toBe('ORDER_HAS_PAYMENTS');
  });

  it('partial refund → Partially Refunded with manager approval; then the rest → Refunded; never more than paid', async () => {
    const s = await shop();
    const o = (await order(s.pos, (await s.pos.get('/pos/menu')).body, [{ productId: s.ids.croissant, qty: 2 }])).res.body;
    await payCash(s.pos, o.id, 55_000);
    const refund = (body: object, key = randomUUID()) =>
      s.pos.agent.post(`/api/v1/orders/${o.id}/refunds`).set('Origin', TEST_ENV.WEB_ORIGIN).set('Idempotency-Key', key).send(body);

    expect((await refund({ amount: 27_500, reason: 'Croissant gosong' })).body.error.code).toBe('APPROVAL_REQUIRED');
    const key = randomUUID();
    const r1 = await refund({ amount: 27_500, reason: 'Croissant gosong', approver: { membershipId: s.manager.membershipId, pin: MGR_PIN } }, key);
    expect(r1.status, JSON.stringify(r1.body)).toBe(201);
    expect(r1.body.order).toMatchObject({ paymentStatus: 'partially_refunded', refundedTotal: 27_500 });
    const r1b = await refund({ amount: 27_500, reason: 'Croissant gosong', approver: { membershipId: s.manager.membershipId, pin: MGR_PIN } }, key);
    expect(r1b.body.replayed).toBe(true);
    expect(r1b.body.order.refundedTotal).toBe(27_500);

    expect((await refund({ amount: 30_000, reason: 'terlalu banyak', approver: { membershipId: s.manager.membershipId, pin: MGR_PIN } })).body.error.code).toBe('REFUND_TOO_LARGE');
    // the owner (with sales.refund) can refund from the back office without a PIN
    const r2 = await s.o.c.agent.post(`/api/v1/orders/${o.id}/refunds`).set('Origin', TEST_ENV.WEB_ORIGIN).set('Idempotency-Key', randomUUID()).send({ amount: 27_500, reason: 'Pelanggan batal' });
    expect(r2.body.order).toMatchObject({ paymentStatus: 'refunded', refundedTotal: 55_000 });
    const audit = await s.o.c.get('/audit-logs?action=order.refunded');
    expect(audit.body.items.map((i: any) => i.data.approvedBy)).toContain(s.manager.me.user.id);
  });
});

describe('fulfillment', () => {
  it('advances one step at a time, only after the order reached the kitchen', async () => {
    const s = await shop();
    const o = (await order(s.pos, (await s.pos.get('/pos/menu')).body, [{ productId: s.ids.croissant, qty: 1 }])).res.body;
    expect((await s.pos.patch(`/orders/${o.id}/fulfillment`, { status: 'preparing' })).body.error.code).toBe('NOT_SENT_TO_KITCHEN');
    await payCash(s.pos, o.id, 27_500);
    expect((await s.pos.patch(`/orders/${o.id}/fulfillment`, { status: 'ready' })).body.error.code).toBe('INVALID_TRANSITION');
    for (const st of ['preparing', 'ready', 'completed']) expect((await s.pos.patch(`/orders/${o.id}/fulfillment`, { status: st })).body.fulfillmentStatus).toBe(st);
  });
});

describe('tenant isolation (Phase 2 tables)', () => {
  it('another tenant cannot read, pay, or refund an order, nor see the catalog', async () => {
    const s = await shop();
    const o = (await order(s.pos, (await s.pos.get('/pos/menu')).body, [{ productId: s.ids.croissant, qty: 1 }])).res.body;
    const x = await registerOwner(app);
    expect((await x.c.get(`/orders/${o.id}`)).status).toBe(404);
    expect((await payCash(x.c, o.id, 50_000)).status).toBe(404);
    expect((await x.c.get('/catalog/products')).body).toEqual([]);
    expect((await x.c.patch(`/catalog/products/${s.ids.croissant}`, { basePrice: 1 })).status).toBe(404);
    expect((await x.c.get('/orders')).body.total).toBe(0);
    // RLS: with no tenant set the app role sees nothing at all
    const db = app.get(DbService);
    expect(await db.app.order.count()).toBe(0);
    expect(await db.app.product.count()).toBe(0);
  });
});

describe('menu photos', () => {
  it('re-encodes uploads to 4:3 WebP without metadata, and only catalog managers may upload', async () => {
    const sharp = (await import('sharp')).default;
    const s = await shop();
    const big = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: '#8a5a3c' } })
      .jpeg({ quality: 95 })
      .withMetadata({ exif: { IFD0: { Copyright: 'secret-camera-owner' } } })
      .toBuffer();
    const up = await s.o.c.agent.post('/api/v1/media').set('Origin', TEST_ENV.WEB_ORIGIN).attach('file', big, { filename: 'kopi.jpg', contentType: 'image/jpeg' });
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    expect(up.body.key).toMatch(/^[a-z0-9]{24}\.webp$/);
    const img = await request(app.getHttpServer()).get(up.body.url).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(img.status).toBe(200);
    expect(img.headers['content-type']).toBe('image/webp');
    const meta = await sharp(img.body as Buffer).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(['webp', 960, 720]);
    expect(meta.exif).toBeUndefined();
    expect((img.body as Buffer).length).toBeLessThan(big.length);
    expect((await s.o.c.patch(`/catalog/products/${s.ids.croissant}`, { imageKey: up.body.key })).status).toBe(200);
    expect((await s.pos.get('/pos/menu')).body.products.find((p: any) => p.id === s.ids.croissant).imageKey).toBe(up.body.key);

    const notImage = await s.o.c.agent.post('/api/v1/media').set('Origin', TEST_ENV.WEB_ORIGIN).attach('file', Buffer.from('hello'), { filename: 'x.png', contentType: 'image/png' });
    expect(notImage.body.error.code).toBe('INVALID_IMAGE');
    const cashierUp = await s.pos.agent.post('/api/v1/media').set('Origin', TEST_ENV.WEB_ORIGIN).attach('file', big, { filename: 'k.jpg', contentType: 'image/jpeg' });
    expect(cashierUp.status).toBe(403);
    expect((await request(app.getHttpServer()).get('/api/v1/media/..%2Fetc%2Fpasswd')).status).toBe(404);
  });
});
