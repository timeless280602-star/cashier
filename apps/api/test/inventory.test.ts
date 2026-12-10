/** Phase 4: stock ledger, recipes with versions, cost of goods, receipts, waste, transfers, stock takes. */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { priceOrder, resolveSelection } from '@tenant-os/domain';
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

/** A coffee bar: latte with hot/iced, oat milk and extra shot; stock items; opening stock; a cashier POS. */
async function bar() {
  const o = await registerOwner(app);
  const outlet = o.me.tenant.outlets[0].id as string;
  const g1 = await o.c.post('/catalog/modifier-groups', { name: 'Suhu', minSelect: 1, maxSelect: 1, options: [{ name: 'Panas', priceDelta: 0, isDefault: true }, { name: 'Es', priceDelta: 2000 }] });
  const g2 = await o.c.post('/catalog/modifier-groups', { name: 'Ekstra', minSelect: 0, maxSelect: 2, options: [{ name: 'Oat milk', priceDelta: 6000 }, { name: 'Extra shot', priceDelta: 5000 }] });
  const groups = (await o.c.get('/catalog/modifier-groups')).body;
  const opt = (n: string) => groups.flatMap((g: any) => g.options).find((x: any) => x.name === n).id as string;
  const latte = (await o.c.post('/catalog/products', { name: 'Caffe Latte', sku: 'KP-LAT', basePrice: 30_000, modifierGroupIds: [g1.body.id, g2.body.id] })).body.id as string;
  const water = (await o.c.post('/catalog/products', { name: 'Air Mineral', sku: 'MN-AIR', basePrice: 8_000 })).body.id as string;

  const item = async (b: object) => {
    const r = await o.c.post('/inventory/items', b);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.id as string;
  };
  const items = {
    beans: await item({ name: 'Biji kopi espresso', sku: 'BHN-KOPI', baseUnit: 'g', units: [{ name: 'pack', factor: 1000 }] }),
    milk: await item({ name: 'Susu segar', sku: 'BHN-SUSU', baseUnit: 'ml', trackBatches: true }),
    oat: await item({ name: 'Susu oat', sku: 'BHN-OAT', baseUnit: 'ml' }),
    cup: await item({ name: 'Cup 12oz', sku: 'KMS-CUP', kind: 'packaging', baseUnit: 'pcs' }),
    bottle: await item({ name: 'Air botol 600ml', sku: 'BHN-AIR', baseUnit: 'pcs', standardCost: 2500 }),
  };
  const loc = (await o.c.get('/inventory/locations')).body.find((l: any) => l.outletId === outlet).id as string;

  const cashier = await inviteAndAccept(app, o.c, 'cashier', { outletIds: [outlet] });
  expect((await cashier.c.post('/auth/pin', { pin: PIN })).status).toBe(200);
  const dev = await o.c.post('/devices', { name: 'Kasir', type: 'pos', outletId: outlet });
  const pos = new Client(app);
  expect((await pos.post('/pos/activate', { code: dev.body.activationCode })).status).toBe(200);
  expect((await pos.post('/pos/pin-login', { membershipId: cashier.membershipId, pin: PIN })).status).toBe(200);
  return { o, outlet, loc, latte, water, items, opt, pos, cashier };
}

type Bar = Awaited<ReturnType<typeof bar>>;

async function receive(b: Bar, lines: object[], extra: object = {}) {
  const r = await b.o.c.post('/inventory/receipts', { clientRef: randomUUID(), locationId: b.loc, lines, ...extra });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body;
}

async function latteRecipe(b: Bar, beans = 18) {
  const r = await b.o.c.put(`/recipes/products/${b.latte}`, {
    lines: [
      { itemId: b.items.beans, qty: beans },
      { itemId: b.items.milk, qty: 150, conditions: [{ optionId: b.opt('Oat milk'), selected: false }] },
      { itemId: b.items.oat, qty: 150, conditions: [{ optionId: b.opt('Oat milk'), selected: true }] },
      { itemId: b.items.cup, qty: 1, orderTypes: ['takeaway', 'delivery', 'pickup'] },
    ],
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
}

async function sell(b: Bar, c: Client, cart: { productId: string; qty: number; optionIds?: string[] }[], type: 'dine_in' | 'takeaway' = 'takeaway') {
  const menu = (await c.get(`/pos/menu?outletId=${b.outlet}`)).body;
  const lines = cart.map((l) => {
    const p = menu.products.find((x: any) => x.id === l.productId);
    const defaults = p.groups.flatMap((g: any) => g.options.filter((o: any) => o.isDefault).map((o: any) => o.id));
    const optionIds = [...new Set([...defaults, ...(l.optionIds ?? [])])];
    return { productId: l.productId, qty: l.qty, optionIds, unitPrice: resolveSelection(p.price, p.groups, optionIds).unitPrice };
  });
  const expected = priceOrder({ type, lines: lines.map((l) => ({ unitPrice: l.unitPrice, qty: l.qty })) }, menu.settings);
  const r = await c.post('/orders', { clientRef: randomUUID(), outletId: b.outlet, type, lines: lines.map(({ unitPrice: _, ...l }) => l), expectedTotal: expected.total });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body;
}

const pay = (c: Client, order: { id: string; total: number }) =>
  c.agent.post(`/api/v1/orders/${order.id}/payments`).set('Origin', TEST_ENV.WEB_ORIGIN).set('Idempotency-Key', randomUUID()).send({ method: 'cash', amount: order.total });

const stockOf = async (b: Bar, itemId: string, loc = b.loc) => (await b.o.c.get(`/inventory/stock?locationId=${loc}`)).body.items.find((i: any) => i.id === itemId);

describe('recipes and sales', () => {
  it('selling one latte takes espresso, milk and a cup per the recipe version in force when it was ordered', async () => {
    const b = await bar();
    await receive(b, [
      { itemId: b.items.beans, qty: 1, unit: 'pack', unitPrice: 250_000 }, // Rp 250/g
      { itemId: b.items.milk, qty: 2, unit: 'L', unitPrice: 20_000, batchCode: 'SUSU-A', expiresOn: '2030-01-05' }, // Rp 20/ml
      { itemId: b.items.oat, qty: 1000, unitPrice: 40 },
      { itemId: b.items.cup, qty: 100, unitPrice: 1_200 },
    ]);
    await latteRecipe(b);
    await b.o.c.put(`/recipes/options/${b.opt('Extra shot')}`, { lines: [{ itemId: b.items.beans, qty: 18 }] });

    // takeaway latte with an extra shot: 36 g beans, 150 ml dairy milk, 1 cup
    const o1 = await sell(b, b.pos, [{ productId: b.latte, qty: 1, optionIds: [b.opt('Extra shot')] }]);
    const cogs = (await b.o.c.get(`/orders/${o1.id}`)).body.cogs;
    expect(cogs).toMatchObject({ estimate: 36 * 250 + 150 * 20 + 1_200, actual: null });
    expect(cogs.lines[0].recipe.map((r: any) => [r.name, r.qty])).toEqual(expect.arrayContaining([['Biji kopi espresso', 36], ['Susu segar', 150], ['Cup 12oz', 1]]));
    expect((await b.pos.get(`/orders/${o1.id}`)).body.cogs).toBeUndefined(); // the till never sees costs
    expect((await stockOf(b, b.items.beans)).reserved).toBe(36); // promised to the open order, not yet taken

    // the recipe changes before the first order is paid: the paid order still uses version 1
    await latteRecipe(b, 20);
    expect((await pay(b.pos, o1)).status).toBe(201);
    const mv = (await b.o.c.get(`/inventory/movements?locationId=${b.loc}&kind=sale`)).body;
    expect(mv.total).toBe(3);
    const byItem = Object.fromEntries(mv.items.map((m: any) => [m.item.id, m]));
    expect(byItem[b.items.beans].qty).toBe(-36);
    expect(byItem[b.items.milk].qty).toBe(-150);
    expect(byItem[b.items.cup].qty).toBe(-1);
    expect(byItem[b.items.oat]).toBeUndefined();
    expect(byItem[b.items.milk].batches[0]).toMatchObject({ code: 'SUSU-A', qty: 150 });
    expect(byItem[b.items.beans].source.label).toMatch(/^#\d{4} · 1× Caffe Latte$/);

    const beans = await stockOf(b, b.items.beans);
    expect(beans).toMatchObject({ qty: 964, reserved: 0, available: 964, avgCost: 250 });
    const paid = (await b.o.c.get(`/orders/${o1.id}`)).body;
    expect(paid.cogs.actual).toBe(36 * 250 + 150 * 20 + 1_200);

    // dine-in oat latte ordered now: version 2 (20 g), oat instead of dairy, no cup
    const o2 = await sell(b, b.pos, [{ productId: b.latte, qty: 2, optionIds: [b.opt('Oat milk')] }], 'dine_in');
    expect((await pay(b.pos, o2)).status).toBe(201);
    expect(await stockOf(b, b.items.beans)).toMatchObject({ qty: 924 });
    expect(await stockOf(b, b.items.oat)).toMatchObject({ qty: 700 });
    expect(await stockOf(b, b.items.cup)).toMatchObject({ qty: 99 });

    // a menu without a recipe sells fine and never touches stock
    const o3 = await sell(b, b.pos, [{ productId: b.water, qty: 1 }]);
    expect((await b.o.c.get(`/orders/${o3.id}`)).body.cogs).toMatchObject({ estimate: 0, lines: [{ recipe: null, costEstimate: null }] });
    expect((await pay(b.pos, o3)).status).toBe(201);
    expect((await b.o.c.get(`/inventory/movements?locationId=${b.loc}&kind=sale`)).body.total).toBe(3 + 2); // o2: beans + oat, no cup for dine-in; water: none

    // cost of goods per menu and variant
    const list = (await b.o.c.get(`/recipes?outletId=${b.outlet}`)).body;
    const row = list.find((p: any) => p.id === b.latte);
    expect(row).toMatchObject({ price: 30_000, recipe: { version: 2, lines: 4 }, cost: { dineIn: 20 * 250 + 150 * 20, takeaway: 20 * 250 + 150 * 20 + 1_200 } });
    const detail = (await b.o.c.get(`/recipes/products/${b.latte}?outletId=${b.outlet}`)).body;
    expect(detail.versions.map((v: any) => [v.version, v.state])).toEqual([[2, 'current'], [1, 'past']]);
    expect(detail.variants).toHaveLength(2); // Panas, Es
  });

  it('a refund never returns ingredients to stock; what was made is written off as waste', async () => {
    const b = await bar();
    await receive(b, [{ itemId: b.items.beans, qty: 1000, unitPrice: 250 }, { itemId: b.items.milk, qty: 1000, unitPrice: 20 }, { itemId: b.items.cup, qty: 10, unitPrice: 1_000 }]);
    await latteRecipe(b);
    const o = await sell(b, b.pos, [{ productId: b.latte, qty: 1 }]);
    expect((await pay(b.pos, o)).status).toBe(201);
    const before = (await b.o.c.get(`/inventory/movements?locationId=${b.loc}`)).body.total;

    const manager = await inviteAndAccept(app, b.o.c, 'outlet_manager', { outletIds: [b.outlet] });
    expect((await manager.c.post('/auth/pin', { pin: '975310' })).status).toBe(200);
    const r = await b.pos.agent
      .post(`/api/v1/orders/${o.id}/refunds`)
      .set('Origin', TEST_ENV.WEB_ORIGIN)
      .set('Idempotency-Key', randomUUID())
      .send({ amount: o.total, reason: 'Pelanggan komplain', approver: { membershipId: manager.membershipId, pin: '975310' } });
    expect(r.status, JSON.stringify(r.body)).toBe(201);

    expect((await b.o.c.get(`/inventory/movements?locationId=${b.loc}`)).body.total).toBe(before); // nothing came back
    expect(await stockOf(b, b.items.beans)).toMatchObject({ qty: 982 });
    const waste = (await b.o.c.get(`/inventory/waste?locationId=${b.loc}`)).body;
    expect(waste.items.map((w: any) => [w.reason, w.qty]).sort()).toEqual([['returned', 1], ['returned', 150], ['returned', 18]]);
    expect(waste.total).toBe(18 * 250 + 150 * 20 + 1_000);
    expect(waste.items[0].source).toMatch(/^Pesanan #\d{4}$/);
  });

  it('100 parallel sales produce exactly 100 movements and an exact balance', async () => {
    const b = await bar();
    await b.o.c.put(`/recipes/products/${b.water}`, { lines: [{ itemId: b.items.bottle, qty: 1 }] });
    await receive(b, [{ itemId: b.items.bottle, qty: 60, unitPrice: 3_000 }]);
    const orders = [];
    for (let i = 0; i < 100; i++) orders.push(await sell(b, b.pos, [{ productId: b.water, qty: 1 }]));
    const res = await Promise.all(orders.map((o) => pay(b.pos, o)));
    expect(res.every((r) => r.status === 201)).toBe(true);

    const mv = (await b.o.c.get(`/inventory/movements?locationId=${b.loc}&itemId=${b.items.bottle}&kind=sale&pageSize=200`)).body;
    expect(mv.total).toBe(100);
    expect(new Set(mv.items.map((m: any) => m.source.id)).size).toBe(100);
    const s = await stockOf(b, b.items.bottle);
    expect(s.qty).toBe(-40); // sold more than was on the shelf: accepted and flagged, never blocked
    expect(s.flags.negative).toBe(true);
    expect(mv.items.filter((m: any) => m.negative)).toHaveLength(40);
    // the running balance after each movement is a strict sequence 59 … -40
    expect(mv.items.map((m: any) => m.qtyAfter).sort((x: number, y: number) => y - x)).toEqual(Array.from({ length: 100 }, (_, i) => 59 - i));

    // the ledger and its cache agree
    const db = app.get(DbService);
    const [row] = await db.tenant({ tenantId: b.o.tenantId }, (tx) => tx.$queryRaw<{ sum: string }[]>`SELECT SUM(qty)::text AS sum FROM stock_movements WHERE location_id = ${b.loc}::uuid AND item_id = ${b.items.bottle}::uuid`);
    expect(Number(row!.sum)).toBe(-40);
  });

  it('kitchens that take stock when food is made: reserved until started, cancelled before = released, after = waste', async () => {
    const b = await bar();
    expect((await b.o.c.put(`/outlets/${b.outlet}/sales-settings`, { kitchenTrigger: 'on_create', stockTrigger: 'on_prepare' })).status).toBe(200);
    await receive(b, [{ itemId: b.items.beans, qty: 1000, unitPrice: 250 }, { itemId: b.items.milk, qty: 1000, unitPrice: 20 }]);
    await latteRecipe(b);

    const o1 = await sell(b, b.pos, [{ productId: b.latte, qty: 2 }], 'dine_in');
    expect((await stockOf(b, b.items.beans)).reserved).toBe(36);
    // paying does not take stock at this outlet
    expect((await pay(b.pos, o1)).status).toBe(201);
    expect(await stockOf(b, b.items.beans)).toMatchObject({ qty: 1000, reserved: 36 });
    // the barista starts it: now it leaves stock
    expect((await b.o.c.post(`/kds/items/${o1.items[0].id}`, { status: 'preparing' })).status).toBe(200);
    expect(await stockOf(b, b.items.beans)).toMatchObject({ qty: 964, reserved: 0 });
    // bumping it again to ready does not take it twice
    expect((await b.o.c.post(`/kds/items/${o1.items[0].id}`, { status: 'ready' })).status).toBe(200);
    expect((await stockOf(b, b.items.beans)).qty).toBe(964);

    // cancelled before anyone started it: the reservation simply disappears
    const o2 = await sell(b, b.pos, [{ productId: b.latte, qty: 1 }], 'dine_in');
    expect((await stockOf(b, b.items.beans)).reserved).toBe(18);
    const manager = await inviteAndAccept(app, b.o.c, 'outlet_manager', { outletIds: [b.outlet] });
    expect((await manager.c.post('/auth/pin', { pin: '975310' })).status).toBe(200);
    const approver = { membershipId: manager.membershipId, pin: '975310' };
    expect((await b.pos.post(`/orders/${o2.id}/void`, { reason: 'Salah input', approver })).status).toBe(200);
    expect(await stockOf(b, b.items.beans)).toMatchObject({ qty: 964, reserved: 0 });

    // cancelled after it was made: stock stays out and the cost is written off
    const o3 = await sell(b, b.pos, [{ productId: b.latte, qty: 1 }], 'dine_in');
    expect((await b.o.c.post(`/kds/orders/${o3.id}`, { status: 'preparing' })).status).toBe(200);
    expect((await b.pos.post(`/orders/${o3.id}/void`, { reason: 'Tamu pergi', approver })).status).toBe(200);
    expect((await stockOf(b, b.items.beans)).qty).toBe(946);
    const waste = (await b.o.c.get(`/inventory/waste?locationId=${b.loc}`)).body;
    expect(waste.byReason).toEqual([{ reason: 'voided', label: 'Pesanan batal setelah dibuat', value: 18 * 250 + 150 * 20 }]);
  });
});

describe('stock operations', () => {
  it('receipts keep a moving average; waste takes the lot that expires first or the lot named', async () => {
    const b = await bar();
    await receive(b, [{ itemId: b.items.beans, qty: 1, unit: 'kg', unitPrice: 200_000 }]); // Rp 200/g
    await receive(b, [{ itemId: b.items.beans, qty: 1000, unitPrice: 300 }]); // Rp 300/g
    expect(await stockOf(b, b.items.beans)).toMatchObject({ qty: 2000, avgCost: 250, value: 500_000 });

    await receive(b, [
      { itemId: b.items.milk, qty: 1000, unitPrice: 20, batchCode: 'LATE', expiresOn: '2030-02-01' },
      { itemId: b.items.milk, qty: 1000, unitPrice: 20, batchCode: 'SOON', expiresOn: '2030-01-01' },
    ]);
    let w = await b.o.c.post('/inventory/waste', { clientRef: randomUUID(), locationId: b.loc, lines: [{ itemId: b.items.milk, qty: 300, reason: 'spilled' }] });
    expect(w.status, JSON.stringify(w.body)).toBe(201);
    let detail = (await b.o.c.get(`/inventory/items/${b.items.milk}/stock?locationId=${b.loc}`)).body;
    expect(detail.batches.map((x: any) => [x.code, x.qtyRemaining])).toEqual([['SOON', 700], ['LATE', 1000]]);

    const late = detail.batches.find((x: any) => x.code === 'LATE').id;
    const ref = randomUUID();
    w = await b.o.c.post('/inventory/waste', { clientRef: ref, locationId: b.loc, lines: [{ itemId: b.items.milk, qty: 1, unit: 'L', reason: 'expired', batchId: late }] });
    expect(w.status).toBe(201);
    expect(w.body.value).toBe(20_000);
    // the same form submitted twice is recorded once
    expect((await b.o.c.post('/inventory/waste', { clientRef: ref, locationId: b.loc, lines: [{ itemId: b.items.milk, qty: 1, unit: 'L', reason: 'expired', batchId: late }] })).body.replayed).toBe(true);
    detail = (await b.o.c.get(`/inventory/items/${b.items.milk}/stock?locationId=${b.loc}`)).body;
    expect(detail.batches.map((x: any) => x.code)).toEqual(['SOON']);
    expect(detail.balance.qty).toBe(700);

    // unknown unit, archived items and a cashier are refused
    expect((await b.o.c.post('/inventory/receipts', { clientRef: randomUUID(), locationId: b.loc, lines: [{ itemId: b.items.cup, qty: 1, unit: 'kg', unitPrice: 1 }] })).body.error.code).toBe('UNKNOWN_UNIT');
    expect((await b.cashier.c.get(`/inventory/stock?locationId=${b.loc}`)).status).toBe(403);
    expect((await b.pos.post('/inventory/waste', { clientRef: randomUUID(), locationId: b.loc, lines: [{ itemId: b.items.milk, qty: 1, reason: 'spilled' }] })).status).toBe(403);
  });

  it('a stock take keeps the system quantity of the moment each line was counted, so selling during the count does not skew it', async () => {
    const b = await bar();
    await b.o.c.put(`/recipes/products/${b.water}`, { lines: [{ itemId: b.items.bottle, qty: 1 }] });
    await receive(b, [{ itemId: b.items.bottle, qty: 24, unitPrice: 3_000 }, { itemId: b.items.cup, qty: 50, unitPrice: 1_000 }]);
    const c = await b.o.c.post('/inventory/counts', { locationId: b.loc, itemIds: [b.items.bottle, b.items.cup] });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    expect((await b.o.c.post('/inventory/counts', { locationId: b.loc })).body.error.code).toBe('COUNT_OPEN');

    // 22 bottles on the shelf (2 missing), then 3 are sold while the rest is counted
    expect((await b.o.c.put(`/inventory/counts/${c.body.id}/lines`, { lines: [{ itemId: b.items.bottle, countedQty: 22 }] })).status).toBe(200);
    const o = await sell(b, b.pos, [{ productId: b.water, qty: 3 }]);
    expect((await pay(b.pos, o)).status).toBe(201);
    const filled = (await b.o.c.put(`/inventory/counts/${c.body.id}/lines`, { lines: [{ itemId: b.items.cup, countedQty: 50 }] })).body;
    expect(filled.lines.find((l: any) => l.itemId === b.items.bottle)).toMatchObject({ expectedQty: 24, countedQty: 22, variance: -2, varianceValue: -6_000 });

    // inventory staff may count but not post; the manager posts
    const staff = await inviteAndAccept(app, b.o.c, 'inventory_staff', { outletIds: [b.outlet] });
    expect((await staff.c.put(`/inventory/counts/${c.body.id}/lines`, { lines: [{ itemId: b.items.cup, countedQty: 51 }] })).status).toBe(200);
    expect((await staff.c.post(`/inventory/counts/${c.body.id}/post`)).status).toBe(403);
    const posted = await b.o.c.post(`/inventory/counts/${c.body.id}/post`);
    expect(posted.status).toBe(200);
    expect(posted.body).toMatchObject({ status: 'posted', varianceValue: -6_000 + 1_000 });
    expect(await stockOf(b, b.items.bottle)).toMatchObject({ qty: 19 }); // 24 - 3 sold - 2 missing
    expect(await stockOf(b, b.items.cup)).toMatchObject({ qty: 51 });
    expect((await b.o.c.get(`/inventory/movements?locationId=${b.loc}&kind=count`)).body.items[0].source.label).toMatch(/^Opname #\d+$/);
  });

  it('transfers: approved, sent at the source average cost, received short = transfer loss; only allowed locations', async () => {
    const b = await bar();
    const wh = await b.o.c.post('/inventory/locations', { name: 'Gudang Pusat' });
    expect(wh.status).toBe(201);
    const whId = wh.body.id;
    const rc = await b.o.c.post('/inventory/receipts', { clientRef: randomUUID(), locationId: whId, kind: 'opening', lines: [{ itemId: b.items.beans, qty: 5, unit: 'kg', unitPrice: 240_000 }, { itemId: b.items.milk, qty: 10, unit: 'L', unitPrice: 18_000, expiresOn: '2030-03-01' }] });
    expect(rc.status).toBe(201);

    // the outlet manager (one outlet, no warehouse access) requests from the warehouse
    const manager = await inviteAndAccept(app, b.o.c, 'outlet_manager', { outletIds: [b.outlet] });
    expect((await manager.c.get(`/inventory/stock?locationId=${whId}`)).status).toBe(403);
    const t = await manager.c.post('/inventory/transfers', { fromLocationId: whId, toLocationId: b.loc, lines: [{ itemId: b.items.beans, qty: 2, unit: 'kg' }, { itemId: b.items.milk, qty: 4000 }] });
    expect(t.status, JSON.stringify(t.body)).toBe(201);
    expect(t.body).toMatchObject({ status: 'requested', code: expect.stringMatching(/^TRF-\d{4}$/) });
    expect((await manager.c.post(`/inventory/transfers/${t.body.id}/approve`)).status).toBe(403); // the warehouse side approves
    expect((await manager.c.post(`/inventory/transfers/${t.body.id}/receive`, {})).body.error.code).toBe('TRANSFER_NOT_SENT');

    expect((await b.o.c.post(`/inventory/transfers/${t.body.id}/approve`)).body.status).toBe('approved');
    const sent = await b.o.c.post(`/inventory/transfers/${t.body.id}/send`, {});
    expect(sent.body.status).toBe('sent');
    expect(await stockOf(b, b.items.beans, whId)).toMatchObject({ qty: 3000 });

    const milkLine = sent.body.lines.find((l: any) => l.item.id === b.items.milk);
    const got = await manager.c.post(`/inventory/transfers/${t.body.id}/receive`, { lines: [{ lineId: milkLine.id, qty: 3500 }], note: 'Satu karton bocor' });
    expect(got.status, JSON.stringify(got.body)).toBe(200);
    expect(got.body.status).toBe('received');
    expect(await stockOf(b, b.items.beans)).toMatchObject({ qty: 2000, avgCost: 240 });
    expect(await stockOf(b, b.items.milk)).toMatchObject({ qty: 3500, avgCost: 18 });
    // the lot and its expiry travel with the milk
    expect((await b.o.c.get(`/inventory/items/${b.items.milk}/stock?locationId=${b.loc}`)).body.batches[0]).toMatchObject({ expiresOn: '2030-03-01', qtyRemaining: 3500 });
    const waste = (await b.o.c.get(`/inventory/waste?locationId=${b.loc}`)).body;
    expect(waste.items[0]).toMatchObject({ reason: 'transfer_loss', qty: 500, value: 9_000 });
    expect((await b.o.c.post(`/inventory/transfers/${t.body.id}/cancel`, { reason: 'Batal saja' })).body.error.code).toBe('TRANSFER_ALREADY_SENT');
  });

  it('recipes refuse options of other menus, backdating, and conditions on add-on recipes; other businesses see nothing', async () => {
    const b = await bar();
    const other = await registerOwner(app);
    await other.c.post('/catalog/modifier-groups', { name: 'X', minSelect: 0, maxSelect: 1, options: [{ name: 'Y', priceDelta: 0 }] });
    const foreignOpt = (await other.c.get('/catalog/modifier-groups')).body[0].options[0].id;
    let r = await b.o.c.put(`/recipes/products/${b.latte}`, { lines: [{ itemId: b.items.beans, qty: 18, conditions: [{ optionId: foreignOpt, selected: true }] }] });
    expect(r.body.error.code).toBe('UNKNOWN_OPTION');
    r = await b.o.c.put(`/recipes/products/${b.latte}`, { lines: [{ itemId: b.items.beans, qty: 18 }], effectiveFrom: new Date(Date.now() - 86_400_000).toISOString() });
    expect(r.body.error.code).toBe('RECIPE_BACKDATED');
    r = await b.o.c.put(`/recipes/options/${b.opt('Extra shot')}`, { lines: [{ itemId: b.items.beans, qty: 18, conditions: [{ optionId: b.opt('Es'), selected: true }] }] });
    expect(r.body.error.code).toBe('OPTION_RECIPE_CONDITIONS');

    // a scheduled version is listed but not used yet
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
    expect((await b.o.c.put(`/recipes/products/${b.latte}`, { lines: [{ itemId: b.items.beans, qty: 18 }] })).status).toBe(200);
    expect((await b.o.c.put(`/recipes/products/${b.latte}`, { lines: [{ itemId: b.items.beans, qty: 22 }], effectiveFrom: tomorrow })).status).toBe(200);
    const d = (await b.o.c.get(`/recipes/products/${b.latte}`)).body;
    expect(d.versions.map((v: any) => v.state)).toEqual(['scheduled', 'current']);
    expect(d.lines[0].qty).toBe(18);

    expect((await other.c.get(`/inventory/items/${b.items.beans}/stock?locationId=${b.loc}`)).status).toBe(404);
    expect((await other.c.get(`/recipes/products/${b.latte}`)).status).toBe(404);
    expect((await other.c.get('/inventory/items')).body).toEqual([]);
  });
});
