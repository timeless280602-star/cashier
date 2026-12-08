import { allocate, MAX_QTY, MAX_UNIT_PRICE, mulDivRound } from './money';

/**
 * The one pricing function. The POS runs it to show totals (also offline), the API runs it
 * again on the same input before saving the order, and refuses the order if the two differ.
 *
 * Order of operations (outlet settings decide the rates, never hard-coded):
 *   1. line gross        = unit price (base + modifiers) × qty
 *   2. item discount     = percent or fixed amount per line, capped at the line gross
 *   3. subtotal          = Σ (gross − item discount)
 *   4. order discount    = percent or fixed amount on the subtotal, capped at the subtotal
 *   5. net               = subtotal − order discount
 *   6. service charge    = net × service rate, only for the order types the outlet lists
 *   7. tax (e.g. PBJT)   = (net [+ service, if the outlet says so]) × tax rate
 *   8. total             = net + service + tax
 * Each order-level amount is rounded once (half up) and then split across lines with the
 * largest-remainder method, so line amounts always add up to the order amounts exactly.
 */

export const ORDER_TYPES = ['dine_in', 'takeaway', 'delivery', 'pickup'] as const;
export type OrderType = (typeof ORDER_TYPES)[number];

export interface Discount {
  type: 'percent' | 'amount';
  /** percent: whole percent 1–100; amount: minor units > 0 */
  value: number;
}

export interface PricingSettings {
  taxEnabled: boolean;
  taxName: string;
  /** basis points: 1000 = 10% */
  taxRateBp: number;
  /** true: tax is computed on net + service; false: on net only */
  taxIncludesService: boolean;
  serviceEnabled: boolean;
  serviceRateBp: number;
  serviceOrderTypes: OrderType[];
}

export const DEFAULT_PRICING_SETTINGS: PricingSettings = {
  taxEnabled: true,
  taxName: 'PBJT',
  taxRateBp: 1000,
  taxIncludesService: true,
  serviceEnabled: true,
  serviceRateBp: 500,
  serviceOrderTypes: ['dine_in'],
};

export interface PricingLineInput {
  unitPrice: number;
  qty: number;
  discount?: Discount | null;
}

export interface PricingInput {
  type: OrderType;
  lines: PricingLineInput[];
  discount?: Discount | null;
}

export interface PricedLine {
  gross: number;
  itemDiscount: number;
  orderDiscount: number;
  net: number;
  service: number;
  tax: number;
  total: number;
}

export interface PricingResult {
  lines: PricedLine[];
  itemCount: number;
  gross: number;
  itemDiscount: number;
  subtotal: number;
  orderDiscount: number;
  net: number;
  service: number;
  tax: number;
  total: number;
  /** rates actually applied (0 when off), kept with the order as a snapshot */
  applied: { serviceRateBp: number; taxRateBp: number; taxName: string; taxIncludesService: boolean };
}

export class PricingError extends Error {
  constructor(
    readonly code: 'INVALID_QTY' | 'INVALID_PRICE' | 'INVALID_DISCOUNT' | 'DISCOUNT_TOO_LARGE' | 'EMPTY_ORDER' | 'INVALID_SETTINGS',
    message: string,
    readonly lineIndex?: number,
  ) {
    super(message);
  }
}

/** Amount a discount takes off `base`. Throws when the discount is malformed or exceeds the base. */
export function discountAmount(d: Discount | null | undefined, base: number, lineIndex?: number): number {
  if (!d) return 0;
  if (!Number.isInteger(d.value) || d.value <= 0) throw new PricingError('INVALID_DISCOUNT', 'Nilai diskon harus lebih dari 0', lineIndex);
  if (d.type === 'percent') {
    if (d.value > 100) throw new PricingError('INVALID_DISCOUNT', 'Diskon persen maksimal 100%', lineIndex);
    return mulDivRound(base, d.value, 100);
  }
  if (d.type === 'amount') {
    if (d.value > base) throw new PricingError('DISCOUNT_TOO_LARGE', 'Diskon melebihi nilai yang didiskon. Total tidak boleh negatif.', lineIndex);
    return d.value;
  }
  throw new PricingError('INVALID_DISCOUNT', 'Jenis diskon tidak dikenal', lineIndex);
}

function checkSettings(s: PricingSettings) {
  const ok = (bp: number) => Number.isInteger(bp) && bp >= 0 && bp <= 10_000;
  if (!ok(s.taxRateBp) || !ok(s.serviceRateBp)) throw new PricingError('INVALID_SETTINGS', 'Tarif pajak/service tidak valid');
}

export function priceOrder(input: PricingInput, settings: PricingSettings): PricingResult {
  checkSettings(settings);
  if (input.lines.length === 0) throw new PricingError('EMPTY_ORDER', 'Pesanan masih kosong');

  const gross: number[] = [];
  const itemDisc: number[] = [];
  input.lines.forEach((l, i) => {
    if (!Number.isInteger(l.qty) || l.qty < 1 || l.qty > MAX_QTY) throw new PricingError('INVALID_QTY', `Jumlah harus 1–${MAX_QTY}`, i);
    if (!Number.isInteger(l.unitPrice) || l.unitPrice < 0 || l.unitPrice > MAX_UNIT_PRICE) throw new PricingError('INVALID_PRICE', 'Harga tidak valid', i);
    const g = l.unitPrice * l.qty;
    gross.push(g);
    itemDisc.push(discountAmount(l.discount, g, i));
  });
  const afterItem = gross.map((g, i) => g - itemDisc[i]!);
  const subtotal = afterItem.reduce((a, b) => a + b, 0);
  const orderDiscount = discountAmount(input.discount, subtotal);
  const orderDiscLines = allocate(orderDiscount, afterItem);
  const netLines = afterItem.map((v, i) => v - orderDiscLines[i]!);
  const net = subtotal - orderDiscount;

  const serviceRateBp = settings.serviceEnabled && settings.serviceOrderTypes.includes(input.type) ? settings.serviceRateBp : 0;
  const service = mulDivRound(net, serviceRateBp, 10_000);
  const serviceLines = allocate(service, netLines);

  const taxRateBp = settings.taxEnabled ? settings.taxRateBp : 0;
  const taxBase = net + (settings.taxIncludesService ? service : 0);
  const tax = mulDivRound(taxBase, taxRateBp, 10_000);
  const taxLines = allocate(
    tax,
    netLines.map((v, i) => v + (settings.taxIncludesService ? serviceLines[i]! : 0)),
  );

  const lines: PricedLine[] = input.lines.map((_, i) => ({
    gross: gross[i]!,
    itemDiscount: itemDisc[i]!,
    orderDiscount: orderDiscLines[i]!,
    net: netLines[i]!,
    service: serviceLines[i]!,
    tax: taxLines[i]!,
    total: netLines[i]! + serviceLines[i]! + taxLines[i]!,
  }));

  return {
    lines,
    itemCount: input.lines.reduce((a, l) => a + l.qty, 0),
    gross: gross.reduce((a, b) => a + b, 0),
    itemDiscount: itemDisc.reduce((a, b) => a + b, 0),
    subtotal,
    orderDiscount,
    net,
    service,
    tax,
    total: net + service + tax,
    applied: { serviceRateBp, taxRateBp, taxName: settings.taxName, taxIncludesService: settings.taxIncludesService },
  };
}

/** Percent label from basis points: 1000 → "10", 1250 → "12,5". */
export function bpLabel(bp: number): string {
  return (bp / 100).toLocaleString('id-ID', { maximumFractionDigits: 2 });
}
