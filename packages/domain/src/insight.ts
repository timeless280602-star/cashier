import { addDays, daysBetween } from './finance';

/**
 * Analytics helpers shared by the API (and its tests). Pure: every input is plain numbers in rupiah
 * (integers) or YYYY-MM-DD dates in the business's time zone.
 */

/** Change against the previous period in percent with one decimal; null when there is nothing to compare. */
export function pctChange(current: number, previous: number): number | null {
  if (!previous) return null;
  return Math.round(((current - previous) / Math.abs(previous)) * 1000) / 10;
}

/** a / b as a percentage with one decimal; null when b is 0. */
export function pct(a: number, b: number): number | null {
  if (!b) return null;
  return Math.round((a / b) * 1000) / 10;
}

// ------------------------------------------------------------------ menu engineering

export type MenuClass = 'star' | 'plowhorse' | 'puzzle' | 'dog';
export const MENU_CLASS_LABEL: Record<MenuClass, string> = {
  star: 'Andalan',
  plowhorse: 'Laris, margin tipis',
  puzzle: 'Untung, kurang laku',
  dog: 'Perlu ditinjau',
};
export const MENU_CLASS_ADVICE: Record<MenuClass, string> = {
  star: 'Pertahankan resep dan posisinya di menu; jangan didiskon besar.',
  plowhorse: 'Banyak dipesan tapi untung per porsi rendah: naikkan harga sedikit atau tekan biaya resep.',
  puzzle:
    'Untung per porsi tinggi tapi jarang dipesan: taruh di posisi atas, beri foto, atau tawarkan kasir.',
  dog: 'Jarang dipesan dan untungnya rendah: ganti resep, gabungkan ke paket, atau hapus dari menu.',
};

export interface MenuRow {
  id: string;
  qty: number;
  /** net sales of the item after every discount */
  revenue: number;
  /** cost of goods of what was sold; null when some sold units have no recipe cost */
  cost: number | null;
}

export interface MenuEngineering {
  /** units sold at or above this share count as popular (70% of an equal share) */
  popularityThreshold: number;
  /** weighted average contribution margin per unit, rupiah */
  marginThreshold: number;
  rows: {
    id: string;
    share: number;
    /** contribution margin per unit: (revenue − cost) / qty */
    unitMargin: number | null;
    marginPct: number | null;
    popular: boolean;
    profitable: boolean | null;
    class: MenuClass | null;
  }[];
}

/**
 * Kasavana & Smith menu engineering. Popularity: an item is popular when its share of units sold is at
 * least 70% of an equal share (1/N). Profitability: its contribution margin per unit is at least the
 * weighted average margin of all items with a known cost. Items without a cost get no class.
 */
export function menuEngineering(rows: MenuRow[]): MenuEngineering {
  const sold = rows.filter((r) => r.qty > 0);
  const units = sold.reduce((s, r) => s + r.qty, 0);
  const n = sold.length;
  const popularityThreshold = n ? 0.7 / n : 0;
  const costed = sold.filter((r) => r.cost !== null);
  const costedUnits = costed.reduce((s, r) => s + r.qty, 0);
  const marginThreshold = costedUnits
    ? Math.round(costed.reduce((s, r) => s + (r.revenue - (r.cost ?? 0)), 0) / costedUnits)
    : 0;
  return {
    popularityThreshold,
    marginThreshold,
    rows: sold.map((r) => {
      const share = units ? r.qty / units : 0;
      const popular = share >= popularityThreshold;
      const unitMargin = r.cost === null ? null : Math.round((r.revenue - r.cost) / r.qty);
      const profitable = unitMargin === null ? null : unitMargin >= marginThreshold;
      const cls: MenuClass | null =
        profitable === null
          ? null
          : popular
            ? profitable
              ? 'star'
              : 'plowhorse'
            : profitable
              ? 'puzzle'
              : 'dog';
      return {
        id: r.id,
        share,
        unitMargin,
        marginPct: r.cost === null ? null : pct(r.revenue - r.cost, r.revenue),
        popular,
        profitable,
        class: cls,
      };
    }),
  };
}

// ------------------------------------------------------------------ forecast

export interface DayValue {
  date: string;
  value: number;
}

export interface ForecastDay {
  date: string;
  /** 0 = Sunday */
  weekday: number;
  value: number;
  low: number;
  high: number;
}

export interface Forecast {
  days: ForecastDay[];
  /** how many weeks of the same weekday each estimate averages */
  weeks: number;
  /** last 28 days against the 28 before, after clamping; 1 = flat */
  trend: number;
  trendRaw: number | null;
  /** mean absolute percentage error of the same method on the last 14 known days; null when too little data */
  backtestError: number | null;
  /** days of history used */
  historyDays: number;
  enough: boolean;
}

const weekday = (ymd: string) => new Date(`${ymd}T00:00:00Z`).getUTCDay();
const TREND_CAP = 0.2;

/**
 * Seasonal-naive forecast: each future day is the average of the same weekday over the last `weeks`
 * weeks, times the recent trend (last 28 days vs the 28 before, capped at ±20%). The range is the
 * lowest and highest of those same-weekday values times the trend. `history` must hold one entry per
 * day (missing days count as 0) up to and including `today`.
 */
export function forecast(history: DayValue[], today: string, horizon: number, weeks = 4): Forecast {
  const byDate = new Map(history.map((h) => [h.date, h.value]));
  const first = history.length
    ? history.reduce((m, h) => (h.date < m ? h.date : m), history[0]!.date)
    : today;
  const historyDays = history.length ? daysBetween(first, today) + 1 : 0;
  const value = (d: string) => byDate.get(d) ?? 0;
  const sum = (from: string, to: string) => {
    let s = 0;
    for (let d = from; d <= to; d = addDays(d, 1)) s += value(d);
    return s;
  };
  const trendAt = (end: string) => {
    if (daysBetween(first, end) + 1 < 56) return { trend: 1, raw: null as number | null };
    const recent = sum(addDays(end, -27), end);
    const before = sum(addDays(end, -55), addDays(end, -28));
    if (before <= 0) return { trend: 1, raw: null };
    const raw = recent / before;
    return { trend: Math.min(1 + TREND_CAP, Math.max(1 - TREND_CAP, raw)), raw };
  };
  /** estimate for `date` using only data up to `end` */
  const estimate = (date: string, end: string, trend: number) => {
    const samples: number[] = [];
    for (let k = 1; samples.length < weeks; k++) {
      const d = addDays(date, -7 * k);
      if (d < first) break;
      if (d <= end) samples.push(value(d));
    }
    if (!samples.length) return null;
    const avg = samples.reduce((s, v) => s + v, 0) / samples.length;
    return {
      value: Math.round(avg * trend),
      low: Math.round(Math.min(...samples) * trend),
      high: Math.round(Math.max(...samples) * trend),
      n: samples.length,
    };
  };

  const { trend, raw } = trendAt(today);
  const days: ForecastDay[] = [];
  let used = 0;
  for (let i = 1; i <= horizon; i++) {
    const date = addDays(today, i);
    const e = estimate(date, today, trend);
    used = Math.max(used, e?.n ?? 0);
    days.push({ date, weekday: weekday(date), value: e?.value ?? 0, low: e?.low ?? 0, high: e?.high ?? 0 });
  }

  // backtest: predict each of the last 14 days from what was known the day before the window
  let backtestError: number | null = null;
  if (historyDays >= 28) {
    const cut = addDays(today, -14);
    const t = trendAt(cut).trend;
    const errs: number[] = [];
    for (let i = 1; i <= 14; i++) {
      const d = addDays(cut, i);
      const e = estimate(d, cut, t);
      const actual = value(d);
      if (e && actual > 0) errs.push(Math.abs(e.value - actual) / actual);
    }
    if (errs.length >= 7)
      backtestError = Math.round((errs.reduce((s, x) => s + x, 0) / errs.length) * 1000) / 10;
  }
  return {
    days,
    weeks: used,
    trend,
    trendRaw: raw === null ? null : Math.round(raw * 1000) / 1000,
    backtestError,
    historyDays,
    enough: historyDays >= 14,
  };
}
