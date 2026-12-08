/** BigInt money columns → JSON numbers. Every amount we store is far below 2^53. */
export function toNum(v: bigint | number | null | undefined): number {
  if (v === null || v === undefined) return 0;
  const n = typeof v === 'bigint' ? Number(v) : v;
  if (!Number.isSafeInteger(n)) throw new Error('money value out of safe range');
  return n;
}
