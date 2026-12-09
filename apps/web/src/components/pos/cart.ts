import { priceOrder, PricingError, resolveSelection, type Discount, type OrderType, type PricingResult } from '@tenant-os/domain';
import { newKey, rp, type MenuProduct, type OutletSettings } from '@/lib/sales';

export interface CartLine {
  id: string;
  productId: string;
  name: string;
  unitPrice: number;
  optionIds: string[];
  modText: string;
  qty: number;
  discount: Discount | null;
  note: string;
}
export interface Cart {
  /** idempotency for order creation: the same cart never creates two orders */
  clientRef: string;
  /** set once the server accepted the order (payment may still be pending) */
  orderId: string | null;
  label: string;
  type: OrderType;
  tableLabel: string;
  /** set when the order is a round for an open table: it is added to that table's bill */
  tableSessionId?: string | null;
  customerName: string;
  lines: CartLine[];
  discount: Discount | null;
  heldAt?: number;
}

let heldSeq = 0;
export function emptyCart(type: OrderType = 'takeaway'): Cart {
  return { clientRef: newKey(), orderId: null, label: `Baru-${(++heldSeq).toString().padStart(2, '0')}`, type, tableLabel: '', tableSessionId: null, customerName: '', lines: [], discount: null };
}

/** Name of options that change nothing are left out of the line summary (e.g. "Panas", "Normal"). */
export function lineFor(p: MenuProduct, optionIds: string[], qty = 1): CartLine {
  const sel = resolveSelection(p.price, p.groups, optionIds);
  const modText = sel.modifiers
    .filter((m) => m.priceDelta > 0 || !p.groups.find((g) => g.id === m.groupId)?.options.find((o) => o.id === m.optionId)?.isDefault)
    .map((m) => m.name + (m.priceDelta ? ` +${m.priceDelta / 1000}rb` : ''))
    .join(' · ');
  return { id: newKey(), productId: p.id, name: p.name, unitPrice: sel.unitPrice, optionIds: sel.modifiers.map((m) => m.optionId), modText, qty, discount: null, note: '' };
}
export const sameLine = (a: CartLine, b: { productId: string; optionIds: string[] }) =>
  a.productId === b.productId && a.optionIds.join() === b.optionIds.join() && !a.discount && !a.note;

export const lineGross = (l: CartLine) => l.unitPrice * l.qty;

export function priceCart(c: Cart, s: OutletSettings): { ok: true; r: PricingResult } | { ok: false; message: string } {
  if (!c.lines.length) return { ok: false, message: 'Pesanan masih kosong' };
  try {
    return { ok: true, r: priceOrder({ type: c.type, discount: c.discount, lines: c.lines.map((l) => ({ unitPrice: l.unitPrice, qty: l.qty, discount: l.discount })) }, s) };
  } catch (e) {
    return { ok: false, message: e instanceof PricingError ? e.message : 'Perhitungan gagal' };
  }
}

export const discountLabel = (d: Discount) => (d.type === 'percent' ? `${d.value}%` : rp(d.value));

/** Cart edits after the server accepted an order start a new order (the old one stays unpaid in "Pesanan"). */
export function edited(c: Cart): Cart {
  return c.orderId ? { ...c, orderId: null, clientRef: newKey() } : c;
}

export interface Stash {
  current: Cart;
  held: Cart[];
}
const key = (deviceId: string) => `tos:pos:${deviceId}`;
export function loadStash(deviceId: string): Stash | null {
  try {
    const raw = localStorage.getItem(key(deviceId));
    if (!raw) return null;
    const s = JSON.parse(raw) as Stash;
    return s && s.current && Array.isArray(s.held) ? s : null;
  } catch {
    return null;
  }
}
export function saveStash(deviceId: string, s: Stash) {
  try {
    localStorage.setItem(key(deviceId), JSON.stringify(s));
  } catch {
    /* storage full or blocked: the cart still lives in memory */
  }
}
