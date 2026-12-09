import { describe, expect, it } from 'vitest';
import { addDays, forecast, menuEngineering, pct, pctChange, type DayValue } from './index';

describe('pct helpers', () => {
  it('change and share with one decimal, null without a base', () => {
    expect(pctChange(110, 100)).toBe(10);
    expect(pctChange(90, 100)).toBe(-10);
    expect(pctChange(5, 0)).toBeNull();
    expect(pct(1, 3)).toBe(33.3);
    expect(pct(1, 0)).toBeNull();
  });
});

describe('menuEngineering', () => {
  it('classifies by 70% of an equal share and the weighted average margin', () => {
    // 4 items, 100 units: equal share 25%, threshold 17.5%
    const r = menuEngineering([
      { id: 'latte', qty: 40, revenue: 40 * 30_000, cost: 40 * 9_000 }, // popular, margin 21.000
      { id: 'americano', qty: 30, revenue: 30 * 20_000, cost: 30 * 5_000 }, // popular, margin 15.000
      { id: 'cake', qty: 10, revenue: 10 * 45_000, cost: 10 * 15_000 }, // 10%, margin 30.000
      { id: 'toast', qty: 20, revenue: 20 * 15_000, cost: 20 * 8_000 }, // 20% popular, margin 7.000
    ]);
    expect(r.popularityThreshold).toBeCloseTo(0.175);
    // weighted average margin = (840k + 450k + 300k + 140k) / 100 = 17.300
    expect(r.marginThreshold).toBe(17_300);
    const cls = Object.fromEntries(r.rows.map((x) => [x.id, x.class]));
    expect(cls).toEqual({ latte: 'star', americano: 'plowhorse', cake: 'puzzle', toast: 'plowhorse' });
  });

  it('items without a recipe cost get no class and do not move the margin threshold', () => {
    const r = menuEngineering([
      { id: 'a', qty: 10, revenue: 100_000, cost: 40_000 },
      { id: 'b', qty: 10, revenue: 100_000, cost: null },
      { id: 'c', qty: 0, revenue: 0, cost: 0 },
    ]);
    expect(r.rows.map((x) => x.id)).toEqual(['a', 'b']);
    expect(r.marginThreshold).toBe(6_000);
    expect(r.rows[1]!.class).toBeNull();
    expect(r.rows[1]!.unitMargin).toBeNull();
  });
});

describe('forecast', () => {
  const series = (start: string, days: number, f: (i: number, date: string) => number): DayValue[] =>
    Array.from({ length: days }, (_, i) => {
      const date = addDays(start, i);
      return { date, value: f(i, date) };
    });

  it('a flat weekly pattern is forecast exactly, with no trend and no backtest error', () => {
    // Saturdays 2.000.000, other days 1.000.000; 2026-11-01 is a Sunday
    const h = series('2026-09-06', 84, (_, d) =>
      new Date(`${d}T00:00:00Z`).getUTCDay() === 6 ? 2_000_000 : 1_000_000,
    );
    const today = h[h.length - 1]!.date;
    const f = forecast(h, today, 7);
    expect(f.trend).toBe(1);
    expect(f.weeks).toBe(4);
    expect(f.backtestError).toBe(0);
    expect(f.days).toHaveLength(7);
    for (const d of f.days) expect(d.value).toBe(d.weekday === 6 ? 2_000_000 : 1_000_000);
  });

  it('the trend is the last 28 days against the 28 before, capped at ±20%', () => {
    const grow = series('2026-09-06', 84, (i) => (i < 56 ? 1_000_000 : 1_500_000));
    const f = forecast(grow, grow[grow.length - 1]!.date, 3);
    expect(f.trendRaw).toBe(1.5);
    expect(f.trend).toBe(1.2);
    expect(f.days[0]!.value).toBe(1_800_000);
  });

  it('too little history says so and only averages what exists', () => {
    const h = series('2026-12-01', 9, () => 500_000);
    const f = forecast(h, '2026-12-09', 7);
    expect(f.enough).toBe(false);
    expect(f.trendRaw).toBeNull();
    expect(f.backtestError).toBeNull();
    expect(f.days[0]!.value).toBe(500_000);
    expect(f.weeks).toBe(2); // 12-15 averages 12-08 and 12-01
  });
});
