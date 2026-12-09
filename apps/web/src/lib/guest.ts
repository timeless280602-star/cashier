import type { ModifierGroupDef, OrderType, PricingSettings } from '@tenant-os/domain';

/** What a table/counter QR shows the guest (GET /public/so/:token). */
export interface GuestMenu {
  business: { name: string; brandColor: string };
  outlet: { name: string; address: string | null };
  table: { label: string } | null;
  orderTypes: ('dine_in' | 'takeaway')[];
  kitchenAfterPaid: boolean;
  expiryMin: number | null;
  pricing: PricingSettings;
  categories: { id: string; name: string }[];
  products: GuestProduct[];
}
export interface GuestProduct {
  id: string;
  name: string;
  description: string | null;
  categoryId: string | null;
  imageKey: string | null;
  price: number;
  isAvailable: boolean;
  groups: (ModifierGroupDef & { options: (ModifierGroupDef['options'][number] & { isDefault?: boolean })[] })[];
}

export type Stage = 'awaiting_payment' | 'queued' | 'preparing' | 'ready' | 'completed' | 'expired' | 'cancelled';
/** The guest's view of one order (GET /public/track/:token). */
export interface TrackView {
  code: string;
  number: number;
  stage: Stage;
  paymentStatus: string;
  fulfillmentStatus: string;
  kitchenAfterPaid: boolean;
  type: OrderType;
  tableLabel: string | null;
  customerName: string | null;
  note: string | null;
  business: { name: string; brandColor: string };
  outlet: { name: string; address: string | null };
  items: { name: string; qty: number; modifiers: string[]; note: string | null; status: 'pending' | 'preparing' | 'ready' | 'cancelled' }[];
  subtotal: number;
  service: number;
  tax: number;
  total: number;
  due: number;
  expiresAt: string | null;
  createdAt: string;
  completedAt: string | null;
  serverTime: string;
  trackToken?: string;
  replayed?: boolean;
}

// ---------------------------------------------------------------- this phone's recent orders
export interface MyOrder {
  track: string;
  point: string;
  code: string;
  business: string;
  at: number;
}
const KEY = 'tos:guest:orders';
const KEEP_MS = 12 * 3_600_000;

export function myOrders(): MyOrder[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? '[]') as MyOrder[];
    return Array.isArray(list) ? list.filter((o) => Date.now() - o.at < KEEP_MS) : [];
  } catch {
    return [];
  }
}
export function rememberOrder(o: MyOrder) {
  try {
    localStorage.setItem(KEY, JSON.stringify([o, ...myOrders().filter((x) => x.track !== o.track)].slice(0, 10)));
  } catch {
    /* private mode: the page still works, the list does not */
  }
}

/** A guest's name and phone are kept on their own phone only, to prefill the next order. */
const ME = 'tos:guest:me';
export function savedGuest(): { name: string; phone: string } {
  try {
    const v = JSON.parse(localStorage.getItem(ME) ?? '{}');
    return { name: typeof v.name === 'string' ? v.name : '', phone: typeof v.phone === 'string' ? v.phone : '' };
  } catch {
    return { name: '', phone: '' };
  }
}
export function saveGuest(v: { name: string; phone: string }) {
  try {
    localStorage.setItem(ME, JSON.stringify(v));
  } catch {
    /* ignore */
  }
}
