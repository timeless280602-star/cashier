import { allocate, mulDivRound } from './money';
import type { OrderType } from './pricing';

/**
 * Promotion engine. Pure, shared by the POS (offline totals), the guest self-order page and the API,
 * which prices again and refuses the order when the totals differ.
 *
 * Rules that decide which promotions an order gets:
 *   - A promotion applies only when every condition holds (outlet, channel, order type, member/tier,
 *     day of week, time window, date range, minimum subtotal, targeted items in the cart).
 *   - A voucher-only promotion applies only with its voucher; an entered voucher always applies when
 *     its conditions hold.
 *   - Stackable promotions combine, in priority order (lower number first; on a tie item promotions
 *     before order promotions). An exclusive promotion applies alone. The engine takes whichever option gives the guest the larger discount; with a
 *     voucher entered, only options containing the voucher count.
 *   - Every discount is taken from what is left of each line after the discounts before it, so a
 *     line (and the order) can never go below Rp0.
 */

export const PROMO_KINDS = ['order_percent', 'order_amount', 'item_percent', 'item_amount', 'buy_x_get_y'] as const;
export type PromoKind = (typeof PROMO_KINDS)[number];
export const PROMO_CHANNELS = ['pos', 'self_order'] as const;
export type PromoChannel = (typeof PROMO_CHANNELS)[number];

export interface PromoRule {
  id: string;
  name: string;
  kind: PromoKind;
  /** percent kinds and buy_x_get_y: whole percent 1–100 (100 = free); amount kinds: minor units */
  value: number;
  /** cap for percent kinds, minor units */
  maxDiscount?: number | null;
  /** buy_x_get_y: buy this many targeted units ... */
  buyQty?: number | null;
  /** ... and this many of the cheapest in each group get `value` percent off */
  getQty?: number | null;
  /** lower applies first */
  priority: number;
  /** false: exclusive, never combined with another promotion */
  stackable: boolean;
  /** item kinds and buy_x_get_y: targeted products/categories; both empty = every product */
  productIds: string[];
  categoryIds: string[];
  minSubtotal?: number | null;
  /** empty = every order type / channel / outlet / day */
  orderTypes: OrderType[];
  channels: PromoChannel[];
  outletIds: string[];
  /** 0 = Sunday … 6 = Saturday, in the outlet's time zone */
  daysOfWeek: number[];
  /** "HH:MM" local; end exclusive; a window may run past midnight (22:00–02:00) */
  timeStart?: string | null;
  timeEnd?: string | null;
  /** inclusive local dates YYYY-MM-DD */
  startsOn?: string | null;
  endsOn?: string | null;
  memberOnly: boolean;
  /** non-empty: only members of these tiers */
  tierIds: string[];
  voucherOnly: boolean;
}

export interface PromoClock {
  /** local date YYYY-MM-DD */
  date: string;
  /** 0 = Sunday */
  day: number;
  /** minutes since local midnight */
  minutes: number;
}

export interface PromoContext {
  outletId: string;
  channel: PromoChannel;
  type: OrderType;
  clock: PromoClock;
  member: { tierId: string | null } | null;
  /** the promotion unlocked by the voucher entered for this order, if any */
  voucherPromoId?: string | null;
}

export interface PromoLineInput {
  productId: string;
  categoryId: string | null;
  unitPrice: number;
  qty: number;
  /** value left on the line before promotions (gross − manual item discount) */
  base: number;
}

export interface AppliedPromo {
  promotionId: string;
  name: string;
  kind: PromoKind;
  amount: number;
  /** per input line, sums to `amount` */
  lines: number[];
  voucher: boolean;
}

export interface PromoOutcome {
  applied: AppliedPromo[];
  /** promotion discount per line */
  lines: number[];
  total: number;
}

const EMPTY = (n: number): PromoOutcome => ({ applied: [], lines: new Array(n).fill(0), total: 0 });

export function clockAt(at: Date, timeZone: string): PromoClock {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hourCycle: 'h23',
  }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    day: days.indexOf(get('weekday')),
    minutes: Number(get('hour')) * 60 + Number(get('minute')),
  };
}

const hm = (s: string) => {
  const [h, m] = s.split(':').map(Number);
  return h! * 60 + m!;
};

/** Window check that also handles windows past midnight; returns false for a window of zero length. */
function inWindow(minutes: number, start: string, end: string): boolean {
  const a = hm(start);
  const b = hm(end);
  if (a === b) return false;
  return a < b ? minutes >= a && minutes < b : minutes >= a || minutes < b;
}

export function targets(rule: Pick<PromoRule, 'productIds' | 'categoryIds'>, line: Pick<PromoLineInput, 'productId' | 'categoryId'>): boolean {
  if (!rule.productIds.length && !rule.categoryIds.length) return true;
  return rule.productIds.includes(line.productId) || (!!line.categoryId && rule.categoryIds.includes(line.categoryId));
}

const isItemKind = (k: PromoKind) => k === 'item_percent' || k === 'item_amount' || k === 'buy_x_get_y';

export type PromoBlock =
  | 'outlet'
  | 'channel'
  | 'order_type'
  | 'member'
  | 'tier'
  | 'day'
  | 'time'
  | 'not_started'
  | 'ended'
  | 'voucher'
  | 'min_subtotal'
  | 'no_items'
  | 'no_discount';

/** Why a promotion does not apply right now (null: it applies). The subtotal is before promotions. */
export function promoBlock(rule: PromoRule, ctx: PromoContext, lines: readonly PromoLineInput[], subtotal: number): PromoBlock | null {
  if (rule.outletIds.length && !rule.outletIds.includes(ctx.outletId)) return 'outlet';
  if (rule.channels.length && !rule.channels.includes(ctx.channel)) return 'channel';
  if (rule.orderTypes.length && !rule.orderTypes.includes(ctx.type)) return 'order_type';
  if (rule.startsOn && ctx.clock.date < rule.startsOn) return 'not_started';
  if (rule.endsOn && ctx.clock.date > rule.endsOn) return 'ended';
  if (rule.daysOfWeek.length && !rule.daysOfWeek.includes(ctx.clock.day)) return 'day';
  if (rule.timeStart && rule.timeEnd && !inWindow(ctx.clock.minutes, rule.timeStart, rule.timeEnd)) return 'time';
  if ((rule.memberOnly || rule.tierIds.length) && !ctx.member) return 'member';
  if (rule.tierIds.length && (!ctx.member?.tierId || !rule.tierIds.includes(ctx.member.tierId))) return 'tier';
  if (rule.voucherOnly && ctx.voucherPromoId !== rule.id) return 'voucher';
  if (rule.minSubtotal && subtotal < rule.minSubtotal) return 'min_subtotal';
  if (isItemKind(rule.kind) && !lines.some((l) => targets(rule, l))) return 'no_items';
  if (rule.kind === 'buy_x_get_y') {
    const units = lines.filter((l) => targets(rule, l)).reduce((a, l) => a + l.qty, 0);
    if (units < (rule.buyQty ?? 1) + (rule.getQty ?? 1)) return 'no_items';
  }
  return null;
}

export const PROMO_BLOCK_TEXT: Record<PromoBlock, string> = {
  outlet: 'Tidak berlaku di outlet ini',
  channel: 'Tidak berlaku untuk kanal ini',
  order_type: 'Tidak berlaku untuk jenis pesanan ini',
  member: 'Khusus member',
  tier: 'Khusus tier tertentu',
  day: 'Tidak berlaku hari ini',
  time: 'Di luar jam promo',
  not_started: 'Promo belum mulai',
  ended: 'Promo sudah berakhir',
  voucher: 'Butuh kode voucher',
  min_subtotal: 'Belum mencapai minimum belanja',
  no_items: 'Menu promo belum ada di pesanan',
  no_discount: 'Tidak ada potongan untuk pesanan ini',
};

/** Discount of one rule on what is left of each line. Every part is capped at what is left. */
export function ruleDiscount(rule: PromoRule, lines: readonly PromoLineInput[], left: readonly number[]): number[] {
  const out = lines.map(() => 0);
  const pct = Math.min(100, Math.max(0, rule.value));
  switch (rule.kind) {
    case 'order_percent':
    case 'order_amount': {
      const base = left.reduce((a, b) => a + b, 0);
      if (base <= 0) return out;
      let amount = rule.kind === 'order_percent' ? mulDivRound(base, pct, 100) : Math.min(rule.value, base);
      if (rule.kind === 'order_percent' && rule.maxDiscount) amount = Math.min(amount, rule.maxDiscount);
      return allocate(amount, left as number[]);
    }
    case 'item_percent': {
      lines.forEach((l, i) => {
        if (targets(rule, l)) out[i] = mulDivRound(left[i]!, pct, 100);
      });
      const sum = out.reduce((a, b) => a + b, 0);
      if (rule.maxDiscount && sum > rule.maxDiscount) return allocate(rule.maxDiscount, out);
      return out;
    }
    case 'item_amount': {
      lines.forEach((l, i) => {
        if (targets(rule, l)) out[i] = Math.min(left[i]!, rule.value * l.qty);
      });
      return out;
    }
    case 'buy_x_get_y': {
      const buy = Math.max(1, rule.buyQty ?? 1);
      const get = Math.max(1, rule.getQty ?? 1);
      // every targeted unit, dearest first; in each full group of buy+get, the last `get` units are discounted
      const units: { i: number; price: number }[] = [];
      lines.forEach((l, i) => {
        if (targets(rule, l)) for (let k = 0; k < l.qty; k++) units.push({ i, price: l.unitPrice });
      });
      units.sort((a, b) => b.price - a.price || a.i - b.i);
      const free = lines.map(() => 0);
      const group = buy + get;
      for (let g = 0; g + group <= units.length; g += group) for (let k = g + buy; k < g + group; k++) free[units[k]!.i]! += 1;
      lines.forEach((l, i) => {
        if (free[i]) out[i] = Math.min(left[i]!, mulDivRound(left[i]!, free[i]! * pct, l.qty * 100));
      });
      return out;
    }
  }
}

function run(rules: readonly PromoRule[], lines: readonly PromoLineInput[], voucherId: string | null | undefined): PromoOutcome {
  const left = lines.map((l) => l.base);
  const applied: AppliedPromo[] = [];
  for (const r of rules) {
    const d = ruleDiscount(r, lines, left);
    const amount = d.reduce((a, b) => a + b, 0);
    if (amount <= 0) continue;
    d.forEach((v, i) => (left[i]! -= v));
    applied.push({ promotionId: r.id, name: r.name, kind: r.kind, amount, lines: d, voucher: r.id === voucherId });
  }
  const per = lines.map((l, i) => l.base - left[i]!);
  return { applied, lines: per, total: per.reduce((a, b) => a + b, 0) };
}

/** On equal priority, item promotions come before order promotions (the usual till order), then by id so
 * every device and the server apply them in the same order. */
const KIND_ORDER: Record<PromoKind, number> = { buy_x_get_y: 0, item_percent: 1, item_amount: 2, order_percent: 3, order_amount: 4 };
const byPriority = (a: PromoRule, b: PromoRule) =>
  a.priority - b.priority || KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Best promotion set for the order. `lines[].base` must already be net of manual item discounts.
 */
export function applyPromotions(rules: readonly PromoRule[], ctx: PromoContext, lines: readonly PromoLineInput[]): PromoOutcome {
  if (!lines.length || !rules.length) return EMPTY(lines.length);
  for (const l of lines) if (!Number.isInteger(l.base) || l.base < 0) throw new RangeError('line base must be a non-negative integer');
  const subtotal = lines.reduce((a, l) => a + l.base, 0);
  const eligible = rules.filter((r) => promoBlock(r, ctx, lines, subtotal) === null).sort(byPriority);
  if (!eligible.length) return EMPTY(lines.length);

  const voucher = ctx.voucherPromoId ? eligible.find((r) => r.id === ctx.voucherPromoId) ?? null : null;
  const options: PromoOutcome[] = [];
  if (voucher && !voucher.stackable) options.push(run([voucher], lines, voucher.id));
  else {
    options.push(run(eligible.filter((r) => r.stackable), lines, voucher?.id));
    if (!voucher) for (const r of eligible.filter((x) => !x.stackable)) options.push(run([r], lines, null));
  }
  // largest discount wins; on a tie the earlier option (stackable set first, then by priority)
  let best = options[0]!;
  for (const o of options.slice(1)) if (o.total > best.total) best = o;
  return best.total > 0 ? best : EMPTY(lines.length);
}

// ---------------------------------------------------------------- loyalty

export interface LoyaltyRules {
  enabled: boolean;
  /** one point for every this many minor units of net spend (after discounts, before tax/service) */
  earnPer: number;
  /** what one point is worth when traded for a discount reward is set per reward; this is display only */
  pointValue?: number;
}

/** Points earned on a paid order: floor(net / earnPer) × tier multiplier (basis points, 10000 = 1×), floored. */
export function pointsEarned(net: number, rules: LoyaltyRules, multiplierBp = 10_000): number {
  if (!rules.enabled || rules.earnPer <= 0 || net <= 0) return 0;
  const base = Math.floor(net / rules.earnPer);
  return Math.floor((base * Math.max(0, multiplierBp)) / 10_000);
}

/** Points taken back for a refund: the share of the earned points that the refund is of the order total, rounded down. */
export function pointsClawback(earned: number, refunded: number, total: number): number {
  if (earned <= 0 || refunded <= 0 || total <= 0) return 0;
  if (refunded >= total) return earned;
  return Math.floor((earned * refunded) / total);
}

export interface TierRule {
  id: string;
  name: string;
  /** spend in the last 365 days needed for the tier, minor units */
  minSpend: number;
}

/** Highest tier whose minimum the spend reaches (null when none, e.g. no tier at Rp0). */
export function tierFor<T extends TierRule>(tiers: readonly T[], spend: number): T | null {
  let best: T | null = null;
  for (const t of tiers) if (spend >= t.minSpend && (!best || t.minSpend > best.minSpend)) best = t;
  return best;
}

/** Next tier above the current spend and how much is still missing. */
export function nextTier<T extends TierRule>(tiers: readonly T[], spend: number): { tier: T; missing: number } | null {
  const above = tiers.filter((t) => t.minSpend > spend).sort((a, b) => a.minSpend - b.minSpend);
  return above[0] ? { tier: above[0], missing: above[0].minSpend - spend } : null;
}

/**
 * Indonesian mobile numbers in one form: +62 followed by digits. "0812-3456-789", "62812…", "+62 812…"
 * and "812…" all become "+62812…". Returns null for anything that is not a plausible number.
 */
export function normalizePhone(raw: string): string | null {
  const s = raw.replace(/[\s().-]/g, '');
  let digits: string;
  if (/^\+62\d+$/.test(s)) digits = s.slice(3);
  else if (/^62\d+$/.test(s)) digits = s.slice(2);
  else if (/^0\d+$/.test(s)) digits = s.slice(1);
  else if (/^8\d+$/.test(s)) digits = s;
  else return null;
  if (!/^[2-9]\d{7,12}$/.test(digits)) return null;
  return `+62${digits}`;
}

/** "+6281234567890" → "0812-3456-7890" */
export function formatPhone(p: string | null | undefined): string {
  if (!p) return '';
  const local = p.startsWith('+62') ? `0${p.slice(3)}` : p;
  return local.replace(/^(\d{4})(\d{4})(\d+)$/, '$1-$2-$3');
}

/** "+6281234567890" → "0812••••890" */
export function maskPhone(p: string | null | undefined): string | null {
  if (!p) return null;
  const local = p.startsWith('+62') ? `0${p.slice(3)}` : p;
  return `${local.slice(0, 4)}••••${local.slice(-3)}`;
}
