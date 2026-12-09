import { describe, expect, it } from 'vitest';
import { addDays, agingBucket, billState, journalTotals, localDate, naturalBalance, previousPeriod, priceChange, splitRefund } from './finance';

describe('finance arithmetic', () => {
  it('splits a refund into revenue, service and tax that add up exactly', () => {
    const order = { net: 45_000, service: 2_250, tax: 4_725, total: 51_975 };
    expect(splitRefund(order, 51_975)).toEqual({ net: 45_000, service: 2_250, tax: 4_725 });
    for (const amount of [1, 7, 10_000, 17_325, 51_974]) {
      const s = splitRefund(order, amount);
      expect(s.net + s.service + s.tax).toBe(amount);
      expect(s.net).toBeGreaterThanOrEqual(0);
      expect(s.tax).toBeGreaterThanOrEqual(0);
    }
    expect(splitRefund({ net: 10_000, service: 0, tax: 1_000, total: 11_000 }, 5_500)).toEqual({ net: 5_000, service: 0, tax: 500 });
  });

  it('knows which side an account grows on', () => {
    expect(naturalBalance('asset', 100, 30)).toBe(70);
    expect(naturalBalance('revenue', 30, 100)).toBe(70);
    expect(naturalBalance('revenue', 5_000, 0)).toBe(-5_000); // a discount (contra revenue)
    expect(naturalBalance('expense', 100, 0)).toBe(100);
  });

  it('checks balance and ages bills', () => {
    expect(journalTotals([{ debit: 100, credit: 0 }, { debit: 0, credit: 100 }]).balanced).toBe(true);
    expect(journalTotals([{ debit: 100, credit: 0 }, { debit: 0, credit: 99 }]).balanced).toBe(false);
    expect(journalTotals([{ debit: 0, credit: 0 }, { debit: 0, credit: 0 }]).balanced).toBe(false);
    expect(agingBucket('2026-12-10', '2026-12-09')).toBe('current');
    expect(agingBucket('2026-12-09', '2026-12-09')).toBe('current');
    expect(agingBucket('2026-11-30', '2026-12-09')).toBe('d1_30');
    expect(agingBucket('2026-10-01', '2026-12-09')).toBe('d61_90');
    expect(agingBucket('2026-01-01', '2026-12-09')).toBe('d90_plus');
    expect(billState(100, 0, 0)).toBe('open');
    expect(billState(100, 40, 10)).toBe('partially_paid');
    expect(billState(100, 60, 40)).toBe('paid');
  });

  it('works with local calendar days', () => {
    expect(localDate(new Date('2026-12-08T18:30:00Z'), 'Asia/Jakarta')).toBe('2026-12-09');
    expect(localDate(new Date('2026-12-08T16:30:00Z'), 'Asia/Jakarta')).toBe('2026-12-08');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(previousPeriod('2026-12-01', '2026-12-31')).toEqual({ from: '2026-10-31', to: '2026-11-30' });
    expect(priceChange(20, 22)).toEqual({ pct: 10, up: true });
    expect(priceChange(20, 20)).toBeNull();
    expect(priceChange(null, 20)).toBeNull();
  });
});
