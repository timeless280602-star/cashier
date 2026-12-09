/** Phase 5: suppliers, purchase orders and partial receipts, bills and payments, automatic journals, statements. */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient } from '@tenant-os/db';
import { localDate, priceOrder, resolveSelection } from '@tenant-os/domain';
import { DbService } from '../src/infra/db.service';
import { FinancePoster, Journals } from '../src/modules/finance/journal.service';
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
const today = () => localDate(new Date(), 'Asia/Jakarta');
const day = (n: number) => new Date(Date.parse(`${today()}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** A coffee bar with two ingredients, a supplier on 14-day terms, a latte recipe and a cashier POS. */
async function shop() {
  const o = await registerOwner(app);
  const outlet = o.me.tenant.outlets[0].id as string;
  const latte = (await o.c.post('/catalog/products', { name: 'Caffe Latte', sku: 'KP-LAT', basePrice: 30_000 })).body.id as string;
  const item = async (b: object) => {
    const r = await o.c.post('/inventory/items', b);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.id as string;
  };
  const beans = await item({ name: 'Biji kopi', sku: 'KOPI', baseUnit: 'g', units: [{ name: 'pack', factor: 1000 }] });
  const milk = await item({ name: 'Susu segar', sku: 'SUSU', baseUnit: 'ml', units: [{ name: 'kotak', factor: 1000 }] });
  const loc = (await o.c.get('/inventory/locations')).body.find((l: any) => l.outletId === outlet).id as string;
  const sup = await o.c.post('/purchasing/suppliers', { name: 'Roastery Nusantara', phone: '0812000111', paymentTermsDays: 14 });
  expect(sup.status, JSON.stringify(sup.body)).toBe(201);
  expect((await o.c.put(`/recipes/products/${latte}`, { lines: [{ itemId: beans, qty: 18 }, { itemId: milk, qty: 150 }] })).status).toBe(200);

  const cashier = await inviteAndAccept(app, o.c, 'cashier', { outletIds: [outlet] });
  expect((await cashier.c.post('/auth/pin', { pin: PIN })).status).toBe(200);
  const dev = await o.c.post('/devices', { name: 'Kasir', type: 'pos', outletId: outlet });
  const pos = new Client(app);
  expect((await pos.post('/pos/activate', { code: dev.body.activationCode })).status).toBe(200);
  expect((await pos.post('/pos/pin-login', { membershipId: cashier.membershipId, pin: PIN })).status).toBe(200);
  const accounts = (await o.c.get('/finance/accounts')).body as any[];
  const acc = (key: string) => accounts.find((a) => a.systemKey === key || a.code === key).id as string;
  return { o, outlet, loc, latte, beans, milk, supplier: sup.body.id as string, pos, acc };
}
type Shop = Awaited<ReturnType<typeof shop>>;

async function sell(s: Shop, qty: number, type: 'dine_in' | 'takeaway' = 'dine_in') {
  const menu = (await s.pos.get(`/pos/menu?outletId=${s.outlet}`)).body;
  const p = menu.products.find((x: any) => x.id === s.latte);
  const unitPrice = resolveSelection(p.price, p.groups, []).unitPrice;
  const expected = priceOrder({ type, lines: [{ unitPrice, qty }] }, menu.settings);
  const r = await s.pos.post('/orders', { clientRef: randomUUID(), outletId: s.outlet, type, lines: [{ productId: s.latte, qty, optionIds: [] }], expectedTotal: expected.total });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const pay = await s.pos.agent.post(`/api/v1/orders/${r.body.id}/payments`).set('Origin', TEST_ENV.WEB_ORIGIN).set('Idempotency-Key', randomUUID()).send({ method: 'cash', amount: r.body.total });
  expect(pay.status, JSON.stringify(pay.body)).toBe(201);
  return r.body as { id: string; total: number; net: number; service: number; tax: number };
}

async function createPo(s: Shop, lines: object[], extra: object = {}) {
  const r = await s.o.c.post('/purchasing/orders', { supplierId: s.supplier, locationId: s.loc, lines, submit: true, ...extra });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body;
}

const stockQty = async (s: Shop, itemId: string) =>
  ((await s.o.c.get(`/inventory/stock?locationId=${s.loc}`)).body.items.find((i: any) => i.id === itemId)?.qty ?? 0) as number;

/** Every journal of the business balances (also checked by the database at commit). */
async function allJournalsBalance(s: Shop) {
  const j = (await s.o.c.get('/finance/journals?pageSize=200')).body;
  for (const e of j.items) {
    const d = e.lines.reduce((a: number, l: any) => a + l.debit, 0);
    const c = e.lines.reduce((a: number, l: any) => a + l.credit, 0);
    expect(d, `JU-${e.number} ${e.description}`).toBe(c);
  }
  return j;
}

describe('purchase orders and receipts', () => {
  it('a purchase order never moves stock; partial deliveries add exactly what arrived; more than ordered is refused', async () => {
    const s = await shop();
    const po = await createPo(s, [
      { itemId: s.beans, qty: 5, unit: 'pack', unitPrice: 250_000 },
      { itemId: s.milk, qty: 10, unit: 'kotak', unitPrice: 22_000 },
    ]);
    expect(po).toMatchObject({ status: 'approved', total: 1_470_000 }); // the owner may approve: approved on submit
    expect(await stockQty(s, s.beans)).toBe(0);
    expect(await stockQty(s, s.milk)).toBe(0);
    const [lb, lm] = po.lines;

    // first delivery: 3 of 5 packs and all the milk, invoiced at a higher milk price, on 14-day credit
    const r1 = await s.o.c.post(`/purchasing/orders/${po.id}/receipts`, {
      clientRef: randomUUID(),
      reference: 'INV-778',
      payment: 'payable',
      lines: [
        { poLineId: lb.id, qty: 3 },
        { poLineId: lm.id, qty: 10, unitPrice: 23_000, batchCode: 'SUSU-0912', expiresOn: day(7) },
      ],
    });
    expect(r1.status, JSON.stringify(r1.body)).toBe(201);
    expect(r1.body.order).toMatchObject({ status: 'partially_received' });
    expect(r1.body.order.lines.map((l: any) => [l.received, l.remaining])).toEqual([[3, 2], [10, 0]]);
    expect(r1.body.receipt.bill).toMatchObject({ dueOn: day(14) });
    expect(await stockQty(s, s.beans)).toBe(3000);
    expect(await stockQty(s, s.milk)).toBe(10_000);

    // more than is still open on the line is refused, and nothing moves
    const over = await s.o.c.post(`/purchasing/orders/${po.id}/receipts`, { clientRef: randomUUID(), payment: 'payable', lines: [{ poLineId: lb.id, qty: 3 }] });
    expect(over.status).toBe(409);
    expect(over.body.error.code).toBe('OVER_RECEIPT');
    expect(await stockQty(s, s.beans)).toBe(3000);

    // the rest arrives dearer: the owner is warned, the moving average follows, price history kept
    const ref = randomUUID();
    const r2 = await s.o.c.post(`/purchasing/orders/${po.id}/receipts`, { clientRef: ref, payment: 'payable', lines: [{ poLineId: lb.id, qty: 2, unitPrice: 275_000 }] });
    expect(r2.status, JSON.stringify(r2.body)).toBe(201);
    expect(r2.body.order.status).toBe('received');
    expect(r2.body.receipt.priceChanges).toEqual([expect.objectContaining({ name: 'Biji kopi', previous: 250, current: 275, pct: 10 })]);
    const stock = (await s.o.c.get(`/inventory/stock?locationId=${s.loc}`)).body.items.find((i: any) => i.id === s.beans);
    expect(stock).toMatchObject({ qty: 5000, avgCost: 260 });
    // a retried submit is the same receipt
    const again = await s.o.c.post(`/purchasing/orders/${po.id}/receipts`, { clientRef: ref, payment: 'payable', lines: [{ poLineId: lb.id, qty: 2 }] });
    expect(again.body.receipt.replayed).toBe(true);
    expect(await stockQty(s, s.beans)).toBe(5000);

    const sup = (await s.o.c.get(`/purchasing/suppliers/${s.supplier}`)).body;
    expect(sup.items.find((i: any) => i.itemId === s.beans)).toMatchObject({ unitName: 'pack', lastPrice: 275_000 });
    expect(sup.items.find((i: any) => i.itemId === s.beans).history.map((h: any) => h.unitPrice)).toEqual([275_000, 250_000]);

    const bills = (await s.o.c.get('/purchasing/bills?status=open')).body.items;
    expect(bills.map((b: any) => b.total).sort()).toEqual([550_000, 980_000]);
    const list = (await s.o.c.get('/purchasing/suppliers')).body;
    expect(list[0]).toMatchObject({ openBalance: 1_530_000, openBills: 2 });
  });

  it('closing a partly delivered order; cancelling is only possible before anything arrived', async () => {
    const s = await shop();
    const po = await createPo(s, [{ itemId: s.beans, qty: 4, unit: 'pack', unitPrice: 250_000 }]);
    await s.o.c.post(`/purchasing/orders/${po.id}/receipts`, { clientRef: randomUUID(), payment: 'cash', lines: [{ poLineId: po.lines[0].id, qty: 1 }] });
    const c = await s.o.c.post(`/purchasing/orders/${po.id}/cancel`, { reason: 'Salah pesan' });
    expect(c.status).toBe(409);
    const cl = await s.o.c.post(`/purchasing/orders/${po.id}/close`, { reason: 'Stok pemasok habis' });
    expect(cl.status, JSON.stringify(cl.body)).toBe(200);
    expect(cl.body.status).toBe('closed');
    const r = await s.o.c.post(`/purchasing/orders/${po.id}/receipts`, { clientRef: randomUUID(), payment: 'cash', lines: [{ poLineId: po.lines[0].id, qty: 1 }] });
    expect(r.status).toBe(409);

    const po2 = await createPo(s, [{ itemId: s.milk, qty: 1, unit: 'kotak', unitPrice: 22_000 }]);
    expect((await s.o.c.post(`/purchasing/orders/${po2.id}/cancel`, { reason: 'Tidak jadi' })).body.status).toBe('cancelled');
  });

  it('staff without approval rights submit; a manager approves; a cashier sees nothing', async () => {
    const s = await shop();
    const staff = await inviteAndAccept(app, s.o.c, 'inventory_staff', { outletIds: [s.outlet] });
    const r = await staff.c.post('/purchasing/orders', { supplierId: s.supplier, locationId: s.loc, lines: [{ itemId: s.beans, qty: 1, unit: 'pack', unitPrice: 250_000 }], submit: true });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.status).toBe('submitted');
    expect((await staff.c.post(`/purchasing/orders/${r.body.id}/approve`)).status).toBe(403);
    expect((await staff.c.post(`/purchasing/orders/${r.body.id}/receipts`, { clientRef: randomUUID(), payment: 'payable', lines: [{ poLineId: r.body.lines[0].id, qty: 1 }] })).status).toBe(409);
    const mgr = await inviteAndAccept(app, s.o.c, 'outlet_manager', { outletIds: [s.outlet] });
    expect((await mgr.c.post(`/purchasing/orders/${r.body.id}/approve`)).body.status).toBe('approved');
    expect((await mgr.c.get('/finance/reports/profit-loss?from=2026-01-01&to=2026-12-31')).status).toBe(403);
    const cashier = await inviteAndAccept(app, s.o.c, 'cashier', { outletIds: [s.outlet] });
    expect((await cashier.c.get('/purchasing/orders')).status).toBe(403);
    expect((await cashier.c.get('/finance/journals')).status).toBe(403);
    expect((await cashier.c.get('/purchasing/bills')).status).toBe(403);
  });
});

describe('journals and statements', () => {
  it('every journal balances; profit equals sales − cost of goods − expenses; the books agree with stock and bills', async () => {
    const s = await shop();
    // capital paid in, then goods on credit, a cash purchase, sales, a refund, rent and a partial bill payment
    const cap = await s.o.c.post('/finance/journals', {
      clientRef: randomUUID(),
      date: today(),
      description: 'Setoran modal awal',
      lines: [
        { accountId: s.acc('BANK'), debit: 10_000_000 },
        { accountId: s.acc('CAPITAL'), credit: 10_000_000 },
      ],
    });
    expect(cap.status, JSON.stringify(cap.body)).toBe(201);
    const po = await createPo(s, [{ itemId: s.beans, qty: 2, unit: 'pack', unitPrice: 250_000 }]);
    await s.o.c.post(`/purchasing/orders/${po.id}/receipts`, { clientRef: randomUUID(), payment: 'payable', lines: [{ poLineId: po.lines[0].id, qty: 2 }] });
    // plain cash receipt with a price that does not divide evenly (Rp 22.001 for 1 L)
    const rc = await s.o.c.post('/inventory/receipts', { clientRef: randomUUID(), locationId: s.loc, payment: 'cash', supplierName: 'Pasar', lines: [{ itemId: s.milk, qty: 3, unit: 'kotak', unitPrice: 22_001 }] });
    expect(rc.status, JSON.stringify(rc.body)).toBe(201);

    const o1 = await sell(s, 2, 'dine_in');
    const o2 = await sell(s, 1, 'takeaway');
    const o3 = await sell(s, 1, 'dine_in');
    const refund = await s.o.c.agent.post(`/api/v1/orders/${o3.id}/refunds`).set('Origin', TEST_ENV.WEB_ORIGIN).set('Idempotency-Key', randomUUID()).send({ amount: 10_000, reason: 'Kopi tumpah' });
    expect(refund.status, JSON.stringify(refund.body)).toBe(201);

    const rent = await s.o.c.post('/finance/expenses', { clientRef: randomUUID(), outletId: s.outlet, accountId: s.acc('6-1100'), spentOn: today(), amount: 1_500_000, description: 'Sewa Desember', payment: 'bank' });
    expect(rent.status, JSON.stringify(rent.body)).toBe(201);
    const bill = (await s.o.c.get('/purchasing/bills?status=open')).body.items[0];
    const pay = await s.o.c.post(`/purchasing/bills/${bill.id}/payments`, { clientRef: randomUUID(), amount: 200_000, accountId: s.acc('BANK'), paidOn: today() });
    expect(pay.status, JSON.stringify(pay.body)).toBe(201);
    expect(pay.body.bill).toMatchObject({ status: 'partially_paid', open: 300_000 });

    // the profit and loss from the journal ...
    const pl = (await s.o.c.get(`/finance/reports/profit-loss?from=${today()}&to=${today()}`)).body;
    expect(pl.posting).toMatchObject({ pending: 0, failing: 0 });
    // ... equals what an independent count of the documents gives
    const orders = await Promise.all([o1, o2, o3].map(async (o) => (await s.o.c.get(`/orders/${o.id}`)).body));
    const cogs = orders.reduce((a, o) => a + o.cogs.actual, 0);
    const o3share = 10_000 / o3.total;
    const revenue = orders.reduce((a, o) => a + o.net + o.service, 0) - Math.round(o3.net * o3share) - Math.min(Math.round(o3.service * o3share), 10_000 - Math.round(o3.net * o3share));
    const rev = pl.sections.find((x: any) => x.key === 'revenue');
    const cg = pl.sections.find((x: any) => x.key === 'cogs');
    const ex = pl.sections.find((x: any) => x.key === 'expense');
    expect(rev.total).toBe(revenue);
    expect(cg.total).toBe(cogs);
    expect(ex.total).toBe(1_500_000);
    expect(pl.net.amount).toBe(revenue - cogs - 1_500_000);
    expect(cogs).toBe(4 * (18 * 250 + 150 * 22));

    const bs = (await s.o.c.get(`/finance/reports/balance-sheet?asOf=${today()}`)).body;
    expect(bs.balanced).toBe(true);
    expect(bs.equity.earnings).toBe(pl.net.amount);
    expect(bs.checks.map((c: any) => [c.key, c.ok])).toEqual([['inventory', true], ['transit', true], ['ap', true]]);
    expect(bs.checks.find((c: any) => c.key === 'ap').journal).toBe(300_000);
    const tb = (await s.o.c.get(`/finance/reports/trial-balance?asOf=${today()}`)).body;
    expect(tb.balanced).toBe(true);

    const cf = (await s.o.c.get(`/finance/reports/cash-flow?from=${today()}&to=${today()}`)).body;
    expect(cf.reconciles).toBe(true);
    const line = (k: string) => cf.lines.find((l: any) => l.key === k)?.net ?? 0;
    expect(line('sales')).toBe(o1.total + o2.total + o3.total);
    expect(line('refunds')).toBe(-10_000);
    expect(line('suppliers')).toBe(-(66_003 + 200_000));
    expect(line('expenses')).toBe(-1_500_000);
    expect(line('financing')).toBe(10_000_000);

    const journals = await allJournalsBalance(s);
    // the cash receipt's rounding (3 × 22.001 vs 3000 ml at Rp 22,001/ml) lands on purchase price variance, never off-balance
    const count = (t: string) => journals.items.filter((j: any) => j.sourceType === t).length;
    expect([count('manual'), count('order'), count('refund'), count('stock'), count('expense'), count('supplier_payment')]).toEqual([1, 3, 1, 5, 1, 1]);
    // the refunded latte was already made: its two ingredients move from cost of goods to waste
    expect(count('waste')).toBe(2);
  });

  it('the database refuses unbalanced or changed journals; a journal is reversed once; automatic accounts stay automatic', async () => {
    const s = await shop();
    const db = app.get(DbService);
    // unbalanced: refused at commit by the deferred constraint trigger
    await expect(
      db.tenant({ tenantId: s.o.tenantId }, async (tx) => {
        const acc = await tx.account.findFirstOrThrow({ where: { systemKey: 'CASH' } });
        await tx.journalEntry.create({
          data: { tenantId: s.o.tenantId, number: 9_001, entryDate: new Date(), description: 'x', sourceType: 'manual', sourceKey: randomUUID(), lines: { create: [{ position: 0, accountId: acc.id, debit: 100n }, { position: 1, accountId: acc.id, credit: 90n }] } },
        });
      }),
    ).rejects.toThrow(/JOURNAL_UNBALANCED/);

    const j = await s.o.c.post('/finance/journals', {
      clientRef: randomUUID(),
      date: today(),
      description: 'Beli sapu dan pel',
      lines: [
        { accountId: s.acc('6-1300'), outletId: s.outlet, debit: 85_000 },
        { accountId: s.acc('PETTY_CASH'), outletId: s.outlet, credit: 85_000 },
      ],
    });
    expect(j.status, JSON.stringify(j.body)).toBe(201);
    // the application cannot change it, and neither can the database owner
    await expect(db.tenant({ tenantId: s.o.tenantId }, (tx) => tx.$executeRaw`UPDATE journal_lines SET debit = 1 WHERE entry_id = ${j.body.id}::uuid AND debit > 0`)).rejects.toThrow(/permission denied/);
    await expect(db.tenant({ tenantId: s.o.tenantId }, (tx) => tx.$executeRaw`DELETE FROM journal_entries WHERE id = ${j.body.id}::uuid`)).rejects.toThrow(/permission denied/);
    const owner = createClient(TEST_ENV.DATABASE_OWNER_URL!);
    try {
      await expect(owner.$transaction([owner.$executeRawUnsafe('ALTER TABLE journal_entries NO FORCE ROW LEVEL SECURITY'), owner.$executeRawUnsafe(`DELETE FROM journal_entries WHERE id = '${j.body.id}'`)])).rejects.toThrow(/JOURNAL_IMMUTABLE/);
      await expect(owner.$transaction([owner.$executeRawUnsafe('ALTER TABLE journal_lines NO FORCE ROW LEVEL SECURITY'), owner.$executeRawUnsafe(`UPDATE journal_lines SET memo = 'x' WHERE entry_id = '${j.body.id}'`)])).rejects.toThrow(/JOURNAL_IMMUTABLE/);
    } finally {
      await owner.$disconnect();
    }

    const r1 = await s.o.c.post(`/finance/journals/${j.body.id}/reverse`, { reason: 'Salah akun' });
    expect(r1.status, JSON.stringify(r1.body)).toBe(201);
    const r2 = await s.o.c.post(`/finance/journals/${j.body.id}/reverse`, { reason: 'Lagi' });
    expect(r2.status).toBe(409);
    expect(r2.body.error.code).toBe('JOURNAL_ALREADY_REVERSED');
    expect((await s.o.c.post(`/finance/journals/${r1.body.id}/reverse`, { reason: 'Balik pembalik' })).body.error.code).toBe('JOURNAL_IS_REVERSAL');
    const det = (await s.o.c.get(`/finance/journals/${j.body.id}`)).body;
    expect(det).toMatchObject({ canReverse: false, reversedBy: { id: r1.body.id } });

    // an automatic journal is corrected where it came from, not reversed by hand
    const o = await sell(s, 1);
    const sale = (await s.o.c.get('/finance/journals?sourceType=order')).body.items[0];
    expect(sale.description).toMatch(/^Penjualan #\d{4}/);
    expect((await s.o.c.post(`/finance/journals/${sale.id}/reverse`, { reason: 'Coba' })).body.error.code).toBe('AUTO_JOURNAL');
    expect(o.total).toBeGreaterThan(0);
    // inventory and payables only through stock and bills
    const bad = await s.o.c.post('/finance/journals', { clientRef: randomUUID(), date: today(), description: 'Koreksi persediaan', lines: [{ accountId: s.acc('INVENTORY'), debit: 1_000 }, { accountId: s.acc('CASH'), credit: 1_000 }] });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('AUTO_ONLY_ACCOUNT');
    const unbalanced = await s.o.c.post('/finance/journals', { clientRef: randomUUID(), date: today(), description: 'Tidak seimbang', lines: [{ accountId: s.acc('CASH'), debit: 1_000 }, { accountId: s.acc('CAPITAL'), credit: 900 }] });
    expect(unbalanced.status).toBe(400);
  });

  it('closed periods: nothing is dated inside; a late automatic posting moves to the first open day', async () => {
    const s = await shop();
    const close = await s.o.c.post('/finance/close', { through: day(-1) });
    expect(close.status, JSON.stringify(close.body)).toBe(200);
    expect(close.body.closedThrough).toBe(day(-1));
    expect((await s.o.c.post('/finance/close', { through: day(-2) })).body.error.code).toBe('ALREADY_CLOSED');
    expect((await s.o.c.post('/finance/close', { through: today() })).body.error.code).toBe('CLOSE_FUTURE');
    const j = await s.o.c.post('/finance/journals', { clientRef: randomUUID(), date: day(-1), description: 'Telat', lines: [{ accountId: s.acc('6-1900'), debit: 1_000 }, { accountId: s.acc('CASH'), credit: 1_000 }] });
    expect(j.status).toBe(409);
    expect(j.body.error.code).toBe('PERIOD_CLOSED');
    const e = await s.o.c.post('/finance/expenses', { clientRef: randomUUID(), outletId: s.outlet, accountId: s.acc('6-1200'), spentOn: day(-3), amount: 50_000, description: 'Listrik', payment: 'cash' });
    expect(e.status).toBe(409);
    // the database itself refuses a dated entry in the closed period
    const db = app.get(DbService);
    await expect(
      db.tenant({ tenantId: s.o.tenantId }, async (tx) => {
        const accs = await tx.account.findMany({ where: { systemKey: { in: ['CASH', 'CAPITAL'] } } });
        await tx.journalEntry.create({
          data: { tenantId: s.o.tenantId, number: 9_002, entryDate: new Date(`${day(-1)}T00:00:00Z`), description: 'x', sourceType: 'manual', sourceKey: randomUUID(), lines: { create: [{ position: 0, accountId: accs[0]!.id, debit: 5n }, { position: 1, accountId: accs[1]!.id, credit: 5n }] } },
        });
      }),
    ).rejects.toThrow(/PERIOD_CLOSED/);
    // an automatic posting for an event in the closed period lands on the first open day, keeping its date
    const out = await db.tenant({ tenantId: s.o.tenantId }, (tx) =>
      app.get(Journals).post(tx, s.o.tenantId, { date: day(-5), description: 'Event lama', sourceType: 'manual', sourceKey: randomUUID(), shiftIfClosed: true, lines: [{ account: 'CASH', amount: 7 }, { account: 'OTHER_INCOME', amount: -7 }] }),
    );
    expect(out).toMatchObject({ date: today() });
    const det = (await s.o.c.get(`/finance/journals/${out!.id}`)).body;
    expect(det).toMatchObject({ date: today(), originalDate: day(-5) });
  });

  it('posting is exactly once, also when posters run in parallel', async () => {
    const s = await shop();
    await s.o.c.post('/inventory/receipts', { clientRef: randomUUID(), locationId: s.loc, payment: 'cash', lines: [{ itemId: s.beans, qty: 2, unit: 'pack', unitPrice: 250_000 }, { itemId: s.milk, qty: 5, unit: 'kotak', unitPrice: 22_000 }] });
    const orders = [];
    for (let i = 0; i < 6; i++) orders.push(await sell(s, 1 + (i % 2)));
    const poster = app.get(FinancePoster);
    await Promise.all([poster.drain(s.o.tenantId), poster.drain(s.o.tenantId), poster.drain(s.o.tenantId, { wait: false }), poster.tick()]);
    const j = (await s.o.c.get('/finance/journals?pageSize=200')).body;
    expect(j.posting).toMatchObject({ pending: 0, failing: 0 });
    expect(j.items.filter((x: any) => x.sourceType === 'order')).toHaveLength(6);
    expect(j.items.filter((x: any) => x.sourceType === 'stock' && x.description.startsWith('HPP'))).toHaveLength(6);
    const bs = (await s.o.c.get(`/finance/reports/balance-sheet?asOf=${today()}`)).body;
    expect(bs.checks.every((c: any) => c.ok)).toBe(true);
  });
});

describe('payables', () => {
  it('returns credit the bill at the agreed price; stock leaves at average cost; overpayment is refused', async () => {
    const s = await shop();
    const po = await createPo(s, [{ itemId: s.beans, qty: 4, unit: 'pack', unitPrice: 260_000 }]);
    await s.o.c.post(`/purchasing/orders/${po.id}/receipts`, { clientRef: randomUUID(), payment: 'payable', lines: [{ poLineId: po.lines[0].id, qty: 4 }] });
    const bill = (await s.o.c.get('/purchasing/bills?status=open')).body.items[0];
    expect(bill).toMatchObject({ total: 1_040_000, open: 1_040_000, dueOn: day(14), overdue: false });

    const ret = await s.o.c.post('/purchasing/returns', { clientRef: randomUUID(), supplierId: s.supplier, locationId: s.loc, settlement: 'credit', reason: 'Kemasan bocor', lines: [{ itemId: s.beans, qty: 1, unit: 'pack', unitPrice: 270_000 }] });
    expect(ret.status, JSON.stringify(ret.body)).toBe(201);
    expect(ret.body).toMatchObject({ total: 270_000, stockValue: 260_000 });
    expect(await stockQty(s, s.beans)).toBe(3000);
    const tooMuch = await s.o.c.post('/purchasing/returns', { clientRef: randomUUID(), supplierId: s.supplier, locationId: s.loc, settlement: 'cash', reason: 'Lagi', lines: [{ itemId: s.beans, qty: 5, unit: 'pack', unitPrice: 1 }] });
    expect(tooMuch.body.error.code).toBe('RETURN_EXCEEDS_STOCK');

    const b1 = (await s.o.c.get(`/purchasing/bills/${bill.id}`)).body;
    expect(b1).toMatchObject({ credited: 270_000, open: 770_000, status: 'partially_paid' });
    expect(b1.returns).toHaveLength(1);
    const over = await s.o.c.post(`/purchasing/bills/${bill.id}/payments`, { clientRef: randomUUID(), amount: 770_001, accountId: s.acc('BANK'), paidOn: today() });
    expect(over.body.error.code).toBe('PAYMENT_EXCEEDS_BILL');
    const pay = await s.o.c.post(`/purchasing/bills/${bill.id}/payments`, { clientRef: randomUUID(), amount: 770_000, accountId: s.acc('BANK'), paidOn: today() });
    expect(pay.body.bill).toMatchObject({ status: 'paid', open: 0 });

    const bs = (await s.o.c.get(`/finance/reports/balance-sheet?asOf=${today()}`)).body;
    expect(bs.checks.every((c: any) => c.ok)).toBe(true);
    const pl = (await s.o.c.get(`/finance/reports/profit-loss?from=${today()}&to=${today()}`)).body;
    // returned at 270.000 what was carried at 260.000: a 10.000 gain on purchase price variance
    expect(pl.sections.find((x: any) => x.key === 'cogs').accounts.find((a: any) => a.systemKey === 'PURCHASE_VARIANCE').amount).toBe(-10_000);
    await allJournalsBalance(s);
    const aging = (await s.o.c.get('/purchasing/aging')).body;
    expect(aging.total).toBe(0);
  });

  it('a credit expense opens a bill; voiding reverses it; gateway settlement books the fee', async () => {
    const s = await shop();
    const e = await s.o.c.post('/finance/expenses', { clientRef: randomUUID(), outletId: s.outlet, accountId: s.acc('6-1600'), spentOn: today(), amount: 450_000, description: 'Servis mesin espresso', payment: 'payable', supplierId: s.supplier });
    expect(e.status, JSON.stringify(e.body)).toBe(201);
    const bills = (await s.o.c.get('/purchasing/bills?status=open')).body.items;
    expect(bills).toHaveLength(1);
    expect(bills[0]).toMatchObject({ sourceType: 'expense', total: 450_000, dueOn: day(14) });
    const v = await s.o.c.post(`/finance/expenses/${e.body.id}/void`, { reason: 'Dobel input' });
    expect(v.status, JSON.stringify(v.body)).toBe(200);
    expect((await s.o.c.get('/purchasing/bills?status=open')).body.items).toHaveLength(0);
    const list = (await s.o.c.get(`/finance/expenses?from=${today()}&to=${today()}`)).body;
    expect(list.total).toBe(0);
    expect(list.items[0].voided).toMatchObject({ reason: 'Dobel input' });

    const t = await s.o.c.post('/finance/transfers', { clientRef: randomUUID(), fromAccountId: s.acc('GATEWAY'), toAccountId: s.acc('BANK'), amount: 1_000_000, fee: 7_000, date: today(), note: 'Settlement QRIS' });
    expect(t.status, JSON.stringify(t.body)).toBe(201);
    const pl = (await s.o.c.get(`/finance/reports/profit-loss?from=${today()}&to=${today()}`)).body;
    expect(pl.sections.find((x: any) => x.key === 'expense').total).toBe(7_000);
    const cf = (await s.o.c.get(`/finance/reports/cash-flow?from=${today()}&to=${today()}`)).body;
    expect(cf.lines.map((l: any) => [l.key, l.net])).toEqual([['fees', -7_000]]); // the rest moved between our own accounts
    await allJournalsBalance(s);
  });

  it('another business cannot see bills, journals or suppliers', async () => {
    const a = await shop();
    const b = await registerOwner(app);
    const po = await createPo(a, [{ itemId: a.beans, qty: 1, unit: 'pack', unitPrice: 250_000 }]);
    await a.o.c.post(`/purchasing/orders/${po.id}/receipts`, { clientRef: randomUUID(), payment: 'payable', lines: [{ poLineId: po.lines[0].id, qty: 1 }] });
    const bill = (await a.o.c.get('/purchasing/bills')).body.items[0];
    const jr = (await a.o.c.get('/finance/journals')).body.items[0];
    expect((await b.c.get(`/purchasing/bills/${bill.id}`)).status).toBe(404);
    expect((await b.c.get(`/finance/journals/${jr.id}`)).status).toBe(404);
    expect((await b.c.get(`/purchasing/suppliers/${a.supplier}`)).status).toBe(404);
    expect((await b.c.get(`/purchasing/orders/${po.id}`)).status).toBe(404);
    expect((await b.c.get('/finance/journals')).body.items).toHaveLength(0);
    expect((await b.c.post(`/purchasing/bills/${bill.id}/payments`, { clientRef: randomUUID(), amount: 1, accountId: a.acc('BANK'), paidOn: today() })).status).toBe(404);
  });
});
