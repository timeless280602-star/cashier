/**
 * Integer money helpers. Amounts are whole minor units (for IDR: rupiah), never floats.
 * Multiplication and division go through BigInt so large orders cannot lose precision.
 */

export const MAX_UNIT_PRICE = 100_000_000; // Rp100.000.000 per unit
export const MAX_QTY = 999;

export function assertMoney(n: number, what = 'amount'): void {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError(`${what} must be a non-negative safe integer, got ${n}`);
}

/** round(a * b / d), half away from zero, for non-negative inputs. */
export function mulDivRound(a: number, b: number, d: number): number {
  if (d <= 0) throw new RangeError('divisor must be positive');
  const n = BigInt(a) * BigInt(b);
  const D = BigInt(d);
  return Number((n * 2n + D) / (2n * D));
}

/**
 * Splits `total` across `weights` in proportion, using the largest-remainder method,
 * so the parts are integers and always sum to exactly `total`.
 * Ties go to the earlier index, which keeps the result deterministic.
 */
export function allocate(total: number, weights: readonly number[]): number[] {
  const sum = weights.reduce((a, w) => a + w, 0);
  if (total === 0 || weights.length === 0) return weights.map(() => 0);
  if (sum === 0) {
    // nothing to weigh by: give everything to the first line
    return weights.map((_, i) => (i === 0 ? total : 0));
  }
  const T = BigInt(total);
  const S = BigInt(sum);
  const parts = weights.map((w) => (T * BigInt(w)) / S);
  const rems = weights.map((w, i) => ({ i, r: (T * BigInt(w)) % S }));
  let left = Number(T - parts.reduce((a, p) => a + p, 0n));
  rems.sort((x, y) => (y.r > x.r ? 1 : y.r < x.r ? -1 : x.i - y.i));
  for (let k = 0; left > 0; k++, left--) parts[rems[k % rems.length]!.i]! += 1n;
  return parts.map(Number);
}

const idr = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 0 });
/** Rp78.000 — integer rupiah, id-ID grouping, no space. Negative values get a leading minus sign. */
export function formatRupiah(n: number): string {
  return `${n < 0 ? '−' : ''}Rp${idr.format(Math.abs(n))}`;
}
