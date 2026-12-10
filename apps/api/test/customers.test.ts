/** Phase 6: members and consent, points and tiers, referrals, promotions, vouchers, reviews, guest payment. */
import { createHmac, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { clockAt, priceOrder, resolveSelection, type PromoRule, type RewardApply } from '@tenant-os/domain';
import { DbService } from '../src/infra/db.service';
import { RedisService } from '../src/infra/redis.service';
import { FinancePoster } from '../src/modules/finance/journal.service';
import { SelfOrderService } from '../src/modules/selforder/selforder.service';
import { Client, createApp, inviteAndAccept, registerOwner } from './helpers';
import { TEST_ENV } from './env';

let app: INestApplication;
beforeAll(async () => {
  app = await createApp();
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  const r = app.get(RedisService).client;
  const keys = await r.keys('rl:so:*');
  if (keys.length) await r.del(...keys);
});

const PIN = '246810';

/** Coffee shop: latte, americano, croissant; loyalty on (1 point per Rp10.000), Silver/Gold tiers; a cashier POS. */
async function shop() {
  const o = await registerOwner(app);
  const outlet = o.me.tenant.outlets[0].id as string;
  const kopi = (await o.c.post('/catalog/categories', { name: 'Kopi' })).body.id as string;
  const pastry = (await o.c.post('/catalog/categories', { name: 'Pastry' })).body.id as string;
  const product = async (name: string, sku: string, basePrice: number, categoryId: string) => {
    const r = await o.c.post('/catalog/products', { name, sku, basePrice, categoryId });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.id as string;
  };
  const ids = {
    latte: await product('Caffe Latte', 'KP-LAT', 30_000, kopi),
    americano: await product('Americano', 'KP-AME', 22_000, kopi),
    croissant: await product('Croissant', 'PS-CRO', 25_000, pastry),
    kopi,
    pastry,
  };
  // takeaway: no service; PBJT 10% stays on
  expect((await o.c.put('/loyalty/settings', { enabled: true, earnPer: 10_000, referralEnabled: true, referrerBonus: 20, refereeBonus: 10 })).status).toBe(200);
  const silver = (await o.c.post('/loyalty/tiers', { name: 'Silver', minSpend: 0 })).body.id as string;
  const gold = (await o.c.post('/loyalty/tiers', { name: 'Gold', minSpend: 200_000, earnMultiplierBp: 15_000 })).body.id as string;

  const cashier = await inviteAndAccept(app, o.c, 'cashier', { outletIds: [outlet] });
  await cashier.c.post('/auth/pin', { pin: PIN });
  const d = await o.c.post('/devices', { name: 'Kasir', type: 'pos', outletId: outlet });
  const pos = new Client(app);
  expect((await pos.post('/pos/activate', { code: d.body.activationCode })).status).toBe(200);
  expect((await pos.post('/pos/pin-login', { membershipId: cashier.membershipId, pin: PIN })).status).toBe(200);
  return { o, outlet, pos, cashier, ids, tiers: { silver, gold } };
}
type Shop = Awaited<ReturnType<typeof shop>>;

/**
 * What the till does: read the menu (with its promotions), add the member, voucher and reward, price locally with
 * the shared engine, then submit. The server prices again and refuses a different total.
 */
async function sell(
  s: Shop,
  cart: { productId: string; qty: number }[],
  extra: { customerId?: string; voucherCode?: string; rewardId?: string; discount?: { type: 'percent' | 'amount'; value: number }; type?: 'takeaway' | 'dine_in' } = {},
) {
  const menu = (await s.pos.get('/pos/menu')).body;
  const type = extra.type ?? 'takeaway';
  let rules: PromoRule[] = menu.promotions;
  let voucherPromoId: string | null = null;
  if (extra.voucherCode) {
    const v = await s.pos.post('/pos/vouchers/check', { code: extra.voucherCode, customerId: extra.customerId ?? null });
    if (v.status === 200) {
      rules = [...rules.filter((r) => r.id !== v.body.rule.id), v.body.rule];
      voucherPromoId = v.body.rule.id;
    }
  }
  const member = extra.customerId ? (await s.pos.get(`/pos/customers/${extra.customerId}`)).body : null;
  const rw = extra.rewardId ? member.rewards.find((r: any) => r.id === extra.rewardId) : null;
  const reward: RewardApply | null = rw ? { id: rw.id, name: rw.name, kind: rw.kind, value: rw.value, productId: rw.productId } : null;
  const lines = cart.map((l) => {
    const p = menu.products.find((x: any) => x.id === l.productId);
    return { unitPrice: resolveSelection(p.price, p.groups, []).unitPrice, qty: l.qty, meta: { productId: p.id, categoryId: p.categoryId } };
  });
  let expected = 0;
  try {
    expected = priceOrder(
      {
        type,
        discount: extra.discount ?? null,
        lines: lines.map((l) => ({ unitPrice: l.unitPrice, qty: l.qty })),
        promo: {
          rules,
          ctx: { outletId: s.outlet, channel: 'pos', type, clock: clockAt(new Date(), menu.outlet.timezone), member: member ? { tierId: member.tier?.id ?? null } : null, voucherPromoId },
          lines: lines.map((l) => l.meta),
          reward,
        },
      },
      menu.settings,
    ).total;
  } catch {
    expected = 0;
  }
  const res = await s.pos.post('/orders', {
    clientRef: randomUUID(),
    type,
    lines: cart.map((l) => ({ ...l, optionIds: [] })),
    expectedTotal: expected,
    ...(extra.customerId ? { customerId: extra.customerId } : {}),
    ...(extra.voucherCode ? { voucherCode: extra.voucherCode } : {}),
    ...(extra.rewardId ? { rewardId: extra.rewardId } : {}),
    ...(extra.discount ? { discount: extra.discount } : {}),
  });
  return { res, expected };
}

const payCash = (c: Client, id: string, amount: number) =>
  c.agent.post(`/api/v1/orders/${id}/payments`).set('Origin', TEST_ENV.WEB_ORIGIN).set('Idempotency-Key', randomUUID()).send({ method: 'cash', amount });

async function member(s: Shop, phone: string, extra: Record<string, unknown> = {}) {
  const r = await s.pos.post('/pos/customers', { name: 'Rina Kusuma', phone, consentMembership: true, marketingOptIn: false, ...extra });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as { id: string; points: number; tier: { id: string; name: string } | null; phone: string };
}

describe('members and consent', () => {
  it('the till registers a member only with consent, sees a masked number, and finds them by any phone form', async () => {
    const s = await shop();
    const no = await s.pos.post('/pos/customers', { name: 'Tanpa Izin', phone: '081211112222', consentMembership: false });
    expect(no.status).toBe(400);
    const m = await member(s, '0812-1111-2222', { marketingOptIn: true });
    expect(m.phone).toBe('0812••••222');
    expect(m.tier?.name).toBe('Silver');
    expect((await s.pos.post('/pos/customers', { name: 'Dobel', phone: '+62 812 1111 2222', consentMembership: true })).body.error.code).toBe('PHONE_TAKEN');
    const found = (await s.pos.get('/pos/customers?q=6281211112222')).body;
    expect(found).toHaveLength(1);
    expect(JSON.stringify(found)).not.toContain('1111-2222');

    // the back office sees the full number and the consent history
    const d = (await s.o.c.get(`/customers/${m.id}`)).body;
    expect(d).toMatchObject({ phone: '0812-1111-2222', source: 'pos', consent: { membership: { granted: true, source: 'pos' }, marketing: { granted: true } } });
    expect((await s.o.c.patch(`/customers/${m.id}`, { marketingOptIn: false })).status).toBe(200);
    const d2 = (await s.o.c.get(`/customers/${m.id}`)).body;
    expect(d2.consent.marketing.granted).toBe(false);
    expect(d2.consent.history).toHaveLength(3);

    // the cashier cannot open the customer list; the auditor can read but not change
    expect((await s.cashier.c.get('/customers')).status).toBe(403);
    const auditor = await inviteAndAccept(app, s.o.c, 'auditor', { allOutlets: true });
    expect((await auditor.c.get('/customers')).body.total).toBe(1);
    expect((await auditor.c.post(`/customers/${m.id}/points`, { points: 10, note: 'coba' })).status).toBe(403);
  });

  it('right to erasure removes personal data for good; numbers stay, points lapse', async () => {
    const s = await shop();
    const m = await member(s, '081233334444');
    const o = (await sell(s, [{ productId: s.ids.latte, qty: 2 }], { customerId: m.id })).res.body;
    expect((await payCash(s.pos, o.id, o.total)).status).toBe(201);
    expect((await s.o.c.post(`/customers/${m.id}/erase`, { reason: 'Permintaan pelanggan via WA' })).status).toBe(201);
    const d = (await s.o.c.get(`/customers/${m.id}`)).body;
    expect(d).toMatchObject({ name: 'Pelanggan dihapus', phone: '', email: null, status: 'erased', points: 0 });
    expect(d.consent).toMatchObject({ membership: { granted: false }, marketing: { granted: false } });
    expect(d.orders).toHaveLength(1);
    const ord = (await s.o.c.get(`/orders/${o.id}`)).body;
    expect(ord.customerName).toBeNull();
    // the number can register again as a new member
    await member(s, '081233334444');
  });
});

describe('points', () => {
  it('earns on payment (× tier), trades points for a reward, cancelling returns them, refunds take back their share', async () => {
    const s = await shop();
    const m = await member(s, '081255556666');
    // Rp66.000 + 10% tax; points on net Rp66.000 → 6
    const a = (await sell(s, [{ productId: s.ids.latte, qty: 1 }, { productId: s.ids.americano, qty: 1 }, { productId: s.ids.croissant, qty: 0 + 1 }], { customerId: m.id })).res;
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    expect(a.body.customer).toMatchObject({ id: m.id, tier: 'Silver' });
    const paid = await payCash(s.pos, a.body.id, a.body.total);
    expect(paid.body.order.loyalty).toMatchObject({ earned: 7 }); // net 77.000
    // a second paid order over Rp200.000 in the year moves the member to Gold (1.5×)
    const b = (await sell(s, [{ productId: s.ids.latte, qty: 5 }], { customerId: m.id })).res.body;
    await payCash(s.pos, b.id, b.total);
    let c = (await s.pos.get(`/pos/customers/${m.id}`)).body;
    expect(c.points).toBe(7 + 15);
    expect(c.tier.name).toBe('Gold');
    const third = (await sell(s, [{ productId: s.ids.americano, qty: 1 }], { customerId: m.id })).res.body;
    expect((await payCash(s.pos, third.id, third.total)).body.order.loyalty.earned).toBe(3); // floor(2.2) × 1.5 = 3
    c = (await s.pos.get(`/pos/customers/${m.id}`)).body;
    expect(c.points).toBe(25);

    // rewards: Rp10.000 off for 20 points, a free croissant for 30
    const off = (await s.o.c.post('/loyalty/rewards', { name: 'Potongan 10rb', kind: 'amount', pointsCost: 20, value: 10_000 })).body.id;
    const free = (await s.o.c.post('/loyalty/rewards', { name: 'Croissant gratis', kind: 'free_item', pointsCost: 30, productId: s.ids.croissant })).body.id;
    expect((await sell(s, [{ productId: s.ids.croissant, qty: 1 }], { customerId: m.id, rewardId: free })).res.body.error.code).toBe('POINTS_INSUFFICIENT');
    const r = await sell(s, [{ productId: s.ids.latte, qty: 1 }], { customerId: m.id, rewardId: off });
    expect(r.res.status, JSON.stringify(r.res.body)).toBe(201);
    expect(r.res.body).toMatchObject({ promoDiscount: 10_000, net: 20_000, total: 22_000 });
    expect(r.res.body.promotions).toEqual([expect.objectContaining({ source: 'reward', name: 'Potongan 10rb (20 poin)', amount: 10_000 })]);
    expect((await s.pos.get(`/pos/customers/${m.id}`)).body.points).toBe(5);
    // the cashier voids it: the points come back
    const v = await s.o.c.post(`/orders/${r.res.body.id}/void`, { reason: 'Salah input' });
    expect(v.status, JSON.stringify(v.body)).toBe(200);
    expect((await s.pos.get(`/pos/customers/${m.id}`)).body.points).toBe(25);

    // refund half of order b (earned 15): 7 points go back; the spend drops with it
    const ref = await s.o.c.agent.post(`/api/v1/orders/${b.id}/refunds`).set('Origin', TEST_ENV.WEB_ORIGIN).set('Idempotency-Key', randomUUID()).send({ amount: Math.round(b.total / 2), reason: 'Tumpah' });
    expect(ref.status, JSON.stringify(ref.body)).toBe(201);
    const d = (await s.o.c.get(`/customers/${m.id}`)).body;
    expect(d.points).toBe(18);
    expect(d.ledger.map((e: any) => e.kind)).toEqual(['clawback', 'redeem_reversal', 'redeem', 'earn', 'earn', 'earn']);
    expect(d.ledger[0]).toMatchObject({ points: -7, balanceAfter: 18 });
  });

  it('the database keeps the ledger honest: no negative balance, no edits, no balance changes outside the ledger', async () => {
    const s = await shop();
    const m = await member(s, '081277778888');
    expect((await s.o.c.post(`/customers/${m.id}/points`, { points: 150, note: 'Saldo awal dari kartu lama' })).body.balance).toBe(150);
    const rw = (await s.o.c.post('/loyalty/rewards', { name: 'Potongan 20rb', kind: 'amount', pointsCost: 100, value: 20_000 })).body.id;
    // two tills trade the same points at once: only one can
    const both = await Promise.all([1, 2].map(() => sell(s, [{ productId: s.ids.latte, qty: 1 }], { customerId: m.id, rewardId: rw })));
    expect(both.map((x) => x.res.status).sort()).toEqual([201, 409]);
    expect((await s.pos.get(`/pos/customers/${m.id}`)).body.points).toBe(50);

    const db = app.get(DbService);
    const t = { tenantId: s.o.tenantId };
    await expect(db.tenant(t, (tx) => tx.$executeRaw`UPDATE loyalty_ledger SET points = 999`)).rejects.toThrow(/APPEND_ONLY|permission denied/);
    await expect(db.tenant(t, (tx) => tx.$executeRaw`DELETE FROM loyalty_ledger`)).rejects.toThrow(/APPEND_ONLY|permission denied/);
    await expect(db.tenant(t, (tx) => tx.$executeRaw`UPDATE customers SET points_balance = 1000000 WHERE id = ${m.id}::uuid`)).rejects.toThrow(/POINTS_LEDGER_ONLY/);
    await expect(
      db.tenant(t, (tx) => tx.loyaltyEntry.create({ data: { tenantId: s.o.tenantId, customerId: m.id, kind: 'adjust', points: -51 } })),
    ).rejects.toThrow(/POINTS_INSUFFICIENT/);
    expect((await s.o.c.post(`/customers/${m.id}/points`, { points: -51, note: 'koreksi' })).status).toBe(400);
  });

  it('a referred member and the friend get their bonus once, on the first paid order', async () => {
    const s = await shop();
    const friend = await member(s, '081211110000');
    const code = (await s.o.c.get(`/customers/${friend.id}`)).body.referralCode as string;
    expect((await s.pos.post('/pos/customers', { name: 'Baru', phone: '081299990000', consentMembership: true, referralCode: 'ZZZZZZ' })).body.error.code).toBe('REFERRAL_NOT_FOUND');
    const fresh = await member(s, '081299990000', { name: 'Baru', referralCode: code.toLowerCase() });
    for (let i = 0; i < 2; i++) {
      const o = (await sell(s, [{ productId: s.ids.americano, qty: 1 }], { customerId: fresh.id })).res.body;
      await payCash(s.pos, o.id, o.total);
    }
    expect((await s.pos.get(`/pos/customers/${fresh.id}`)).body.points).toBe(2 + 2 + 10);
    expect((await s.pos.get(`/pos/customers/${friend.id}`)).body.points).toBe(20);
    expect((await s.o.c.get(`/customers/${friend.id}`)).body.referred).toEqual([expect.objectContaining({ name: 'Baru', status: 'qualified' })]);
  });

  it('points lapse after the configured months without points activity', async () => {
    const s = await shop();
    const m = await member(s, '081244440000');
    await s.o.c.post(`/customers/${m.id}/points`, { points: 40, note: 'Bonus' });
    await s.o.c.put('/loyalty/settings', { expiryMonths: 6 });
    const db = app.get(DbService);
    await db.tenant({ tenantId: s.o.tenantId }, (tx) => tx.$executeRaw`UPDATE customers SET last_points_at = now() - interval '7 months' WHERE id = ${m.id}::uuid`);
    const { LoyaltyService } = await import('../src/modules/customers/loyalty.service');
    expect(await app.get(LoyaltyService).sweep()).toBeGreaterThanOrEqual(1);
    const d = (await s.o.c.get(`/customers/${m.id}`)).body;
    expect(d.points).toBe(0);
    expect(d.ledger[0]).toMatchObject({ kind: 'expire', points: -40 });
  });
});

describe('promotions and vouchers', () => {
  it('automatic promotions follow outlet, time, member tier and stacking; the till and server agree; P&L shows the discount', async () => {
    const s = await shop();
    const today = clockAt(new Date(), 'Asia/Jakarta');
    const hh = (m: number) => `${String(Math.floor(((m + 1440) % 1440) / 60)).padStart(2, '0')}:${String(((m + 1440) % 1440) % 60).padStart(2, '0')}`;
    const p = async (b: object) => {
      const r = await s.o.c.post('/promotions', b);
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      return r.body.id as string;
    };
    await p({ name: 'Happy hour kopi 20%', kind: 'item_percent', value: 20, categoryIds: [s.ids.kopi], timeStart: hh(today.minutes - 60), timeEnd: hh(today.minutes + 60), priority: 1 });
    await p({ name: 'Beli 2 croissant gratis 1', kind: 'buy_x_get_y', value: 100, buyQty: 2, getQty: 1, productIds: [s.ids.croissant], priority: 2 });
    await p({ name: 'Gold 10%', kind: 'order_percent', value: 10, tierIds: [s.tiers.gold], priority: 3 });
    await p({ name: 'Tutup jam', kind: 'order_amount', value: 50_000, timeStart: hh(today.minutes + 120), timeEnd: hh(today.minutes + 180) });

    const r = await sell(s, [{ productId: s.ids.latte, qty: 2 }, { productId: s.ids.croissant, qty: 3 }]);
    expect(r.res.status, JSON.stringify(r.res.body)).toBe(201);
    // latte 60.000 − 20% = 12.000; one croissant free = 25.000 → net 98.000, PBJT 9.800
    expect(r.res.body).toMatchObject({ subtotal: 135_000, promoDiscount: 37_000, net: 98_000, tax: 9_800, total: 107_800 });
    expect(r.res.body.promotions.map((x: any) => [x.name, x.amount])).toEqual([
      ['Happy hour kopi 20%', 12_000],
      ['Beli 2 croissant gratis 1', 25_000],
    ]);
    // a till with stale prices is refused
    const stale = await s.pos.post('/orders', { clientRef: randomUUID(), type: 'takeaway', lines: [{ productId: s.ids.latte, qty: 2, optionIds: [] }], expectedTotal: 66_000 });
    expect(stale.body.error.code).toBe('TOTAL_MISMATCH');

    const paid = await payCash(s.pos, r.res.body.id, r.res.body.total);
    expect(paid.status).toBe(201);
    await app.get(FinancePoster).drain(s.o.tenantId);
    const pl = (await s.o.c.get(`/finance/reports/profit-loss?from=${today.date}&to=${today.date}`)).body;
    const disc = pl.sections.find((x: any) => x.key === 'revenue').accounts.find((a: any) => a.systemKey === 'DISCOUNT');
    expect(Math.abs(disc.amount)).toBe(37_000);
    const st = (await s.o.c.get(`/promotions`)).body.find((x: any) => x.name === 'Beli 2 croissant gratis 1');
    expect(st.last30).toEqual({ orders: 1, discount: 25_000 });
  });

  it('a voucher limited to 100 uses cannot be used a 101st time, even under 130 parallel orders', async () => {
    const s = await shop();
    const promo = (await s.o.c.post('/promotions', { name: 'Voucher 5rb', kind: 'order_amount', value: 5_000, voucherOnly: true })).body.id;
    const v = await s.o.c.post('/vouchers', { promotionId: promo, code: 'NGOPI100', usageLimit: 100 });
    expect(v.status, JSON.stringify(v.body)).toBe(201);
    const menu = (await s.pos.get('/pos/menu')).body;
    expect(menu.promotions.map((x: any) => x.id)).toContain(promo);
    // Americano 22.000 − 5.000 = 17.000 + PBJT 1.700
    const body = () => ({ clientRef: randomUUID(), type: 'takeaway', lines: [{ productId: s.ids.americano, qty: 1, optionIds: [] }], voucherCode: 'ngopi100', expectedTotal: 18_700 });
    const res = await Promise.all(Array.from({ length: 130 }, () => s.pos.post('/orders', body())));
    const ok = res.filter((r) => r.status === 201);
    expect(ok).toHaveLength(100);
    expect(res.filter((r) => r.status === 409).every((r) => r.body.error.code === 'VOUCHER_USED_UP')).toBe(true);
    expect(res.filter((r) => r.status !== 201 && r.status !== 409)).toHaveLength(0);
    const db = app.get(DbService);
    const t = { tenantId: s.o.tenantId };
    const row = await db.tenant(t, (tx) => tx.voucher.findFirstOrThrow({ where: { code: 'NGOPI100' } }));
    expect(row.usedCount).toBe(100);
    expect(await db.tenant(t, (tx) => tx.voucherRedemption.count({ where: { voucherId: row.id, status: 'applied' } }))).toBe(100);
    // the database refuses a 101st use whatever the code does
    await expect(db.tenant(t, (tx) => tx.$executeRaw`UPDATE vouchers SET used_count = 101 WHERE id = ${row.id}::uuid`)).rejects.toThrow(/vouchers_usage_check/);

    // a cancelled order gives its use back, and one more order can use it
    expect((await s.o.c.post(`/orders/${ok[0]!.body.id}/void`, { reason: 'Batal' })).status).toBe(200);
    const again = await s.pos.post('/orders', body());
    expect(again.status, JSON.stringify(again.body)).toBe(201);
    expect((await s.pos.post('/orders', body())).body.error.code).toBe('VOUCHER_USED_UP');
  });

  it('vouchers: per-member limit, minimum spend explained, batches of single-use codes, other businesses cannot use them', async () => {
    const s = await shop();
    const promo = (await s.o.c.post('/promotions', { name: 'Member 15%', kind: 'order_percent', value: 15, voucherOnly: true, minSubtotal: 50_000, maxDiscount: 20_000 })).body.id;
    await s.o.c.post('/vouchers', { promotionId: promo, code: 'SETIA15', perCustomerLimit: 1 });
    const m = await member(s, '081266660000');
    expect((await s.pos.post('/pos/vouchers/check', { code: 'SETIA15' })).body.error.code).toBe('VOUCHER_NEEDS_MEMBER');
    const small = await sell(s, [{ productId: s.ids.americano, qty: 1 }], { customerId: m.id, voucherCode: 'SETIA15' });
    expect(small.res.body.error.code).toBe('VOUCHER_NOT_APPLICABLE');
    expect(small.res.body.error.message).toContain('minimum belanja');
    const big = await sell(s, [{ productId: s.ids.latte, qty: 3 }], { customerId: m.id, voucherCode: 'SETIA15' });
    expect(big.res.status, JSON.stringify(big.res.body)).toBe(201);
    expect(big.res.body.promoDiscount).toBe(13_500);
    expect((await sell(s, [{ productId: s.ids.latte, qty: 3 }], { customerId: m.id, voucherCode: 'SETIA15' })).res.body.error.code).toBe('VOUCHER_CUSTOMER_LIMIT');

    const batch = await s.o.c.post('/vouchers', { promotionId: promo, count: 25, prefix: 'IG' });
    expect(batch.status).toBe(201);
    expect(batch.body.items).toHaveLength(25);
    expect(new Set(batch.body.items.map((x: any) => x.code)).size).toBe(25);
    expect(batch.body.items.every((x: any) => /^IG-[A-Z2-9]{6}$/.test(x.code) && x.usageLimit === 1)).toBe(true);

    const other = await registerOwner(app);
    expect((await other.c.get('/vouchers')).body.total).toBe(0);
    expect((await other.c.get('/promotions')).body).toEqual([]);
    expect((await other.c.get(`/customers/${m.id}`)).status).toBe(404);
  });
});

describe('self-order: QR tokens, members, vouchers, reviews, paying from the phone', () => {
  async function guestShop() {
    const s = await shop();
    await s.o.c.put(`/outlets/${s.outlet}/sales-settings`, { selfOrderEnabled: true, kitchenTrigger: 'on_paid', selfOrderPayOnline: true });
    const area = (await s.o.c.post('/floor/areas', { outletId: s.outlet, name: 'Indoor' })).body.id;
    const t1 = (await s.o.c.post('/floor/tables', { areaId: area, label: 'A1', seats: 2, x: 0, y: 0, w: 2, h: 2 })).body.id;
    const t2 = (await s.o.c.post('/floor/tables', { areaId: area, label: 'A2', seats: 2, x: 3, y: 0, w: 2, h: 2 })).body.id;
    const q1 = (await s.o.c.post('/self-order/points', { outletId: s.outlet, tableId: t1 })).body.url.split('/o/')[1] as string;
    const q2 = (await s.o.c.post('/self-order/points', { outletId: s.outlet, tableId: t2 })).body.url.split('/o/')[1] as string;
    return { ...s, q1, q2 };
  }
  async function guest(token: string, cart: { productId: string; qty: number }[], extra: Record<string, unknown> = {}) {
    const g = new Client(app);
    const menu = (await g.get(`/public/so/${token}`)).body;
    let rules: PromoRule[] = menu.promotions;
    let voucherPromoId: string | null = null;
    if (extra.voucherCode) {
      const v = await g.post(`/public/so/${token}/voucher`, { code: extra.voucherCode });
      if (v.status === 200) {
        rules = [...rules, v.body.rule];
        voucherPromoId = v.body.rule.id;
      }
    }
    const lines = cart.map((l) => ({ ...l, p: menu.products.find((x: any) => x.id === l.productId) }));
    const priced = priceOrder(
      {
        type: 'dine_in',
        lines: lines.map((l) => ({ unitPrice: l.p.price, qty: l.qty })),
        promo: {
          rules,
          ctx: { outletId: '', channel: 'self_order', type: 'dine_in', clock: clockAt(new Date(), menu.timezone), member: null, voucherPromoId },
          lines: lines.map((l) => ({ productId: l.p.id, categoryId: l.p.categoryId })),
        },
      },
      menu.pricing,
    );
    const clientRef = randomUUID();
    const res = await g.post(`/public/so/${token}/orders`, {
      clientRef,
      type: 'dine_in',
      customerName: 'Tamu',
      lines: cart.map((l) => ({ ...l, optionIds: [] })),
      expectedTotal: priced.total,
      ...extra,
    });
    return { res, g, menu, clientRef };
  }

  it('a table QR token cannot read or touch another table’s order through any guest endpoint', async () => {
    const s = await guestShop();
    const a = await guest(s.q1, [{ productId: s.ids.latte, qty: 1 }], { customerName: 'Meja Satu', customerPhone: '081200001111' });
    const b = await guest(s.q2, [{ productId: s.ids.croissant, qty: 2 }], { customerName: 'Meja Dua Rahasia' });
    expect(a.res.status, JSON.stringify(a.res.body)).toBe(201);
    expect(b.res.status).toBe(201);
    const secretsOfB = [b.res.body.code, b.res.body.trackToken, 'Meja Dua Rahasia', 'A2'];
    const fromA = new Client(app);
    const responses = [
      await fromA.get(`/public/so/${s.q1}`),
      await fromA.post(`/public/so/${s.q1}/voucher`, { code: 'XXXX' }),
      await fromA.get(`/public/track/${a.res.body.trackToken}`),
      await fromA.post(`/public/track/${a.res.body.trackToken}/review`, { items: [{ position: 0, rating: 5 }] }),
      await fromA.get(`/public/track/${s.q1}`),
      // replaying table B's order reference from table A is refused, not answered with B's order
      await fromA.post(`/public/so/${s.q1}/orders`, { clientRef: b.clientRef, type: 'dine_in', customerName: 'x', lines: [{ productId: s.ids.latte, qty: 1, optionIds: [] }], expectedTotal: 1 }),
    ];
    for (const r of responses) for (const secret of secretsOfB) expect(JSON.stringify(r.body)).not.toContain(secret);
    expect(responses[5]!.body.error.code).toBe('CLIENT_REF_REUSED');
    // there is no route that reads an order by its code from a table token
    for (const path of [`/public/so/${s.q1}/orders`, `/public/so/${s.q1}/orders/${b.res.body.code}`]) expect((await fromA.get(path)).status).toBe(404);
    // the table token is not a tracking token, and a guessed tracking token is a 404 that counts against the caller
    expect(responses[4]!.status).toBe(404);
    expect((await fromA.get(`/public/track/${'x'.repeat(32)}`)).status).toBe(404);
    // A's order view never shows the phone number typed
    expect(JSON.stringify(responses[2]!.body)).not.toContain('0812');
  });

  it('a guest joins with their number and collects points; member promotions never apply to guests; points come when paid', async () => {
    const s = await guestShop();
    await s.o.c.post('/promotions', { name: 'Member 50%', kind: 'order_percent', value: 50, memberOnly: true });
    const pub = await s.o.c.post('/promotions', { name: 'QR order 10%', kind: 'order_percent', value: 10, channels: ['self_order'] });
    expect(pub.status).toBe(201);
    const existing = await member(s, '081288880000', { name: 'Pemilik Nomor', marketingOptIn: false });
    const g = await guest(s.q1, [{ productId: s.ids.latte, qty: 2 }], { customerPhone: '0812-8888-0000', joinMember: true, marketingOptIn: true, customerName: 'Orang Lain' });
    expect(g.res.status, JSON.stringify(g.res.body)).toBe(201);
    expect(g.menu.promotions.map((x: any) => x.name)).toEqual(['QR order 10%']);
    expect(g.res.body).toMatchObject({ promoDiscount: 6_000, member: { joined: true, pointsEarned: 0 } });
    // the guest could not change the owner's consent or name
    const d = (await s.o.c.get(`/customers/${existing.id}`)).body;
    expect(d).toMatchObject({ name: 'Pemilik Nomor', consent: { marketing: { granted: false } } });
    // a new number becomes a member with the guest's consent
    const n = await guest(s.q2, [{ productId: s.ids.americano, qty: 1 }], { customerPhone: '081277770000', joinMember: true, marketingOptIn: true, customerName: 'Dewi' });
    expect(n.res.status).toBe(201);
    const list = (await s.o.c.get('/customers?q=081277770000')).body.items;
    expect(list[0]).toMatchObject({ name: 'Dewi', source: 'self_order', marketingOptIn: true, points: 0 });

    // the cashier takes cash: points arrive
    const found = (await s.pos.get(`/pos/orders/by-code/${g.res.body.code}`)).body;
    await payCash(s.pos, found.id, found.total);
    const track = (await g.g.get(`/public/track/${g.res.body.trackToken}`)).body;
    expect(track.member.pointsEarned).toBe(5); // net 54.000
  });

  it('a guest uses a public voucher; member vouchers are kept for the till; wrong guesses get blocked', async () => {
    const s = await guestShop();
    const pub = (await s.o.c.post('/promotions', { name: 'Kode IG', kind: 'order_amount', value: 7_000, voucherOnly: true })).body.id;
    const mem = (await s.o.c.post('/promotions', { name: 'Kode member', kind: 'order_amount', value: 9_000, voucherOnly: true, memberOnly: true })).body.id;
    await s.o.c.post('/vouchers', { promotionId: pub, code: 'IGKOPI' });
    await s.o.c.post('/vouchers', { promotionId: mem, code: 'MEMBERKOPI' });
    const g = await guest(s.q1, [{ productId: s.ids.latte, qty: 1 }], { voucherCode: 'igkopi' });
    expect(g.res.status, JSON.stringify(g.res.body)).toBe(201);
    expect(g.res.body.promotions).toEqual([{ name: 'Kode IG (IGKOPI)', amount: 7_000 }]);
    const c = new Client(app);
    expect((await c.post(`/public/so/${s.q1}/voucher`, { code: 'MEMBERKOPI' })).body.error.code).toBe('VOUCHER_MEMBER_ONLY');
    const codes = [];
    for (let i = 0; i < 12; i++) codes.push((await c.post(`/public/so/${s.q1}/voucher`, { code: `TEBAK${i}` })).status);
    expect(codes).toContain(429);
  });

  it('reviews open once the order is paid and made, once per order; the owner can hide one with a reason', async () => {
    const s = await guestShop();
    const g = await guest(s.q1, [{ productId: s.ids.latte, qty: 1 }, { productId: s.ids.croissant, qty: 1 }]);
    const token = g.res.body.trackToken as string;
    expect(g.res.body.review).toMatchObject({ open: false, reason: 'Ulasan dibuka setelah pesanan lunas' });
    expect((await g.g.post(`/public/track/${token}/review`, { items: [{ position: 0, rating: 5 }] })).body.error.code).toBe('REVIEW_CLOSED');
    const found = (await s.pos.get(`/pos/orders/by-code/${g.res.body.code}`)).body;
    await payCash(s.pos, found.id, found.total);
    expect((await s.pos.patch(`/orders/${found.id}/fulfillment`, { status: 'preparing' })).status).toBe(200);
    const ready = await s.pos.patch(`/orders/${found.id}/fulfillment`, { status: 'ready' });
    expect(ready.status, JSON.stringify(ready.body)).toBe(200);
    const r = await g.g.post(`/public/track/${token}/review`, { overall: { rating: 4, comment: 'Enak, agak lama' }, items: [{ position: 0, rating: 5, comment: 'Latte mantap' }, { position: 1, rating: 2, comment: 'Kurang hangat' }] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.review).toMatchObject({ open: false, submitted: true, overall: { rating: 4 } });
    expect((await g.g.post(`/public/track/${token}/review`, { items: [{ position: 0, rating: 1 }] })).body.error.code).toBe('REVIEW_EXISTS');

    const sum = (await s.o.c.get('/reviews/summary')).body;
    expect(sum.items).toEqual({ count: 2, avg: 3.5 });
    expect(sum.visits).toEqual({ count: 1, avg: 4 });
    const list = (await s.o.c.get('/reviews')).body.items;
    const bad = list.find((x: any) => x.rating === 2);
    expect((await s.cashier.c.patch(`/reviews/product/${bad.id}`, { hidden: true, reason: 'spam' })).status).toBe(403);
    expect((await s.o.c.patch(`/reviews/product/${bad.id}`, { hidden: true })).status).toBe(400);
    expect((await s.o.c.patch(`/reviews/product/${bad.id}`, { hidden: true, reason: 'Kata kasar' })).status).toBe(200);
    expect((await s.o.c.get('/reviews/summary')).body.items).toEqual({ count: 1, avg: 5 });
    const menu = (await new Client(app).get(`/public/so/${s.q2}`)).body;
    expect(menu.products.find((p: any) => p.id === s.ids.latte).rating).toEqual({ avg: 5, count: 1 });
    expect(menu.products.find((p: any) => p.id === s.ids.croissant).rating).toBeNull();
    const audit = (await s.o.c.get('/audit-logs?action=review.hidden')).body;
    expect(JSON.stringify(audit)).toContain('Kata kasar');
  });

  it('a guest pays from the phone through the business’s gateway; the signed webhook sends it to the kitchen', async () => {
    const s = await guestShop();
    const g0 = await guest(s.q1, [{ productId: s.ids.latte, qty: 1 }]);
    expect(g0.menu.payOnline).toBe(false); // no gateway yet
    expect((await g0.g.post(`/public/track/${g0.res.body.trackToken}/pay`, { method: 'qris' })).body.error.code).toBe('GATEWAY_NOT_CONFIGURED');
    const SECRET = 'guest-pay-mock-secret-1';
    const cfg = (await s.o.c.put('/payment-gateway', { provider: 'mock', environment: 'sandbox', credentials: { secret: SECRET } })).body;
    const g = await guest(s.q1, [{ productId: s.ids.latte, qty: 1 }]);
    expect(g.menu.payOnline).toBe(true);
    expect(g.res.body.payOnline).toEqual({ methods: ['qris', 'ewallet'] });
    const p1 = await g.g.post(`/public/track/${g.res.body.trackToken}/pay`, { method: 'qris' });
    expect(p1.status, JSON.stringify(p1.body)).toBe(200);
    expect(p1.body.payment).toMatchObject({ status: 'pending', method: 'qris', amount: g.res.body.total });
    // reopening the page shows the same payment
    const p2 = await g.g.post(`/public/track/${g.res.body.trackToken}/pay`, { method: 'qris' });
    expect(p2.body.payment.id).toBe(p1.body.payment.id);
    const ev = { eventId: `ev_${randomUUID()}`, reference: p1.body.payment.id, status: 'succeeded', amount: g.res.body.total };
    const raw = JSON.stringify(ev);
    const hook = await request(app.getHttpServer())
      .post(new URL(cfg.webhookUrl).pathname)
      .set('Content-Type', 'application/json')
      .set('x-tos-signature', `sha256=${createHmac('sha256', SECRET).update(raw).digest('hex')}`)
      .send(raw);
    expect(hook.body.outcome).toBe('applied');
    const t = (await g.g.get(`/public/track/${g.res.body.trackToken}`)).body;
    expect(t).toMatchObject({ stage: 'queued', paymentStatus: 'paid', payment: null, payOnline: null });
    // an order paid online never lapses: the sweeper leaves it alone
    await app.get(SelfOrderService).sweep();
    expect((await g.g.get(`/public/track/${g.res.body.trackToken}`)).body.stage).toBe('queued');
  });
});
