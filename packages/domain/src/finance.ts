/**
 * Accounting arithmetic shared by the API (which posts journals) and the back office (which previews them).
 * Money is integer minor units (rupiah); dates are local calendar days as YYYY-MM-DD.
 */

export type AccountKind = 'asset' | 'liability' | 'equity' | 'revenue' | 'cogs' | 'expense' | 'other_income' | 'other_expense';

/** Accounts that grow on the debit side; the rest grow on the credit side. */
export const DEBIT_NORMAL: readonly AccountKind[] = ['asset', 'cogs', 'expense', 'other_expense'];

/** An account's balance in its natural direction (a contra account such as discounts comes out negative). */
export function naturalBalance(type: AccountKind, debit: number, credit: number): number {
  return DEBIT_NORMAL.includes(type) ? debit - credit : credit - debit;
}

export interface JournalLineDraft {
  debit: number;
  credit: number;
}

export function journalTotals(lines: readonly JournalLineDraft[]) {
  let debit = 0;
  let credit = 0;
  for (const l of lines) {
    debit += l.debit;
    credit += l.credit;
  }
  return { debit, credit, balanced: debit === credit && debit > 0 && lines.length >= 2 };
}

/**
 * A refund taken back out of an order's revenue, service and tax in proportion to the order total.
 * Rounding lands on tax so the three parts always add up to the refunded amount.
 */
export function splitRefund(order: { net: number; service: number; tax: number; total: number }, amount: number) {
  if (order.total <= 0 || amount <= 0) return { net: 0, service: 0, tax: 0 };
  const f = Math.min(amount / order.total, 1);
  const net = Math.round(order.net * f);
  const service = Math.min(Math.round(order.service * f), amount - net);
  return { net, service, tax: amount - net - service };
}

export type AgingBucket = 'current' | 'd1_30' | 'd31_60' | 'd61_90' | 'd90_plus';
export const AGING_LABEL: Record<AgingBucket, string> = {
  current: 'Belum jatuh tempo',
  d1_30: '1–30 hari',
  d31_60: '31–60 hari',
  d61_90: '61–90 hari',
  d90_plus: '> 90 hari',
};

export function daysBetween(fromYmd: string, toYmd: string): number {
  return Math.round((Date.parse(`${toYmd}T00:00:00Z`) - Date.parse(`${fromYmd}T00:00:00Z`)) / 86_400_000);
}

export function agingBucket(dueOn: string, today: string): AgingBucket {
  const late = daysBetween(dueOn, today);
  if (late <= 0) return 'current';
  if (late <= 30) return 'd1_30';
  if (late <= 60) return 'd31_60';
  if (late <= 90) return 'd61_90';
  return 'd90_plus';
}

export function addDays(ymd: string, n: number): string {
  return new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/** The calendar day of an instant in a time zone, e.g. 23:30 UTC is the next day in Jakarta. */
export function localDate(at: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export type BillState = 'open' | 'partially_paid' | 'paid';
export function billState(total: number, paid: number, credited: number): BillState {
  const settled = paid + credited;
  if (settled >= total) return 'paid';
  return settled > 0 ? 'partially_paid' : 'open';
}

/** The same-length period just before [from, to], for comparison columns. */
export function previousPeriod(from: string, to: string): { from: string; to: string } {
  const len = daysBetween(from, to) + 1;
  return { from: addDays(from, -len), to: addDays(from, -1) };
}

/** Purchase price change worth flagging to the owner (both per base unit). */
export function priceChange(previous: number | null | undefined, current: number): { pct: number; up: boolean } | null {
  if (!previous || previous <= 0) return null;
  const pct = Math.round(((current - previous) / previous) * 1000) / 10;
  return Math.abs(pct) >= 0.5 ? { pct, up: pct > 0 } : null;
}
