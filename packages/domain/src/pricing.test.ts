import { describe, expect, it } from 'vitest';
import {
  allocate,
  DEFAULT_PRICING_SETTINGS as S,
  derivePaymentStatus,
  formatRupiah,
  mulDivRound,
  priceOrder,
  PricingError,
  quickTenders,
  resolveSelection,
  settleCash,
  type PricingSettings,
} from './index';

const OFF: PricingSettings = { ...S, taxEnabled: false, serviceEnabled: false };

describe('priceOrder', () => {
  it('matches the design-system worked example (2× Rp22.000 + Rp34.000, 10% order discount)', () => {
    const r = priceOrder({ type: 'takeaway', lines: [{ unitPrice: 22_000, qty: 2 }, { unitPrice: 34_000, qty: 1 }], discount: { type: 'percent', value: 10 } }, OFF);
    expect(r.subtotal).toBe(78_000);
    expect(r.orderDiscount).toBe(7_800);
    expect(r.total).toBe(70_200);
    expect(settleCash(r.total, 100_000)).toEqual({ applied: 70_200, change: 29_800 });
  });

  it('applies service only to listed order types, and tax on net + service', () => {
    const lines = [{ unitPrice: 28_000, qty: 2 }, { unitPrice: 38_000, qty: 1 }];
    const dine = priceOrder({ type: 'dine_in', lines }, S);
    expect(dine.net).toBe(94_000);
    expect(dine.service).toBe(4_700);
    expect(dine.tax).toBe(9_870);
    expect(dine.total).toBe(108_570);
    const take = priceOrder({ type: 'takeaway', lines }, S);
    expect(take.service).toBe(0);
    expect(take.tax).toBe(9_400);
    expect(take.total).toBe(103_400);
  });

  it('can tax the net only when the outlet says service is not taxed', () => {
    const r = priceOrder({ type: 'dine_in', lines: [{ unitPrice: 100_000, qty: 1 }] }, { ...S, taxIncludesService: false });
    expect(r.service).toBe(5_000);
    expect(r.tax).toBe(10_000);
    expect(r.total).toBe(115_000);
  });

  it('applies item discounts before the order discount', () => {
    const r = priceOrder(
      {
        type: 'takeaway',
        lines: [
          { unitPrice: 30_000, qty: 2, discount: { type: 'amount', value: 10_000 } },
          { unitPrice: 25_000, qty: 1, discount: { type: 'percent', value: 20 } },
        ],
        discount: { type: 'amount', value: 5_000 },
      },
      OFF,
    );
    expect(r.gross).toBe(85_000);
    expect(r.itemDiscount).toBe(15_000);
    expect(r.subtotal).toBe(70_000);
    expect(r.orderDiscount).toBe(5_000);
    expect(r.total).toBe(65_000);
  });

  it('refuses discounts that would make a total negative or are malformed', () => {
    const line = { unitPrice: 10_000, qty: 1 };
    expect(() => priceOrder({ type: 'takeaway', lines: [{ ...line, discount: { type: 'amount', value: 10_001 } }] }, OFF)).toThrow(PricingError);
    expect(() => priceOrder({ type: 'takeaway', lines: [line], discount: { type: 'percent', value: 101 } }, OFF)).toThrow(/100%/);
    expect(() => priceOrder({ type: 'takeaway', lines: [line], discount: { type: 'percent', value: 0 } }, OFF)).toThrow(PricingError);
    expect(() => priceOrder({ type: 'takeaway', lines: [{ ...line, qty: 0 }] }, OFF)).toThrow(PricingError);
    expect(() => priceOrder({ type: 'takeaway', lines: [] }, OFF)).toThrow(PricingError);
    // 100% is allowed and gives zero, never negative
    expect(priceOrder({ type: 'dine_in', lines: [line], discount: { type: 'percent', value: 100 } }, S).total).toBe(0);
  });

  it('line allocations always add up to the order amounts (randomised, 2 000 orders)', () => {
    let seed = 42;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % n);
    for (let k = 0; k < 2000; k++) {
      const lines = Array.from({ length: 1 + rnd(8) }, () => {
        const unitPrice = 500 * (1 + rnd(200)) + rnd(3) * 333;
        const qty = 1 + rnd(5);
        const g = unitPrice * qty;
        const d = rnd(4);
        return { unitPrice, qty, discount: d === 0 ? { type: 'percent' as const, value: 1 + rnd(100) } : d === 1 ? { type: 'amount' as const, value: 1 + rnd(g) } : null };
      });
      const type = (['dine_in', 'takeaway', 'delivery', 'pickup'] as const)[rnd(4)]!;
      const settings = { ...S, taxRateBp: rnd(1200), serviceRateBp: rnd(1000), taxIncludesService: rnd(2) === 0 };
      let r;
      try {
        r = priceOrder({ type, lines, discount: rnd(3) === 0 ? { type: 'percent', value: 1 + rnd(50) } : null }, settings);
      } catch (e) {
        if (e instanceof PricingError) continue;
        throw e;
      }
      const sum = (f: (l: (typeof r.lines)[number]) => number) => r.lines.reduce((a, l) => a + f(l), 0);
      expect(sum((l) => l.orderDiscount)).toBe(r.orderDiscount);
      expect(sum((l) => l.service)).toBe(r.service);
      expect(sum((l) => l.tax)).toBe(r.tax);
      expect(sum((l) => l.total)).toBe(r.total);
      expect(r.total).toBe(r.net + r.service + r.tax);
      for (const l of r.lines) expect(l.net).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('money helpers', () => {
  it('rounds half up and allocates exactly', () => {
    expect(mulDivRound(105, 1, 10)).toBe(11);
    expect(mulDivRound(104, 1, 10)).toBe(10);
    expect(allocate(10, [1, 1, 1])).toEqual([4, 3, 3]);
    expect(allocate(0, [5, 5])).toEqual([0, 0]);
    expect(allocate(7, [0, 0])).toEqual([7, 0]);
    expect(mulDivRound(9_000_000_000_000, 1250, 10_000)).toBe(1_125_000_000_000);
  });
  it('formats rupiah', () => {
    expect(formatRupiah(78000)).toBe('Rp78.000');
    expect(formatRupiah(0)).toBe('Rp0');
  });
  it('suggests quick tenders', () => {
    expect(quickTenders(70_200)).toEqual([70_200, 75_000, 80_000, 100_000]);
  });
});

describe('modifier selection', () => {
  const groups = [
    { id: 'g1', name: 'Suhu', minSelect: 1, maxSelect: 1, options: [{ id: 'hot', name: 'Panas', priceDelta: 0 }, { id: 'ice', name: 'Es', priceDelta: 2000 }] },
    { id: 'g2', name: 'Ekstra', minSelect: 0, maxSelect: 2, options: [{ id: 'oat', name: 'Oat milk', priceDelta: 6000 }, { id: 'shot', name: 'Extra shot', priceDelta: 5000 }, { id: 'gone', name: 'Boba', priceDelta: 4000, isAvailable: false }] },
  ];
  it('prices a valid selection', () => {
    const r = resolveSelection(28_000, groups, ['oat', 'ice']);
    expect(r.problems).toEqual([]);
    expect(r.unitPrice).toBe(36_000);
    expect(r.modifiers.map((m) => m.name)).toEqual(['Es', 'Oat milk']);
  });
  it('reports missing required, too many, unknown and unavailable options', () => {
    expect(resolveSelection(1, groups, []).problems[0]).toMatchObject({ code: 'TOO_FEW', groupName: 'Suhu' });
    expect(resolveSelection(1, groups, ['hot', 'ice']).problems[0]).toMatchObject({ code: 'TOO_MANY' });
    expect(resolveSelection(1, groups, ['hot', 'nope']).problems[0]).toMatchObject({ code: 'UNKNOWN_OPTION' });
    expect(resolveSelection(1, groups, ['hot', 'gone']).problems[0]).toMatchObject({ code: 'OPTION_UNAVAILABLE' });
  });
});

describe('payment status', () => {
  it('derives from money received and returned', () => {
    expect(derivePaymentStatus(100, 0, 0)).toBe('unpaid');
    expect(derivePaymentStatus(100, 0, 0, true)).toBe('failed');
    expect(derivePaymentStatus(100, 40, 0)).toBe('partially_paid');
    expect(derivePaymentStatus(100, 100, 0)).toBe('paid');
    expect(derivePaymentStatus(100, 100, 30)).toBe('partially_refunded');
    expect(derivePaymentStatus(100, 100, 100)).toBe('refunded');
  });
});
