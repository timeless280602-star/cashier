/** Phase 8: the till's cash drawer: optional session, cash in and out, count and the difference in the journal. */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { priceOrder } from '@tenant-os/domain';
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

async function shop() {
  const o = await registerOwner(app);
  const outlet = o.me.tenant.outlets[0].id as string;
  const cat = (await o.c.post('/catalog/categories', { name: 'Pastry' })).body.id;
  const croissant = (await o.c.post('/catalog/products', { name: 'Croissant', sku: 'PS-01', basePrice: 25_000, categoryId: cat })).body.id as string;
  const cashier = await inviteAndAccept(app, o.c, 'cashier', { outletIds: [outlet] });
  const manager = await inviteAndAccept(app, o.c, 'outlet_manager', { outletIds: [outlet] });
  expect((await cashier.c.post('/auth/pin', { pin: PIN })).status).toBe(200);
  expect((await manager.c.post('/auth/pin', { pin: MGR_PIN })).status).toBe(200);
  const dev = await o.c.post('/devices', { name: 'Kasir Depan', type: 'pos', outletId: outlet });
  const pos = new Client(app);
  expect((await pos.post('/pos/activate', { code: dev.body.activationCode })).status).toBe(200);
  expect((await pos.post('/pos/pin-login', { membershipId: cashier.membershipId, pin: PIN })).status).toBe(200);
  const menu = (await pos.get('/pos/menu')).body;
  const mgr = { membershipId: manager.membershipId, pin: MGR_PIN };
  return { o, outlet, pos, cashier, manager, mgr, croissant, menu };
}
type Shop = Awaited<ReturnType<typeof shop>>;

const move = (s: Shop, body: object, key = randomUUID()) =>
  s.pos.agent.post('/api/v1/pos/drawer/movements').set('Origin', TEST_ENV.WEB_ORIGIN).set('Idempotency-Key', key).send(body);

/** A takeaway croissant order paid in cash at the till (Rp27.500 with 10% tax). */
async function cashSale(s: Shop, qty = 1) {
  const expected = priceOrder({ type: 'takeaway', lines: [{ unitPrice: 25_000, qty }] }, s.menu.settings).total;
  const o = await s.pos.post('/orders', { clientRef: randomUUID(), type: 'takeaway', lines: [{ productId: s.croissant, qty, optionIds: [] }], expectedTotal: expected });
  expect(o.status, JSON.stringify(o.body)).toBe(201);
  const p = await s.pos.agent.post(`/api/v1/orders/${o.body.id}/payments`).set('Origin', TEST_ENV.WEB_ORIGIN).set('Idempotency-Key', randomUUID()).send({ method: 'cash', amount: 100_000 });
  expect(p.status).toBe(201);
  return { id: o.body.id as string, total: expected, paymentId: p.body.payment.id as string };
}

describe('cash drawer', () => {
  it('expected cash follows the float, cash sales, cash in and out; money movements need cash.manage or a manager PIN', async () => {
    const s = await shop();
    // selling never waits for a drawer session
    await cashSale(s);
    expect((await s.pos.get('/pos/drawer')).body).toEqual({ open: null, last: null });

    const opened = await s.pos.post('/pos/drawer/open', { openingFloat: 200_000 });
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    expect((await s.pos.post('/pos/drawer/open', { openingFloat: 1 })).body.error.code).toBe('DRAWER_ALREADY_OPEN');

    const a = await cashSale(s, 2); // 55.000
    const b = await cashSale(s); // 27.500

    // a cashier may open the drawer without a sale (audited), but moving money needs a manager
    expect((await move(s, { kind: 'no_sale', reason: 'Tukar uang pecahan' })).status).toBe(201);
    const denied = await move(s, { kind: 'float_in', amount: 50_000, reason: 'Tambah receh' });
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe('APPROVAL_REQUIRED');
    const key = randomUUID();
    const [f1, f2] = await Promise.all([
      move(s, { kind: 'float_in', amount: 50_000, reason: 'Tambah receh', approver: s.mgr }, key),
      move(s, { kind: 'float_in', amount: 50_000, reason: 'Tambah receh', approver: s.mgr }, key),
    ]);
    expect([f1.status, f2.status]).toEqual([201, 201]);
    expect(f1.body.id).toBe(f2.body.id);
    expect((await move(s, { kind: 'drop', amount: 100_000, reason: 'Setor ke brankas', approver: s.mgr })).status).toBe(201);
    expect((await move(s, { kind: 'expense', amount: 15_000, reason: 'Beli es batu', approver: s.mgr })).status).toBe(201);
    expect((await move(s, { kind: 'drop', amount: 10_000_000, reason: 'Terlalu banyak', approver: s.mgr })).body.error.code).toBe('DRAWER_SHORT');

    const cur = (await s.pos.get('/pos/drawer')).body.open;
    // 200.000 + 55.000 + 27.500 + 50.000 − 100.000 − 15.000 (the sale before opening does not count)
    expect(cur.expectedCash).toBe(217_500);
    expect(cur.breakdown).toMatchObject({ cashSales: a.total + b.total, cashPayments: 2, floatIn: 50_000, drops: 100_000, expenses: 15_000 });
    expect(cur.movements.map((m: any) => m.kind)).toEqual(['no_sale', 'float_in', 'drop', 'expense']);

    // a cash refund paid at this till leaves the drawer
    const refund = await s.pos.agent
      .post(`/api/v1/orders/${b.id}/refunds`)
      .set('Origin', TEST_ENV.WEB_ORIGIN)
      .set('Idempotency-Key', randomUUID())
      .send({ amount: 10_000, reason: 'Croissant gosong', approver: s.mgr });
    expect(refund.status, JSON.stringify(refund.body)).toBe(201);
    expect((await s.pos.get('/pos/drawer')).body.open.expectedCash).toBe(207_500);

    // the count matches: closed without a journal
    const closed = await s.pos.post('/pos/drawer/close', { countedCash: 207_500 });
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);
    expect(closed.body).toMatchObject({ status: 'closed', expectedCash: 207_500, countedCash: 207_500, variance: 0 });
    const drawerJournals = (await s.o.c.get('/finance/journals?pageSize=100')).body.items.filter((e: any) => e.sourceType === 'cash_drawer');
    expect(drawerJournals).toHaveLength(1); // only the expense
    expect(drawerJournals[0]).toMatchObject({ sourceLabel: 'Laci kas', amount: 15_000 });
  });

  it('a short count needs a note and a manager; the difference goes to the journal; history cannot change', async () => {
    const s = await shop();
    await s.pos.post('/pos/drawer/open', { openingFloat: 100_000 });
    await cashSale(s);
    expect((await s.pos.post('/pos/drawer/close', { countedCash: 122_500 })).body.error.code).toBe('NOTE_REQUIRED');
    expect((await s.pos.post('/pos/drawer/close', { countedCash: 122_500, note: 'Kurang kembalian' })).body.error.code).toBe('APPROVAL_REQUIRED');
    const c = await s.pos.post('/pos/drawer/close', { countedCash: 122_500, note: 'Kurang kembalian', approver: s.mgr });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    expect(c.body).toMatchObject({ expectedCash: 127_500, countedCash: 122_500, variance: -5_000, closeNote: 'Kurang kembalian' });

    const j = (await s.o.c.get('/finance/journals?pageSize=100')).body.items.find((e: any) => e.sourceType === 'cash_drawer');
    expect(j.description).toBe('Selisih kurang laci kas');
    expect(j.lines).toEqual(
      expect.arrayContaining([expect.objectContaining({ debit: 5_000, credit: 0 }), expect.objectContaining({ debit: 0, credit: 5_000 })]),
    );

    // the back office sees every session; a cashier's own login does not
    const list = (await s.o.c.get('/cash/sessions')).body;
    expect(list.total).toBe(1);
    expect(list.items[0]).toMatchObject({ status: 'closed', variance: -5_000, openedBy: 'Staf cashier', device: { name: 'Kasir Depan' } });
    expect((await s.cashier.c.get('/cash/sessions')).status).toBe(403);
    // drawer actions only from a till
    expect((await s.o.c.post('/pos/drawer/open', { openingFloat: 1 })).status).toBe(403);
    // a closed session is history: the database refuses to reopen it
    const { DbService } = await import('../src/infra/db.service');
    const db = app.get(DbService);
    await expect(
      db.app.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.tenant_id', ${s.o.tenantId}, true)`;
        await tx.$executeRaw`UPDATE cash_sessions SET close_note = 'ubah' WHERE id = ${c.body.id}::uuid`;
      }),
    ).rejects.toThrow(/closed/);
  });
});
