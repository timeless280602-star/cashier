/**
 * Phase 7 acceptance: the dashboard's numbers equal an independent reconciliation query over the seeded orders and
 * refunds, and equal the journal; every breakdown adds up to the same totals; CSV, Excel and PDF exports follow the
 * filter. Also: outlet scope, permissions, menu engineering and the forecast.
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { strFromU8, unzipSync } from 'fflate';
import { Client as Pg } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { INSIGHT_DIMENSIONS } from '@tenant-os/contracts';
import {
  addDays,
  clockAt,
  localDate,
  pct,
  priceOrder,
  resolveSelection,
  splitRefund,
  type PromoRule,
} from '@tenant-os/domain';
import { toCsv } from '../src/modules/insight/export';
import { Client, createApp, inviteAndAccept, registerOwner, setPlan } from './helpers';
import { TEST_DB, TEST_ENV } from './env';

let app: INestApplication;
let pg: Pg;
beforeAll(async () => {
  app = await createApp();
  pg = new Pg({ connectionString: TEST_ENV.TEST_DATABASE_ADMIN_URL!.replace(/\/[^/]+$/, `/${TEST_DB}`) });
  await pg.connect();
});
afterAll(async () => {
  await pg.end();
  await app.close();
});

const PIN = '246810';
const TZ = 'Asia/Jakarta';
type Sold = { id: string; net: number; total: number; service: number; tax: number };

/** Two outlets, Kopi (latte with a recipe, so it has a cost) and Pastry (croissant without one), a 10% coffee promotion. */
async function shop() {
  const o = await registerOwner(app, { outlet: 'Kemang' });
  await setPlan(app, o.tenantId, 'growth');
  const kemang = o.me.tenant.outlets[0].id as string;
  const sen = await o.c.post('/outlets', { name: 'Senopati', code: 'SNP' });
  expect(sen.status, JSON.stringify(sen.body)).toBe(201);
  const senopati = sen.body.id as string;

  const kopi = (await o.c.post('/catalog/categories', { name: 'Kopi' })).body.id as string;
  const pastry = (await o.c.post('/catalog/categories', { name: 'Pastry' })).body.id as string;
  const product = async (name: string, sku: string, basePrice: number, categoryId: string) => {
    const r = await o.c.post('/catalog/products', { name, sku, basePrice, categoryId });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.id as string;
  };
  const latte = await product('Caffe Latte', 'KP-LAT', 30_000, kopi);
  const croissant = await product('Croissant', 'PS-CRO', 25_000, pastry);
  const beans = await o.c.post('/inventory/items', { name: 'Biji kopi', sku: 'KOPI', baseUnit: 'g' });
  expect(beans.status, JSON.stringify(beans.body)).toBe(201);
  expect(
    (await o.c.put(`/recipes/products/${latte}`, { lines: [{ itemId: beans.body.id, qty: 18 }] })).status,
  ).toBe(200);
  const locations = (await o.c.get('/inventory/locations')).body as { id: string; outletId: string }[];
  for (const outlet of [kemang, senopati]) {
    const loc = locations.find((l) => l.outletId === outlet);
    expect(loc, `stock location of ${outlet}`).toBeTruthy();
    const r = await o.c.post('/inventory/receipts', {
      clientRef: randomUUID(),
      locationId: loc!.id,
      lines: [{ itemId: beans.body.id, qty: 2000, unitPrice: 250 }],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  }
  const promo = await o.c.post('/promotions', {
    name: 'Kopi 10%',
    kind: 'item_percent',
    value: 10,
    categoryIds: [kopi],
  });
  expect(promo.status, JSON.stringify(promo.body)).toBe(201);
  expect((await o.c.put('/loyalty/settings', { enabled: true, earnPer: 10_000 })).status).toBe(200);

  const cashier = await inviteAndAccept(app, o.c, 'cashier', { outletIds: [kemang, senopati] });
  expect((await cashier.c.post('/auth/pin', { pin: PIN })).status).toBe(200);
  const till = async (outletId: string) => {
    const d = await o.c.post('/devices', { name: 'Kasir', type: 'pos', outletId });
    const pos = new Client(app);
    expect((await pos.post('/pos/activate', { code: d.body.activationCode })).status).toBe(200);
    expect((await pos.post('/pos/pin-login', { membershipId: cashier.membershipId, pin: PIN })).status).toBe(
      200,
    );
    return pos;
  };
  const pos: Record<string, Client> = { [kemang]: await till(kemang), [senopati]: await till(senopati) };
  return { o, kemang, senopati, latte, croissant, kopi, pastry, pos, cashier };
}
type Shop = Awaited<ReturnType<typeof shop>>;

/** What the till does: price with the shared engine (promotions included), submit, pay the exact total in cash. */
async function sell(
  s: Shop,
  outletId: string,
  cart: { productId: string; qty: number }[],
  opts: { type?: 'dine_in' | 'takeaway'; customerId?: string } = {},
): Promise<Sold> {
  const pos = s.pos[outletId]!;
  const menu = (await pos.get('/pos/menu')).body;
  const type = opts.type ?? 'takeaway';
  const member = opts.customerId ? (await pos.get(`/pos/customers/${opts.customerId}`)).body : null;
  const lines = cart.map((l) => {
    const p = menu.products.find((x: any) => x.id === l.productId);
    return {
      unitPrice: resolveSelection(p.price, p.groups, []).unitPrice,
      qty: l.qty,
      meta: { productId: p.id, categoryId: p.categoryId },
    };
  });
  const expected = priceOrder(
    {
      type,
      lines: lines.map((l) => ({ unitPrice: l.unitPrice, qty: l.qty })),
      promo: {
        rules: menu.promotions as PromoRule[],
        ctx: {
          outletId,
          channel: 'pos',
          type,
          clock: clockAt(new Date(), menu.outlet.timezone),
          member: member ? { tierId: member.tier?.id ?? null } : null,
          voucherPromoId: null,
        },
        lines: lines.map((l) => l.meta),
        reward: null,
      },
    },
    menu.settings,
  ).total;
  const r = await pos.post('/orders', {
    clientRef: randomUUID(),
    outletId,
    type,
    lines: cart.map((l) => ({ ...l, optionIds: [] })),
    expectedTotal: expected,
    ...(opts.customerId ? { customerId: opts.customerId } : {}),
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const pay = await pos.agent
    .post(`/api/v1/orders/${r.body.id}/payments`)
    .set('Origin', TEST_ENV.WEB_ORIGIN)
    .set('Idempotency-Key', randomUUID())
    .send({ method: 'cash', amount: r.body.total });
  expect(pay.status, JSON.stringify(pay.body)).toBe(201);
  return r.body;
}

/** The reconciliation query: written here from the tables, independent of the insight service. */
async function reconcile(tenantId: string, from: string, to: string, outletId?: string, extra = '') {
  const outlet = outletId ? `AND o.outlet_id = '${outletId}'` : '';
  const paid = `o.payment_status IN ('paid', 'partially_refunded', 'refunded')`;
  const [o] = (
    await pg.query(
      `SELECT count(*)::int AS orders, coalesce(sum(gross), 0)::bigint AS gross, coalesce(sum(item_discount + promo_discount + order_discount), 0)::bigint AS discounts,
              coalesce(sum(net), 0)::bigint AS net
       FROM orders o WHERE o.tenant_id = $1 AND ${paid} AND o.business_date BETWEEN $2 AND $3 ${outlet} ${extra}`,
      [tenantId, from, to],
    )
  ).rows;
  const [items] = (
    await pg.query(
      `SELECT coalesce(sum(i.qty), 0)::bigint AS qty FROM order_items i JOIN orders o ON o.id = i.order_id
       WHERE o.tenant_id = $1 AND ${paid} AND o.business_date BETWEEN $2 AND $3 ${outlet} ${extra}`,
      [tenantId, from, to],
    )
  ).rows;
  const refunds = (
    await pg.query(
      `SELECT r.amount, o.net, o.service, o.tax, o.total FROM refunds r JOIN orders o ON o.id = r.order_id
       WHERE o.tenant_id = $1 AND (r.created_at AT TIME ZONE '${TZ}')::date BETWEEN $2 AND $3 ${outlet} ${extra}`,
      [tenantId, from, to],
    )
  ).rows;
  const refundNet = refunds.reduce(
    (s, r) =>
      s +
      splitRefund(
        { net: Number(r.net), service: Number(r.service), tax: Number(r.tax), total: Number(r.total) },
        Number(r.amount),
      ).net,
    0,
  );
  const [j] = (
    await pg.query(
      `SELECT coalesce(sum(l.credit - l.debit) FILTER (WHERE a.system_key IN ('SALES', 'DISCOUNT', 'RETURNS')), 0)::bigint AS sales_net,
              coalesce(sum(l.debit - l.credit) FILTER (WHERE a.type = 'cogs'), 0)::bigint AS cogs
       FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id
       WHERE e.tenant_id = $1 AND e.entry_date BETWEEN $2 AND $3 ${outletId ? `AND l.outlet_id = '${outletId}'` : ''}`,
      [tenantId, from, to],
    )
  ).rows;
  return {
    orders: o.orders as number,
    gross: Number(o.gross),
    discounts: Number(o.discounts),
    sales: Number(o.net),
    itemsSold: Number(items.qty),
    refunds: refundNet,
    netSales: Number(o.net) - refundNet,
    journalSalesNet: Number(j.sales_net),
    cogs: Number(j.cogs),
  };
}

const q = (p: Record<string, string | number | undefined>) =>
  Object.entries(p)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
    .join('&');

/** A PDF's document-information string (pdfkit writes it as an indirect UTF-16BE literal). */
function pdfInfo(buf: Buffer, key: string) {
  const s = buf.toString('latin1');
  const ref = s.match(new RegExp(`/${key} (\\d+) 0 R`));
  const body = ref
    ? s.slice(
        s.indexOf(`\n${ref[1]} 0 obj\n(`) + `\n${ref[1]} 0 obj\n(`.length,
        s.indexOf(')\nendobj', s.indexOf(`\n${ref[1]} 0 obj\n(`)),
      )
    : null;
  if (body === null) return null;
  const raw = Buffer.from(body.replace(/\\([()\\])/g, '$1'), 'latin1');
  if (raw[0] === 0xfe && raw[1] === 0xff) return Buffer.from(raw.subarray(2)).swap16().toString('utf16le');
  return raw.toString('latin1');
}

const binary = (res: any, cb: (e: Error | null, b: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
};

describe('Phase 7 acceptance', () => {
  let s: Shop;
  let today: string;
  let from: string;
  const sold: Record<string, Sold> = {};
  let refundAmount = 0;

  beforeAll(async () => {
    s = await shop();
    today = localDate(new Date(), TZ);
    from = addDays(today, -29);
    const m = await s.pos[s.kemang]!.post('/pos/customers', {
      name: 'Rina Kusuma',
      phone: `0812${String(Date.now()).slice(-8)}`,
      consentMembership: true,
      marketingOptIn: false,
    });
    expect(m.status, JSON.stringify(m.body)).toBe(201);

    sold.a1 = await sell(s, s.kemang, [{ productId: s.latte, qty: 2 }], { type: 'dine_in' });
    sold.a2 = await sell(
      s,
      s.kemang,
      [
        { productId: s.latte, qty: 1 },
        { productId: s.croissant, qty: 1 },
      ],
      { customerId: m.body.id },
    );
    sold.a3 = await sell(s, s.kemang, [{ productId: s.croissant, qty: 2 }]);
    sold.a4 = await sell(s, s.kemang, [{ productId: s.croissant, qty: 1 }], { type: 'dine_in' });
    sold.b1 = await sell(s, s.senopati, [{ productId: s.latte, qty: 1 }]);
    sold.b2 = await sell(s, s.senopati, [{ productId: s.croissant, qty: 3 }], { type: 'dine_in' });

    // a3 happened a week ago: move it before anything posts its journal (the poster reads the date when it posts)
    await pg.query(
      `UPDATE orders SET business_date = $2::date, created_at = created_at - interval '7 days', completed_at = completed_at - interval '7 days' WHERE id = $1`,
      [sold.a3.id, addDays(today, -7)],
    );
    await pg.query(`UPDATE payments SET created_at = created_at - interval '7 days' WHERE order_id = $1`, [
      sold.a3.id,
    ]);

    // part of a4 is refunded today from the back office
    refundAmount = 10_000;
    const r = await s.o.c.agent
      .post(`/api/v1/orders/${sold.a4.id}/refunds`)
      .set('Origin', TEST_ENV.WEB_ORIGIN)
      .set('Idempotency-Key', randomUUID())
      .send({ amount: refundAmount, reason: 'Croissant gosong' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  });

  it('overview KPIs equal the reconciliation query, the till totals, and the journal', async () => {
    const ov = await s.o.c.get(`/insight/overview?${q({ from, to: today })}`);
    expect(ov.status, JSON.stringify(ov.body)).toBe(200);
    const sql = await reconcile(s.o.tenantId, from, today);
    const refundNet = splitRefund(sold.a4!, refundAmount).net;
    const tillNet = Object.values(sold).reduce((x, o) => x + o.net, 0) - refundNet;

    expect(sql.orders).toBe(6);
    expect(ov.body.kpis).toMatchObject({
      orders: sql.orders,
      itemsSold: sql.itemsSold,
      gross: sql.gross,
      discounts: sql.discounts,
      sales: sql.sales,
      refunds: sql.refunds,
      refundOrders: 1,
      netSales: sql.netSales,
      memberOrders: 1,
      members: 1,
      aov: Math.round(sql.sales / sql.orders),
    });
    expect(sql.discounts).toBe(Math.round(30_000 * 4 * 0.1)); // 4 lattes at 10% off
    expect(ov.body.kpis.netSales).toBe(tillNet);
    expect(ov.body.reconciliation).toEqual({
      orders: tillNet,
      journal: tillNet,
      diff: 0,
      matches: true,
      pending: 0,
      failing: 0,
    });
    expect(sql.journalSalesNet).toBe(tillNet);
    // food cost: 4 lattes × 18 g × Rp250 = Rp18.000 of beans, from the journal
    expect(sql.cogs).toBe(18_000);
    expect(ov.body.finance).toMatchObject({
      foodCostPct: pct(sql.cogs, sql.journalSalesNet),
      companyLines: true,
    });
    // croissants have no recipe: the dashboard says their sales carry no cost, instead of a silently better margin
    expect(ov.body.finance.costGap).toMatchObject({ products: 1, names: ['Croissant'] });
    expect(ov.body.finance.costGap.sales).toBeGreaterThan(0);
    expect(ov.body.highlights.map((h: any) => h.title)).toContain('HPP belum lengkap: 1 menu tanpa resep');
    expect(ov.body.series.unit).toBe('day');
    expect(ov.body.series.points).toHaveLength(30);
    expect(ov.body.series.points.reduce((x: number, d: any) => x + d.netSales, 0)).toBe(tillNet);
    expect(ov.body.hours.reduce((x: number, c: any) => x + c.orders, 0)).toBe(6);
  });

  it('a 7-day window leaves the week-old order to the previous period; both still reconcile', async () => {
    const f7 = addDays(today, -6);
    const ov = (await s.o.c.get(`/insight/overview?${q({ from: f7, to: today })}`)).body;
    expect(ov.previous).toEqual({ from: addDays(today, -13), to: addDays(today, -7) });
    expect(ov.kpis.orders).toBe(5);
    expect(ov.previousKpis).toMatchObject({ orders: 1, sales: sold.a3!.net, netSales: sold.a3!.net });
    expect(ov.reconciliation.matches).toBe(true);
    const sql = await reconcile(s.o.tenantId, f7, today);
    expect(ov.kpis).toMatchObject({ orders: sql.orders, sales: sql.sales, netSales: sql.netSales });
    const before = await reconcile(s.o.tenantId, addDays(today, -13), addDays(today, -7));
    expect(before.journalSalesNet).toBe(sold.a3!.net);
  });

  it('every breakdown adds up to the same totals', async () => {
    const k = (await s.o.c.get(`/insight/overview?${q({ from, to: today })}`)).body.kpis;
    for (const by of INSIGHT_DIMENSIONS) {
      const r = await s.o.c.get(`/insight/breakdown?${q({ from, to: today, by })}`);
      expect(r.status, `${by} ${JSON.stringify(r.body)}`).toBe(200);
      const rows = r.body.rows as any[];
      const sum = (key: string) => rows.reduce((x, row) => x + (row[key] ?? 0), 0);
      if (by === 'payment') {
        // money received, refunds paid out, by method
        expect(sum('sales'), by).toBe(Object.values(sold).reduce((x, o) => x + o.total, 0));
        expect(sum('refunds'), by).toBe(refundAmount);
      } else {
        expect(sum('sales'), by).toBe(k.sales);
        expect(r.body.totals.sales, by).toBe(k.sales);
      }
      if (by === 'product' || by === 'category') expect(sum('qty'), by).toBe(k.itemsSold);
      else if (by !== 'payment') expect(sum('orders'), by).toBe(k.orders);
      if (rows.some((row) => row.netSales !== null) && by !== 'payment')
        expect(sum('netSales'), by).toBe(k.netSales);
    }
    const outlets = (await s.o.c.get(`/insight/breakdown?${q({ from, to: today, by: 'outlet' })}`)).body
      .rows as any[];
    expect(outlets.map((r) => r.label).sort()).toEqual(['Kemang', 'Senopati']);
    const products = (await s.o.c.get(`/insight/breakdown?${q({ from, to: today, by: 'product' })}`)).body
      .rows as any[];
    const latte = products.find((p) => p.key === s.latte);
    expect(latte).toMatchObject({ qty: 4, cost: 18_000, costCoverage: 1, margin: latte.sales - 18_000 });
    expect(products.find((p) => p.key === s.croissant)).toMatchObject({ qty: 7, cost: null });
  });

  it('the outlet filter narrows to one outlet and still reconciles with that outlet’s journal lines', async () => {
    const ov = (await s.o.c.get(`/insight/overview?${q({ from, to: today, outletId: s.senopati })}`)).body;
    const sql = await reconcile(s.o.tenantId, from, today, s.senopati);
    expect(ov.kpis).toMatchObject({ orders: 2, sales: sql.sales, netSales: sql.netSales, gross: sql.gross });
    expect(ov.kpis.netSales).toBe(sold.b1!.net + sold.b2!.net);
    expect(ov.reconciliation).toMatchObject({ matches: true, journal: sql.journalSalesNet });
    expect(ov.finance.companyLines).toBe(false);

    const all = (await s.o.c.get(`/insight/outlets?${q({ from, to: today })}`)).body;
    expect(all.rows).toHaveLength(2);
    const total = (await reconcile(s.o.tenantId, from, today)).netSales;
    expect(all.rows.reduce((x: number, r: any) => x + r.kpis.netSales, 0)).toBe(total);
  });

  it('a filter beyond period and outlet narrows the numbers and drops the journal comparison', async () => {
    const t = (await s.o.c.get(`/insight/overview?${q({ from, to: today, type: 'takeaway' })}`)).body;
    const sql = await reconcile(s.o.tenantId, from, today, undefined, `AND o.type = 'takeaway'`);
    expect(t.kpis).toMatchObject({ orders: sql.orders, sales: sql.sales, netSales: sql.netSales });
    expect(t.kpis.orders).toBe(3);
    expect(t).toMatchObject({ filtered: true, reconciliation: null, finance: null });

    const m = (await s.o.c.get(`/insight/overview?${q({ from, to: today, segment: 'member' })}`)).body;
    expect(m.kpis).toMatchObject({ orders: 1, sales: sold.a2!.net });
    const e = (
      await s.o.c.get(`/insight/overview?${q({ from, to: today, employeeId: s.cashier.me.user.id })}`)
    ).body;
    expect(e.kpis.orders).toBe(6);
    expect((await s.o.c.get(`/insight/overview?${q({ from, to: today, segment: 'vip' })}`)).status).toBe(400);
    expect((await s.o.c.get(`/insight/overview?${q({ from: today, to: from })}`)).status).toBe(400);
  });

  it('outlet scope: a manager of one outlet sees only it; the cashier sees nothing', async () => {
    const mgr = await inviteAndAccept(app, s.o.c, 'outlet_manager', { outletIds: [s.kemang] });
    const ov = await mgr.c.get(`/insight/overview?${q({ from, to: today })}`);
    expect(ov.status, JSON.stringify(ov.body)).toBe(200);
    const sql = await reconcile(s.o.tenantId, from, today, s.kemang);
    expect(ov.body.kpis).toMatchObject({ orders: 4, netSales: sql.netSales });
    expect(
      (await mgr.c.get(`/insight/overview?${q({ from, to: today, outletId: s.senopati })}`)).status,
    ).toBe(403);
    expect(
      (
        await mgr.c.get(
          `/insight/export?${q({ report: 'overview', format: 'csv', from, to: today, outletId: s.senopati })}`,
        )
      ).status,
    ).toBe(403);
    const opts = (await mgr.c.get('/insight/options')).body;
    expect(opts.outlets.map((o: any) => o.name)).toEqual(['Kemang']);
    const outlets = (await mgr.c.get(`/insight/breakdown?${q({ from, to: today, by: 'outlet' })}`)).body
      .rows as any[];
    expect(outlets.map((r) => r.label)).toEqual(['Kemang']);

    expect((await s.cashier.c.get(`/insight/overview?${q({ from, to: today })}`)).status).toBe(403);
    expect(
      (await s.cashier.c.get(`/insight/export?${q({ report: 'overview', format: 'csv', from, to: today })}`))
        .status,
    ).toBe(403);
  });

  it('menu engineering classifies products that have a cost and lists the rest as without one', async () => {
    const m = (await s.o.c.get(`/insight/menu?${q({ from, to: today })}`)).body;
    const latte = m.items.find((i: any) => i.productId === s.latte);
    const croissant = m.items.find((i: any) => i.productId === s.croissant);
    expect(latte).toMatchObject({ qty: 4, cost: 18_000, hasRecipe: true });
    expect(['star', 'plowhorse', 'puzzle', 'dog']).toContain(latte.class);
    expect(croissant).toMatchObject({ qty: 7, cost: null, class: null, hasRecipe: false });
    expect(m.counts.noCost).toBe(1);
    expect(m.totals.sales).toBe((await reconcile(s.o.tenantId, from, today)).sales);
  });

  it('the forecast uses the same weekday of past weeks and states its assumptions', async () => {
    const f = (await s.o.c.get('/insight/forecast?horizon=7')).body;
    expect(f.today).toBe(today);
    expect(f.historyFrom).toBe(addDays(today, -7));
    expect(f.history.find((h: any) => h.date === addDays(today, -7))).toMatchObject({
      sales: sold.a3!.net,
      orders: 1,
    });
    expect(f.days).toHaveLength(7);
    // today's estimate = the same weekday a week ago (one week of history, no trend yet)
    expect(f.days[0]).toMatchObject({ date: today, value: sold.a3!.net, orders: 1 });
    expect(f.days[1].value).toBe(0);
    expect(f.method.enough).toBe(false);
    expect(f.todaySoFar.orders).toBe(5);
    expect(f.assumptions.join(' ')).toMatch(/libur nasional/);
    expect((await s.o.c.get('/insight/forecast?horizon=90')).status).toBe(400);
  });

  it('CSV, Excel and PDF exports follow the filter and are audit-logged', async () => {
    const filter = { from, to: today, outletId: s.kemang, by: 'product' };
    const json = (await s.o.c.get(`/insight/breakdown?${q(filter)}`)).body;

    const csv = await s.o.c
      .get(`/insight/export?${q({ ...filter, report: 'breakdown', format: 'csv' })}`)
      .buffer(true)
      .parse(binary);
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.headers['content-disposition']).toContain(`penjualan-per-product_${from}_${today}.csv`);
    const lines = (csv.body as Buffer).toString('utf8').replace(/^﻿/, '').trimEnd().split('\r\n');
    const header = lines[0]!.split(',');
    expect(header.slice(0, 3)).toEqual(['Menu', 'Pesanan', 'Porsi']);
    const salesCol = header.indexOf('Penjualan');
    const body = lines.slice(1, -1).map((l) => l.split(','));
    expect(body.map((r) => r[0])).toEqual(json.rows.map((r: any) => r.label));
    expect(body.map((r) => Number(r[salesCol]))).toEqual(json.rows.map((r: any) => r.sales));
    expect(lines.at(-1)!.split(',')[0]).toBe('Total');
    expect(Number(lines.at(-1)!.split(',')[salesCol])).toBe(json.totals.sales);
    // Kemang only: 3 lattes and 4 croissants
    expect(body.map((r) => Number(r[2])).reduce((a, b) => a + b, 0)).toBe(7);

    const xlsx = await s.o.c
      .get(`/insight/export?${q({ ...filter, report: 'breakdown', format: 'xlsx' })}`)
      .buffer(true)
      .parse(binary);
    expect(xlsx.status).toBe(200);
    const files = unzipSync(new Uint8Array(xlsx.body as Buffer));
    expect(Object.keys(files)).toEqual(
      expect.arrayContaining([
        'xl/workbook.xml',
        'xl/worksheets/sheet1.xml',
        'xl/styles.xml',
        '[Content_Types].xml',
      ]),
    );
    const sheet = strFromU8(files['xl/worksheets/sheet1.xml']!);
    for (const r of json.rows) {
      expect(sheet).toContain(r.label);
      expect(sheet).toContain(`<v>${r.sales}</v>`);
    }
    expect(strFromU8(files['docProps/core.xml']!)).toContain('Outlet Kemang');

    const pdf = await s.o.c
      .get(
        `/insight/export?${q({ from, to: today, outletId: s.senopati, report: 'overview', format: 'pdf' })}`,
      )
      .buffer(true)
      .parse(binary);
    expect(pdf.status).toBe(200);
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdfInfo(pdf.body, 'Subject')).toContain('Outlet Senopati');
    expect(pdfInfo(pdf.body, 'Title')).toBe('Ringkasan bisnis');

    // finance statements from Phase 5 export too
    for (const report of ['profit-loss', 'balance-sheet', 'cash-flow']) {
      const r = await s.o.c
        .get(`/insight/export?${q({ from, to: today, asOf: today, report, format: 'pdf' })}`)
        .buffer(true)
        .parse(binary);
      expect(r.status, report).toBe(200);
      expect((r.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    }

    const audit = (await s.o.c.get('/audit-logs?action=report.exported')).body.items as any[];
    expect(audit.length).toBeGreaterThanOrEqual(6);
    expect(audit.map((a) => a.data.filters)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Outlet Kemang'),
        expect.stringContaining('Outlet Senopati'),
      ]),
    );
  });

  it('export needs its own permission', async () => {
    const role = await s.o.c.post('/roles', { name: 'Analis', permissions: ['insight.read'] });
    expect(role.status, JSON.stringify(role.body)).toBe(201);
    const inv = await s.o.c.post('/invitations', {
      email: `analis${Date.now()}@test.dev`,
      roleId: role.body.id,
      allOutlets: true,
      outletIds: [],
    });
    const analyst = new Client(app);
    expect(
      (
        await analyst.post(`/invitations/token/${inv.body.link.split('/invite/')[1]}/accept`, {
          name: 'Analis',
          password: 'kopisusu-12345',
        })
      ).status,
    ).toBe(200);
    expect((await analyst.get(`/insight/overview?${q({ from, to: today })}`)).status).toBe(200);
    expect(
      (await analyst.get(`/insight/export?${q({ from, to: today, report: 'overview', format: 'csv' })}`))
        .status,
    ).toBe(403);
  });
});

describe('export engine', () => {
  it('guards CSV text against formula injection but keeps numbers numeric', () => {
    const out = toCsv({
      filename: 'x',
      title: 'x',
      subtitle: '',
      business: 'B',
      generatedAt: new Date(),
      generatedBy: 'u',
      timezone: TZ,
      sheets: [
        {
          name: 'S',
          columns: [
            { key: 'a', label: 'Nama', kind: 'text' },
            { key: 'b', label: 'Nilai', kind: 'money' },
          ],
          rows: [
            { a: '=HYPERLINK("http://x")', b: -5000 },
            { a: 'Roti, keju', b: 12_000 },
          ],
        },
      ],
    }).toString('utf8');
    expect(out.startsWith('﻿')).toBe(true);
    expect(out).toContain(`"'=HYPERLINK(""http://x"")",-5000`);
    expect(out).toContain('"Roti, keju",12000');
  });
});
