import { describe, expect, it } from 'vitest';
import {
  applyPromotions,
  clockAt,
  DEFAULT_PRICING_SETTINGS as S,
  formatPhone,
  maskPhone,
  nextTier,
  normalizePhone,
  pointsClawback,
  pointsEarned,
  priceOrder,
  PricingError,
  promoBlock,
  tierFor,
  type PricingSettings,
  type PromoContext,
  type PromoLineInput,
  type PromoRule,
} from './index';

const OFF: PricingSettings = { ...S, taxEnabled: false, serviceEnabled: false };
const rule = (r: Partial<PromoRule> & Pick<PromoRule, 'id' | 'kind' | 'value'>): PromoRule => ({
  name: r.id,
  priority: 100,
  stackable: true,
  productIds: [],
  categoryIds: [],
  orderTypes: [],
  channels: [],
  outletIds: [],
  daysOfWeek: [],
  memberOnly: false,
  tierIds: [],
  voucherOnly: false,
  ...r,
});
const ctx = (c: Partial<PromoContext> = {}): PromoContext => ({
  outletId: 'o1',
  channel: 'pos',
  type: 'takeaway',
  clock: { date: '2026-12-09', day: 3, minutes: 15 * 60 },
  member: null,
  ...c,
});
const line = (productId: string, unitPrice: number, qty = 1, categoryId: string | null = 'coffee'): PromoLineInput => ({ productId, categoryId, unitPrice, qty, base: unitPrice * qty });

describe('applyPromotions', () => {
  it('equal priority: item promotions before order promotions, whatever their ids', () => {
    // Rp5.000 off the order first would leave 10% of a smaller coffee base; item first gives 4.000 + 5.000
    const lines = [line('kopi', 20_000, 2), line('croissant', 25_000, 1, 'pastry')];
    for (const [a, b] of [['a', 'z'], ['z', 'a']] as const) {
      const r = applyPromotions(
        [rule({ id: a, kind: 'order_amount', value: 5_000 }), rule({ id: b, kind: 'item_percent', value: 10, categoryIds: ['coffee'] })],
        ctx(),
        lines,
      );
      expect(r.total).toBe(9_000);
      expect(r.applied.map((p) => p.promotionId)).toEqual([b, a]);
    }
  });

  it('percent off a category, capped by maxDiscount', () => {
    const r = applyPromotions([rule({ id: 'p', kind: 'item_percent', value: 50, categoryIds: ['coffee'], maxDiscount: 20_000 })], ctx(), [
      line('latte', 30_000, 2),
      line('cake', 25_000, 1, 'pastry'),
    ]);
    expect(r.total).toBe(20_000);
    expect(r.lines).toEqual([20_000, 0]);
  });

  it('buy 2 get 1: the cheapest unit in each group of three is free', () => {
    const r = applyPromotions([rule({ id: 'b2g1', kind: 'buy_x_get_y', value: 100, buyQty: 2, getQty: 1, categoryIds: ['coffee'] })], ctx(), [
      line('latte', 30_000, 2),
      line('americano', 22_000, 2),
      line('cake', 25_000, 1, 'pastry'),
    ]);
    // units by price: 30,30,22 | 22 → one free unit, the americano
    expect(r.lines).toEqual([0, 22_000, 0]);
    expect(r.total).toBe(22_000);
  });

  it('time window past midnight, days of week, dates and member conditions', () => {
    const late = rule({ id: 'late', kind: 'order_percent', value: 10, timeStart: '22:00', timeEnd: '02:00' });
    const l = [line('latte', 30_000)];
    expect(promoBlock(late, ctx({ clock: { date: '2026-12-09', day: 3, minutes: 23 * 60 } }), l, 30_000)).toBeNull();
    expect(promoBlock(late, ctx({ clock: { date: '2026-12-09', day: 3, minutes: 60 } }), l, 30_000)).toBeNull();
    expect(promoBlock(late, ctx({ clock: { date: '2026-12-09', day: 3, minutes: 2 * 60 } }), l, 30_000)).toBe('time');
    const weekend = rule({ id: 'wk', kind: 'order_amount', value: 5_000, daysOfWeek: [0, 6], startsOn: '2026-12-01', endsOn: '2026-12-31' });
    expect(promoBlock(weekend, ctx(), l, 30_000)).toBe('day');
    expect(promoBlock(weekend, ctx({ clock: { date: '2027-01-02', day: 6, minutes: 600 } }), l, 30_000)).toBe('ended');
    const gold = rule({ id: 'gold', kind: 'order_percent', value: 10, tierIds: ['t-gold'] });
    expect(promoBlock(gold, ctx(), l, 30_000)).toBe('member');
    expect(promoBlock(gold, ctx({ member: { tierId: 't-silver' } }), l, 30_000)).toBe('tier');
    expect(promoBlock(gold, ctx({ member: { tierId: 't-gold' } }), l, 30_000)).toBeNull();
    expect(promoBlock(rule({ id: 'min', kind: 'order_amount', value: 1, minSubtotal: 50_000 }), ctx(), l, 30_000)).toBe('min_subtotal');
  });

  it('stackable promotions combine in priority order; an exclusive one wins only when it gives more', () => {
    const a = rule({ id: 'a', kind: 'order_percent', value: 10, priority: 1 });
    const b = rule({ id: 'b', kind: 'order_amount', value: 5_000, priority: 2 });
    const x = rule({ id: 'x', kind: 'order_amount', value: 12_000, stackable: false });
    const l = [line('latte', 30_000, 2)];
    // a then b: 6.000 + 5.000 = 11.000 < exclusive 12.000
    expect(applyPromotions([a, b, x], ctx(), l).applied.map((p) => p.promotionId)).toEqual(['x']);
    const r = applyPromotions([a, b, { ...x, value: 10_000 }], ctx(), l);
    expect(r.applied.map((p) => [p.promotionId, p.amount])).toEqual([
      ['a', 6_000],
      ['b', 5_000],
    ]);
  });

  it('a voucher always applies: exclusive voucher alone, stackable voucher with the stackable set', () => {
    const auto = rule({ id: 'auto', kind: 'order_percent', value: 20 });
    const v = rule({ id: 'v', kind: 'order_amount', value: 3_000, voucherOnly: true, stackable: false });
    const l = [line('latte', 30_000)];
    expect(applyPromotions([auto, v], ctx(), l).applied.map((p) => p.promotionId)).toEqual(['auto']);
    const withV = applyPromotions([auto, v], ctx({ voucherPromoId: 'v' }), l);
    expect(withV.applied).toMatchObject([{ promotionId: 'v', amount: 3_000, voucher: true }]);
    const vs = { ...v, stackable: true, priority: 1 };
    expect(applyPromotions([auto, vs], ctx({ voucherPromoId: 'v' }), l).applied.map((p) => [p.promotionId, p.amount])).toEqual([
      ['v', 3_000],
      ['auto', 5_400],
    ]);
  });

  it('a promotion never takes more than what is left of a line', () => {
    const r = applyPromotions(
      [rule({ id: 'big', kind: 'item_amount', value: 50_000, priority: 1 }), rule({ id: 'pct', kind: 'order_percent', value: 100, priority: 2 })],
      ctx(),
      [line('latte', 30_000, 1), line('cake', 25_000, 2, 'pastry')],
    );
    expect(r.lines).toEqual([30_000, 50_000]);
    expect(r.applied.map((p) => p.promotionId)).toEqual(['big']);
  });
});

describe('priceOrder with promotions and rewards', () => {
  const promo = (rules: PromoRule[], reward: Parameters<typeof priceOrder>[0]['promo'] extends infer P ? (P extends { reward?: infer R } ? R : never) : never = null) => ({
    rules,
    ctx: ctx(),
    lines: [
      { productId: 'latte', categoryId: 'coffee' },
      { productId: 'cake', categoryId: 'pastry' },
    ],
    reward,
  });

  it('keeps the old totals when there is no promotion', () => {
    const lines = [{ unitPrice: 30_000, qty: 2 }, { unitPrice: 25_000, qty: 1 }];
    const a = priceOrder({ type: 'dine_in', lines }, S);
    const b = priceOrder({ type: 'dine_in', lines, promo: promo([]) }, S);
    expect(b.total).toBe(a.total);
    expect(b.promoDiscount).toBe(0);
  });

  it('applies promotion, reward and manual discount in order, then service and tax on the net', () => {
    const r = priceOrder(
      {
        type: 'dine_in',
        lines: [{ unitPrice: 30_000, qty: 2 }, { unitPrice: 25_000, qty: 1 }],
        discount: { type: 'percent', value: 10 },
        promo: promo([rule({ id: 'coffee20', kind: 'item_percent', value: 20, categoryIds: ['coffee'] })], { id: 'rw', name: 'Gratis kue', kind: 'free_item', value: 0, productId: 'cake' }),
      },
      S,
    );
    expect(r.subtotal).toBe(85_000);
    expect(r.promotions).toMatchObject([{ promotionId: 'coffee20', amount: 12_000 }]);
    expect(r.reward).toMatchObject({ id: 'rw', amount: 25_000 });
    expect(r.promoDiscount).toBe(37_000);
    expect(r.orderDiscount).toBe(4_800); // 10% of 48.000
    expect(r.net).toBe(43_200);
    expect(r.service).toBe(2_160);
    expect(r.tax).toBe(4_536);
    expect(r.total).toBe(49_896);
    expect(r.lines.reduce((a, l) => a + l.promoDiscount, 0)).toBe(37_000);
  });

  it('refuses a reward that would take nothing off', () => {
    expect(() =>
      priceOrder({ type: 'takeaway', lines: [{ unitPrice: 30_000, qty: 1 }, { unitPrice: 25_000, qty: 1 }], promo: promo([], { id: 'rw', name: 'Gratis donat', kind: 'free_item', value: 0, productId: 'donut' }) }, OFF),
    ).toThrow(PricingError);
  });

  it('refuses a manual amount discount bigger than what promotions left', () => {
    expect(() =>
      priceOrder(
        { type: 'takeaway', lines: [{ unitPrice: 30_000, qty: 1 }, { unitPrice: 25_000, qty: 1 }], discount: { type: 'amount', value: 50_000 }, promo: promo([rule({ id: 'half', kind: 'order_percent', value: 50 })]) },
        OFF,
      ),
    ).toThrow(/negatif/);
  });

  it('never goes below zero, whatever the combination (2.000 random orders)', () => {
    let seed = 42;
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    const kinds = ['order_percent', 'order_amount', 'item_percent', 'item_amount', 'buy_x_get_y'] as const;
    for (let k = 0; k < 2000; k++) {
      const n = 1 + rnd(5);
      const lines = Array.from({ length: n }, () => ({ unitPrice: rnd(8) * 5_000, qty: 1 + rnd(4) }));
      const meta = lines.map((_, i) => ({ productId: `p${rnd(4)}`, categoryId: rnd(2) ? 'coffee' : null, i }));
      const rules = Array.from({ length: rnd(6) }, (_, i) => {
        const kind = kinds[rnd(kinds.length)]!;
        return rule({
          id: `r${i}`,
          kind,
          value: kind.endsWith('amount') ? 1 + rnd(200_000) : 1 + rnd(100),
          buyQty: 1 + rnd(3),
          getQty: 1 + rnd(2),
          stackable: rnd(3) > 0,
          priority: rnd(5),
          maxDiscount: rnd(3) ? null : rnd(50_000),
          productIds: rnd(2) ? [`p${rnd(4)}`] : [],
        });
      });
      const settings = rnd(2) ? S : OFF;
      const withReward = rnd(3) === 0;
      let r;
      try {
        r = priceOrder(
          {
            type: rnd(2) ? 'dine_in' : 'takeaway',
            lines,
            discount: rnd(4) === 0 ? { type: 'percent', value: 1 + rnd(100) } : null,
            promo: { rules, ctx: ctx(), lines: meta, reward: withReward ? { id: 'rw', name: 'Rp', kind: 'amount', value: 1 + rnd(100_000) } : null },
          },
          settings,
        );
      } catch (e) {
        if (e instanceof PricingError && e.code === 'REWARD_NOT_APPLICABLE') continue;
        throw e;
      }
      expect(r.net).toBeGreaterThanOrEqual(0);
      expect(r.total).toBeGreaterThanOrEqual(0);
      expect(r.total).toBe(r.net + r.service + r.tax);
      expect(r.net).toBe(r.subtotal - r.promoDiscount - r.orderDiscount);
      for (const l of r.lines) {
        expect(l.net).toBeGreaterThanOrEqual(0);
        expect(l.gross - l.itemDiscount - l.promoDiscount - l.orderDiscount).toBe(l.net);
      }
      expect(r.lines.reduce((a, l) => a + l.promoDiscount, 0)).toBe(r.promoDiscount);
      expect(r.promotions.reduce((a, p) => a + p.amount, 0) + (r.reward?.amount ?? 0)).toBe(r.promoDiscount);
    }
  });
});

describe('loyalty helpers', () => {
  it('earns floor(net / earnPer) × tier multiplier', () => {
    expect(pointsEarned(87_500, { enabled: true, earnPer: 10_000 })).toBe(8);
    expect(pointsEarned(87_500, { enabled: true, earnPer: 10_000 }, 15_000)).toBe(12);
    expect(pointsEarned(87_500, { enabled: false, earnPer: 10_000 })).toBe(0);
  });

  it('takes back the refunded share of the points, rounded down', () => {
    expect(pointsClawback(12, 30_000, 100_000)).toBe(3);
    expect(pointsClawback(12, 100_000, 100_000)).toBe(12);
  });

  it('picks the highest tier reached and what is missing for the next', () => {
    const tiers = [
      { id: 's', name: 'Silver', minSpend: 0 },
      { id: 'g', name: 'Gold', minSpend: 1_000_000 },
      { id: 'p', name: 'Platinum', minSpend: 5_000_000 },
    ];
    expect(tierFor(tiers, 999_999)?.id).toBe('s');
    expect(tierFor(tiers, 1_000_000)?.id).toBe('g');
    expect(nextTier(tiers, 1_200_000)).toMatchObject({ tier: { id: 'p' }, missing: 3_800_000 });
    expect(nextTier(tiers, 6_000_000)).toBeNull();
  });

  it('normalises Indonesian phone numbers', () => {
    for (const raw of ['0812-3456-7890', '+62 812 3456 7890', '6281234567890', '81234567890']) expect(normalizePhone(raw)).toBe('+6281234567890');
    expect(normalizePhone('12345')).toBeNull();
    expect(normalizePhone('abc')).toBeNull();
    expect(formatPhone('+6281234567890')).toBe('0812-3456-7890');
    expect(maskPhone('+6281234567890')).toBe('0812••••890');
  });

  it('reads the clock in the outlet time zone', () => {
    // 2026-12-09 23:30 UTC is Thursday 06:30 in Jakarta
    expect(clockAt(new Date('2026-12-09T23:30:00Z'), 'Asia/Jakarta')).toEqual({ date: '2026-12-10', day: 4, minutes: 6 * 60 + 30 });
  });
});
