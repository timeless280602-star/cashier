import { allocate, MAX_QTY, MAX_UNIT_PRICE, mulDivRound } from './money';
import { applyPromotions, type AppliedPromo, type PromoContext, type PromoRule } from './promotions';

/**
 * The one pricing function. The POS runs it to show totals (also offline), the API runs it
 * again on the same input before saving the order, and refuses the order if the two differ.
 *
 * Order of operations (outlet settings decide the rates, never hard-coded):
 *   1. line gross        = unit price (base + modifiers) × qty
 *   2. item discount     = percent or fixed amount per line, capped at the line gross
 *   3. subtotal          = Σ (gross − item discount)
 *   4. promotions        = automatic promotions and the voucher (see promotions.ts), on what is left per line
 *   5. reward            = a loyalty reward traded for points, on what is left after promotions
 *   6. order discount    = manual percent or fixed amount on what is left, capped at it
 *   7. net               = subtotal − promotions − reward − order discount (never below 0)
 *   8. service charge    = net × service rate, only for the order types the outlet lists
 *   9. tax (e.g. PBJT)   = (net [+ service, if the outlet says so]) × tax rate
 *  10. total             = net + service + tax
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

/** A loyalty reward traded for points: a fixed amount off the order, or one unit of a product free. */
export interface RewardApply {
  id: string;
  name: string;
  kind: 'amount' | 'free_item';
  /** amount: minor units off */
  value: number;
  /** free_item: the product of which one unit becomes free */
  productId?: string | null;
}

export interface PricingPromoInput {
  rules: PromoRule[];
  ctx: PromoContext;
  /** product and category of each pricing line, same order */
  lines: { productId: string; categoryId: string | null }[];
  reward?: RewardApply | null;
}

export interface PricingInput {
  type: OrderType;
  lines: PricingLineInput[];
  discount?: Discount | null;
  promo?: PricingPromoInput | null;
  /**
   * Promotion amounts already decided per line (re-pricing a split or merged bill keeps what each line got
   * when it was ordered). Ignored when `promo` is given. Each is capped at what is left of the line.
   */
  fixedPromo?: number[] | null;
}

export interface PricedLine {
  gross: number;
  itemDiscount: number;
  /** promotions + reward on this line */
  promoDiscount: number;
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
  /** promotions + reward */
  promoDiscount: number;
  promotions: AppliedPromo[];
  reward: { id: string; name: string; amount: number; lines: number[] } | null;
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
    readonly code: 'INVALID_QTY' | 'INVALID_PRICE' | 'INVALID_DISCOUNT' | 'DISCOUNT_TOO_LARGE' | 'EMPTY_ORDER' | 'INVALID_SETTINGS' | 'REWARD_NOT_APPLICABLE',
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

  // promotions and the loyalty reward work on what is left of each line
  const pr = input.promo;
  if (pr && pr.lines.length !== input.lines.length) throw new PricingError('INVALID_SETTINGS', 'Data promo tidak cocok dengan pesanan');
  const promo = pr
    ? applyPromotions(
        pr.rules,
        pr.ctx,
        input.lines.map((l, i) => ({ productId: pr.lines[i]!.productId, categoryId: pr.lines[i]!.categoryId, unitPrice: l.unitPrice, qty: l.qty, base: afterItem[i]! })),
      )
    : null;
  const fixed = !pr && input.fixedPromo ? input.fixedPromo : null;
  if (fixed && fixed.length !== input.lines.length) throw new PricingError('INVALID_SETTINGS', 'Data promo tidak cocok dengan pesanan');
  if (fixed?.some((v) => !Number.isInteger(v) || v < 0)) throw new PricingError('INVALID_DISCOUNT', 'Potongan promo tidak valid');
  const afterPromo = afterItem.map((v, i) => v - (promo ? promo.lines[i]! : fixed ? Math.min(fixed[i]!, v) : 0));
  const reward = pr?.reward ? rewardLines(pr.reward, input.lines, pr.lines, afterPromo) : null;
  const afterReward = afterPromo.map((v, i) => v - (reward?.lines[i] ?? 0));
  const promoLines = afterItem.map((v, i) => v - afterReward[i]!);
  const promoDiscount = promoLines.reduce((a, b) => a + b, 0);

  const orderBase = subtotal - promoDiscount;
  const orderDiscount = discountAmount(input.discount, orderBase);
  const orderDiscLines = allocate(orderDiscount, afterReward);
  const netLines = afterReward.map((v, i) => v - orderDiscLines[i]!);
  const net = orderBase - orderDiscount;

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
    promoDiscount: promoLines[i]!,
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
    promoDiscount,
    promotions: promo?.applied ?? [],
    reward,
    orderDiscount,
    net,
    service,
    tax,
    total: net + service + tax,
    applied: { serviceRateBp, taxRateBp, taxName: settings.taxName, taxIncludesService: settings.taxIncludesService },
  };
}

function rewardLines(r: RewardApply, lines: PricingLineInput[], meta: { productId: string }[], left: number[]) {
  const out = left.map(() => 0);
  if (r.kind === 'amount') {
    const base = left.reduce((a, b) => a + b, 0);
    if (!Number.isInteger(r.value) || r.value <= 0) throw new PricingError('INVALID_DISCOUNT', 'Nilai hadiah tidak valid');
    const amount = Math.min(r.value, base);
    if (amount <= 0) throw new PricingError('REWARD_NOT_APPLICABLE', 'Tidak ada sisa tagihan untuk hadiah ini');
    return { id: r.id, name: r.name, amount, lines: allocate(amount, left) };
  }
  // one unit of the product free: the unit with the most value left
  let best = -1;
  let unit = 0;
  lines.forEach((l, i) => {
    if (meta[i]!.productId !== r.productId || left[i]! <= 0) return;
    const u = Math.min(left[i]!, mulDivRound(left[i]!, 1, l.qty));
    if (u > unit) {
      unit = u;
      best = i;
    }
  });
  if (best < 0 || unit <= 0) throw new PricingError('REWARD_NOT_APPLICABLE', 'Tambahkan menu hadiahnya ke pesanan dulu');
  out[best] = unit;
  return { id: r.id, name: r.name, amount: unit, lines: out };
}

/** Percent label from basis points: 1000 → "10", 1250 → "12,5". */
export function bpLabel(bp: number): string {
  return (bp / 100).toLocaleString('id-ID', { maximumFractionDigits: 2 });
}
