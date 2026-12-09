import type { PromoKind, PromoRule } from '@tenant-os/domain';
import { rp } from '@/lib/sales';

/** Phase 6: members, loyalty, promotions, vouchers and reviews as the API returns them. */

export interface TierRef {
  id: string;
  name: string;
  color: string | null;
}

export interface CustomerRow {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  tier: TierRef | null;
  points: number;
  totalSpend: number;
  visits: number;
  lastVisitAt: string | null;
  marketingOptIn: boolean;
  birthDate: string | null;
  status: 'active' | 'archived' | 'erased';
  source: 'pos' | 'self_order' | 'back_office';
  createdAt: string;
}

export interface CustomerList {
  total: number;
  page: number;
  pageSize: number;
  summary: { members: number; marketing: number; pointsOutstanding: number; spend: number; visits: number };
  items: CustomerRow[];
}

export type LedgerKind = 'earn' | 'redeem' | 'redeem_reversal' | 'clawback' | 'adjust' | 'expire' | 'referral';
export const LEDGER_LABEL: Record<LedgerKind, string> = {
  earn: 'Dapat poin',
  redeem: 'Tukar hadiah',
  redeem_reversal: 'Tukar dibatalkan',
  clawback: 'Ditarik (refund)',
  adjust: 'Koreksi manual',
  expire: 'Kedaluwarsa',
  referral: 'Bonus referral',
};

export interface Consent {
  granted: boolean;
  at: string;
  source: string;
}

export interface CustomerDetail {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  birthDate: string | null;
  note: string | null;
  homeOutlet: { id: string; name: string } | null;
  status: 'active' | 'archived' | 'erased';
  source: CustomerRow['source'];
  referralCode: string | null;
  createdAt: string;
  erasedAt: string | null;
  tier: (TierRef & { multiplierBp: number; perks: string | null }) | null;
  spend365: number;
  nextTier: { id: string; name: string; missing: number; minSpend: number } | null;
  points: number;
  lifetimePoints: number;
  lastPointsAt: string | null;
  pointsExpireAt: string | null;
  totalSpend: number;
  visits: number;
  firstVisitAt: string | null;
  lastVisitAt: string | null;
  avgSpend: number;
  consent: {
    membership: Consent | null;
    marketing: Consent | null;
    history: (Consent & { purpose: 'membership' | 'marketing' })[];
  };
  ledger: { id: number; kind: LedgerKind; points: number; balanceAfter: number; orderId: string | null; note: string | null; at: string }[];
  orders: { id: string; number: number; outlet: string; channel: 'pos' | 'self_order'; total: number; promoDiscount: number; paymentStatus: string; fulfillmentStatus: string; createdAt: string }[];
  referredBy: { id: string; name: string } | null;
  referred: { id: string; name: string; status: 'pending' | 'rewarded'; at: string }[];
  reviews: { product: string; rating: number; comment: string | null; hidden: boolean; at: string }[];
}

export interface SegmentRules {
  tierIds?: string[];
  minVisits?: number;
  minSpend?: number;
  activeWithinDays?: number;
  inactiveForDays?: number;
  birthdayMonth?: number;
  marketingOnly?: boolean;
  minPoints?: number;
  homeOutletId?: string;
}
export interface Segment {
  id: string;
  name: string;
  rules: SegmentRules;
  count?: number;
}

export interface LoyaltySettings {
  enabled: boolean;
  earnPer: number;
  expiryMonths: number | null;
  referralEnabled: boolean;
  referrerBonus: number;
  refereeBonus: number;
}
export interface Tier {
  id: string;
  name: string;
  minSpend: number;
  earnMultiplierBp: number;
  perks: string | null;
  color: string | null;
  status: 'active' | 'archived';
  members: number;
}
export interface Reward {
  id: string;
  name: string;
  kind: 'amount' | 'free_item';
  pointsCost: number;
  value: number;
  productId: string | null;
  product: string | null;
  status: 'active' | 'archived';
  sortOrder: number;
  redeemed90d: number;
}
export interface LoyaltyProgram {
  settings: LoyaltySettings;
  members: number;
  pointsOutstanding: number;
  tiers: Tier[];
  untiered: number;
  rewards: Reward[];
}

/** The member attached to a POS cart: what the till may see (masked number). */
export interface PosMember {
  id: string;
  name: string;
  phone: string;
  tier: { id: string; name: string; color: string | null; multiplierBp: number } | null;
  points: number;
  visits: number;
  lastVisitAt: string | null;
  birthdayToday: boolean;
  loyaltyEnabled: boolean;
  rewards: { id: string; name: string; kind: 'amount' | 'free_item'; pointsCost: number; value: number; productId: string | null; affordable: boolean }[];
}
export interface MemberHit {
  id: string;
  name: string;
  phone: string;
  tier: { name: string; color: string | null } | null;
  points: number;
  visits: number;
  lastVisitAt: string | null;
}
export interface VoucherCheck {
  voucherId: string;
  code: string;
  rule: PromoRule;
  remaining: number | null;
}

export type PromoState = 'active' | 'scheduled' | 'ended' | 'paused' | 'archived';
export interface Promotion extends PromoRule {
  description: string | null;
  status: 'active' | 'paused' | 'archived';
  state: PromoState;
  createdAt: string;
  updatedAt: string;
  voucherCount?: number;
  last30?: { orders: number; discount: number };
}
export interface PromotionDetail extends Promotion {
  vouchers: { count: number; used: number };
  totals: { orders: number; discount: number; sales: number };
  recent: { orderId: string; number: number; outlet: string; date: string; amount: number; total: number; paymentStatus: string }[];
}
export interface Voucher {
  id: string;
  code: string;
  promotionId: string;
  usageLimit: number | null;
  usedCount: number;
  perCustomerLimit: number | null;
  startsOn: string | null;
  endsOn: string | null;
  active: boolean;
  batch: string | null;
  createdAt: string;
  promotion?: { id: string; name: string; kind: PromoKind; value: number; status: string };
  state?: 'active' | 'inactive' | 'used_up' | 'expired';
}

export interface ReviewSummary {
  days: number;
  items: { count: number; avg: number | null };
  visits: { count: number; avg: number | null };
  products: { productId: string; name: string; count: number; avg: number; hidden: number; distribution: number[] }[];
}
export interface ReviewRow {
  id: string;
  kind: 'product';
  productId: string;
  product: string;
  outlet: string;
  rating: number;
  comment: string | null;
  hidden: { at: string; reason: string | null } | null;
  order: { id: string; number: number; name: string | null; table: string | null } | null;
  visit: { id: string; rating: number; comment: string | null; hidden: boolean } | null;
  createdAt: string;
}

export const PROMO_KIND_LABEL: Record<PromoKind, string> = {
  order_percent: 'Potongan % pesanan',
  order_amount: 'Potongan Rp pesanan',
  item_percent: 'Potongan % menu',
  item_amount: 'Potongan Rp per menu',
  buy_x_get_y: 'Beli X gratis Y',
};

export const PROMO_STATE_LABEL: Record<PromoState, [string, 'success' | 'info' | 'neutral' | 'warning']> = {
  active: ['Berjalan', 'success'],
  scheduled: ['Terjadwal', 'info'],
  ended: ['Selesai', 'neutral'],
  paused: ['Dijeda', 'warning'],
  archived: ['Arsip', 'neutral'],
};

export const DAY_SHORT = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];

/** "20% (maks. Rp20.000)", "Rp10.000", "Beli 2 gratis 1" */
export function promoValue(p: Pick<PromoRule, 'kind' | 'value' | 'maxDiscount' | 'buyQty' | 'getQty'>) {
  switch (p.kind) {
    case 'order_percent':
    case 'item_percent':
      return `${p.value}%${p.maxDiscount ? ` (maks. ${rp(p.maxDiscount)})` : ''}`;
    case 'order_amount':
      return rp(p.value);
    case 'item_amount':
      return `${rp(p.value)}/item`;
    case 'buy_x_get_y':
      return `Beli ${p.buyQty} gratis ${p.getQty}${p.value < 100 ? ` (${p.value}%)` : ''}`;
  }
}

/** Plain-language conditions of a promotion, for the list and the inspector. */
export function promoConditions(
  p: PromoRule,
  names: { products?: Map<string, string>; categories?: Map<string, string>; outlets?: Map<string, string>; tiers?: Map<string, string> } = {},
): string[] {
  const out: string[] = [];
  const list = (ids: string[], m?: Map<string, string>) => ids.map((id) => m?.get(id) ?? '…').join(', ');
  if (p.productIds.length || p.categoryIds.length)
    out.push(['Untuk', p.categoryIds.length ? `kategori ${list(p.categoryIds, names.categories)}` : '', p.productIds.length ? `menu ${list(p.productIds, names.products)}` : ''].filter(Boolean).join(' '));
  if (p.minSubtotal) out.push(`Min. belanja ${rp(p.minSubtotal)}`);
  if (p.daysOfWeek.length && p.daysOfWeek.length < 7) out.push(p.daysOfWeek.map((d) => DAY_SHORT[d]).join(', '));
  if (p.timeStart && p.timeEnd) out.push(`${p.timeStart}–${p.timeEnd}`);
  if (p.startsOn || p.endsOn) out.push([p.startsOn ? `mulai ${p.startsOn}` : '', p.endsOn ? `s.d. ${p.endsOn}` : ''].filter(Boolean).join(' '));
  if (p.orderTypes.length) out.push(p.orderTypes.map((t) => ({ dine_in: 'Dine-in', takeaway: 'Takeaway', delivery: 'Delivery', pickup: 'Pickup' })[t]).join('/'));
  if (p.channels.length === 1) out.push(p.channels[0] === 'pos' ? 'Hanya di kasir' : 'Hanya pesan via QR');
  if (p.outletIds.length) out.push(`Outlet ${list(p.outletIds, names.outlets)}`);
  if (p.tierIds.length) out.push(`Tier ${list(p.tierIds, names.tiers)}`);
  else if (p.memberOnly) out.push('Khusus member');
  if (p.voucherOnly) out.push('Pakai kode voucher');
  if (!p.stackable) out.push('Tidak digabung');
  return out;
}

export const stars = (n: number) => '★★★★★'.slice(0, Math.round(n)) + '☆☆☆☆☆'.slice(0, 5 - Math.round(n));
