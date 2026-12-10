/**
 * Payment status of an order, derived only from money actually received and returned.
 * Fulfillment status is a separate state machine and never derived from this.
 */
export const PAYMENT_STATUSES = ['unpaid', 'partially_paid', 'paid', 'failed', 'partially_refunded', 'refunded'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export function derivePaymentStatus(total: number, paid: number, refunded: number, lastAttemptFailed = false): PaymentStatus {
  if (refunded > 0) return refunded >= paid ? 'refunded' : 'partially_refunded';
  if (paid <= 0) return lastAttemptFailed ? 'failed' : 'unpaid';
  return paid >= total ? 'paid' : 'partially_paid';
}

export const FULFILLMENT_STATUSES = ['pending', 'preparing', 'ready', 'completed', 'cancelled'] as const;
export type FulfillmentStatus = (typeof FULFILLMENT_STATUSES)[number];

const NEXT: Partial<Record<FulfillmentStatus, FulfillmentStatus>> = { pending: 'preparing', preparing: 'ready', ready: 'completed' };
export function nextFulfillment(s: FulfillmentStatus): FulfillmentStatus | null {
  return NEXT[s] ?? null;
}
export function canAdvanceFulfillment(from: FulfillmentStatus, to: FulfillmentStatus): boolean {
  return NEXT[from] === to;
}

/** Cash: how much of the tender pays the order, and the change to hand back. */
export function settleCash(due: number, tendered: number): { applied: number; change: number } {
  if (!Number.isSafeInteger(tendered) || tendered <= 0) throw new RangeError('tendered must be a positive integer');
  const applied = Math.min(due, tendered);
  return { applied, change: tendered - applied };
}

/** Quick-tender buttons: exact amount, then the next round notes above it (max 4). */
export function quickTenders(total: number): number[] {
  const s = new Set<number>([total]);
  for (const step of [5_000, 10_000, 50_000, 100_000]) {
    const v = Math.ceil(total / step) * step;
    if (v > total) s.add(v);
  }
  if (total < 100_000) s.add(100_000);
  return [...s].sort((a, b) => a - b).slice(0, 4);
}
