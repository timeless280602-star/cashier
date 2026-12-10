import type { OfflineFlag } from '@tenant-os/contracts';
import { formatRupiah, type ModifierGroupDef, type OrderType, type PricingSettings, type PromoRule } from '@tenant-os/domain';

export const rp = formatRupiah;

export interface MenuProduct {
  id: string;
  name: string;
  sku: string;
  description: string | null;
  categoryId: string | null;
  imageKey: string | null;
  price: number;
  isAvailable: boolean;
  groups: (ModifierGroupDef & { options: (ModifierGroupDef['options'][number] & { isDefault?: boolean })[] })[];
}
export interface OutletSettings extends PricingSettings {
  kitchenTrigger: 'on_paid' | 'on_create';
  stockTrigger: 'on_paid' | 'on_prepare';
  receiptHeader: string | null;
  receiptFooter: string | null;
  selfOrderEnabled: boolean;
  selfOrderExpiryMin: number;
  selfOrderTakeaway: boolean;
  /** Phase 8: cash sales while offline, and after how many hours a late one is flagged */
  offlineCashEnabled: boolean;
  offlineMaxHours: number;
  isDefault: boolean;
}
export interface PosMenu {
  outlet: { id: string; name: string; code: string; timezone: string };
  settings: OutletSettings;
  categories: { id: string; name: string }[];
  products: MenuProduct[];
  payments: { gateway: { code: string; methods: string[]; sandbox: boolean } | null };
  /** automatic promotions that can apply at this till (voucher-only ones come from a voucher check) */
  promotions: PromoRule[];
  loyalty: { enabled: boolean; earnPer: number };
  /** Phase 8: loaded from the device's copy because the server could not be reached */
  cached?: boolean;
  savedAt?: number;
}

/** A promotion or a points reward taken off an order. */
export interface OrderPromotionRow {
  source: 'promotion' | 'reward';
  promotionId: string | null;
  rewardId: string | null;
  voucher: boolean;
  name: string;
  amount: number;
}
export interface OrderCustomer {
  id: string;
  name: string;
  phone: string;
  points: number;
  tier: string | null;
  tierColor: string | null;
}

export type PaymentStatus = 'unpaid' | 'partially_paid' | 'paid' | 'failed' | 'partially_refunded' | 'refunded';
export type FulfillmentStatus = 'pending' | 'preparing' | 'ready' | 'completed' | 'cancelled';

export interface PaymentRow {
  id: string;
  method: 'cash' | 'qris' | 'card' | 'ewallet' | 'va';
  provider: string | null;
  status: 'pending' | 'succeeded' | 'failed' | 'expired';
  amount: number;
  tendered: number | null;
  change: number | null;
  display: { kind: 'qr' | 'qr_image' | 'va' | 'redirect'; value: string } | null;
  expiresAt: string | null;
  paidAt: string | null;
  createdAt: string;
}
export interface OrderItemRow {
  id: string;
  /** kitchen state of this line (Phase 3) */
  status: 'pending' | 'preparing' | 'ready' | 'cancelled';
  stationId: string | null;
  productId: string;
  name: string;
  sku: string;
  qty: number;
  unitPrice: number;
  modifiers: { groupId: string; groupName: string; optionId: string; name: string; priceDelta: number }[];
  note: string | null;
  discountRule: { type: 'percent' | 'amount'; value: number } | null;
  gross: number;
  itemDiscount: number;
  /** promotions and rewards on this line */
  promoDiscount?: number;
  orderDiscount: number;
  net: number;
  service: number;
  tax: number;
  total: number;
}
export interface OrderDetail {
  id: string;
  number: number;
  code: string;
  channel: 'pos' | 'self_order';
  outlet: { id: string; name: string; code: string; address: string | null; phone: string | null };
  businessDate: string;
  type: OrderType;
  tableLabel: string | null;
  customerName: string | null;
  customerPhone?: string | null;
  note: string | null;
  /** self-order: cancelled automatically when still unpaid at this time */
  expiresAt?: string | null;
  paymentStatus: PaymentStatus;
  fulfillmentStatus: FulfillmentStatus;
  sentToKitchenAt: string | null;
  tableId?: string | null;
  tableSessionId?: string | null;
  completedAt?: string | null;
  gross: number;
  itemDiscount: number;
  subtotal: number;
  /** promotions + points reward (Phase 6) */
  promoDiscount?: number;
  promotions?: OrderPromotionRow[];
  customer?: OrderCustomer | null;
  orderDiscount: number;
  orderDiscountRule: { type: 'percent' | 'amount'; value: number } | null;
  net: number;
  service: number;
  tax: number;
  total: number;
  paidTotal: number;
  refundedTotal: number;
  due: number;
  pricing: { serviceRateBp: number; taxRateBp: number; taxName: string; receiptHeader?: string | null; receiptFooter?: string | null };
  cancelledAt: string | null;
  cancelReason: string | null;
  createdAt: string;
  items: OrderItemRow[];
  payments: PaymentRow[];
  refunds: { id: string; amount: number; method: string; reason: string; createdAt: string }[];
  /** back office only (people who can read stock): cost of goods from the recipes in force when ordered */
  cogs?: { estimate: number; actual: number | null; lines: { id: string; costEstimate: number | null; cost: number | null; consumedAt: string | null }[] };
  /** Phase 8: a cash sale made while offline (pending: still on the till, not yet on the server) */
  offline?: OfflineInfo | null;
}
export interface OfflineInfo {
  ref: string | null;
  pending?: boolean;
  operator?: string;
  syncedAt?: string;
  flags?: OfflineFlag[];
  info?: { occurredAt?: string; device?: string; operator?: string; lateSync?: boolean; settledOnly?: boolean; recordedOnline?: boolean; deviceClock?: string; reviewNote?: string | null; deviceSettings?: Record<string, unknown> } | null;
  reviewedAt?: string | null;
  reviewedBy?: string | null;
}
export interface OrderListItem {
  id: string;
  number: number;
  code: string;
  channel?: 'pos' | 'self_order';
  outlet: { id: string; name: string; code: string };
  type: OrderType;
  tableLabel: string | null;
  customerName: string | null;
  paymentStatus: PaymentStatus;
  fulfillmentStatus: FulfillmentStatus;
  sentToKitchenAt: string | null;
  total: number;
  paidTotal: number;
  refundedTotal: number;
  itemSummary: string;
  createdAt: string;
  offlineRef?: string | null;
  syncFlags?: OfflineFlag[];
  syncReviewed?: boolean;
}

export const ORDER_TYPE_LABEL: Record<OrderType, string> = { dine_in: 'Dine-in', takeaway: 'Takeaway', delivery: 'Delivery', pickup: 'Pickup' };

type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';
export const PAYMENT_LABEL: Record<PaymentStatus, [string, Tone]> = {
  unpaid: ['Belum bayar', 'warning'],
  partially_paid: ['Bayar sebagian', 'warning'],
  paid: ['Lunas', 'success'],
  failed: ['Gagal bayar', 'danger'],
  partially_refunded: ['Refund sebagian', 'info'],
  refunded: ['Direfund', 'neutral'],
};
export const FULFILLMENT_LABEL: Record<FulfillmentStatus, [string, Tone]> = {
  pending: ['Menunggu dibuat', 'neutral'],
  preparing: ['Diproses', 'info'],
  ready: ['Siap diambil', 'success'],
  completed: ['Selesai', 'neutral'],
  cancelled: ['Dibatalkan', 'danger'],
};
export const NEXT_STEP: Partial<Record<FulfillmentStatus, [FulfillmentStatus, string]>> = {
  pending: ['preparing', 'Mulai buat'],
  preparing: ['ready', 'Tandai siap'],
  ready: ['completed', 'Selesaikan'],
};
export const METHOD_LABEL: Record<PaymentRow['method'], string> = { cash: 'Tunai', qris: 'QRIS', card: 'Kartu', ewallet: 'E-wallet', va: 'Virtual account' };

export const mediaUrl = (key: string, thumb = false) => `/api/v1/media/${thumb ? key.replace('.webp', '-t.webp') : key}`;
export const orderNo = (n: number) => `#${String(n).padStart(4, '0')}`;
export const pctLabel = (bp: number) => (bp / 100).toLocaleString('id-ID', { maximumFractionDigits: 2 });

export function newKey() {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
      });
}
