import { clockAt, priceOrder, PricingError, PROMO_BLOCK_TEXT, promoBlock, resolveSelection, type Discount, type OrderType, type PricingResult, type PromoRule } from '@tenant-os/domain';
import type { PosMember } from '@/lib/customers';
import { newKey, rp, type MenuProduct, type PosMenu } from '@/lib/sales';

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
  /** Phase 6: the member on this order (masked number), a voucher that was checked, and a points reward */
  member?: PosMember | null;
  voucher?: { code: string; rule: PromoRule } | null;
  rewardId?: string | null;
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

/**
 * Prices the cart exactly as the server will: automatic promotions of this till, the voucher's promotion, the
 * member's tier and a points reward. The server re-prices and refuses the order when the totals differ.
 */
export type PricedCart = { ok: true; r: PricingResult; voucherIssue?: string } | { ok: false; message: string };

export function priceCart(c: Cart, menu: Pick<PosMenu, 'settings' | 'promotions' | 'outlet' | 'products'>): PricedCart {
  if (!c.lines.length) return { ok: false, message: 'Pesanan masih kosong' };
  const rules = [...(menu.promotions ?? []).filter((r) => r.id !== c.voucher?.rule.id), ...(c.voucher ? [c.voucher.rule] : [])];
  const rw = c.member && c.rewardId ? c.member.rewards.find((r) => r.id === c.rewardId) : null;
  const category = new Map(menu.products.map((p) => [p.id, p.categoryId]));
  const ctx = {
    outletId: menu.outlet.id,
    channel: 'pos' as const,
    type: c.type,
    clock: clockAt(new Date(), menu.outlet.timezone || 'Asia/Jakarta'),
    member: c.member ? { tierId: c.member.tier?.id ?? null } : null,
    voucherPromoId: c.voucher?.rule.id ?? null,
  };
  const metas = c.lines.map((l) => ({ productId: l.productId, categoryId: category.get(l.productId) ?? null }));
  try {
    const r = priceOrder(
        {
          type: c.type,
          discount: c.discount,
          lines: c.lines.map((l) => ({ unitPrice: l.unitPrice, qty: l.qty, discount: l.discount })),
          promo:
            rules.length || rw
              ? {
                  rules,
                  ctx,
                  lines: metas,
                  reward: rw ? { id: rw.id, name: rw.name, kind: rw.kind, value: rw.value, productId: rw.productId } : null,
                }
              : null,
        },
        menu.settings,
      );
    // the server refuses an order whose voucher does not apply: say why before the cashier takes payment
    let voucherIssue: string | undefined;
    if (c.voucher && !r.promotions.some((p) => p.promotionId === c.voucher!.rule.id)) {
      const lines = r.lines.map((l, i) => ({ ...metas[i]!, unitPrice: c.lines[i]!.unitPrice, qty: c.lines[i]!.qty, base: l.gross - l.itemDiscount }));
      const block = promoBlock(c.voucher.rule, ctx, lines, r.subtotal);
      voucherIssue = `Voucher ${c.voucher.code} belum berlaku: ${block ? PROMO_BLOCK_TEXT[block].toLowerCase() : 'kalah dengan promo lain yang lebih besar atau tidak ada menu yang cocok'}.`;
    }
    return { ok: true, r, voucherIssue };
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

/**
 * Phase 8: why this cart cannot be paid in cash while offline (null: it can). What needs the server live (a member's
 * points, a voucher's remaining uses, a table's open bill, a manager's approval) waits for the connection.
 */
export function offlineIssue(c: Cart, menu: Pick<PosMenu, 'settings'>, permissions: string[]): string | null {
  if (menu.settings.offlineCashEnabled === false) return 'Penjualan offline dimatikan untuk outlet ini. Tunggu koneksi kembali.';
  if (c.member || c.voucher || c.rewardId) return 'Member, voucher dan tukar poin butuh koneksi. Lepas dulu untuk bayar tunai offline.';
  if (c.tableSessionId) return 'Tagihan meja butuh koneksi. Lepas dari meja atau tunggu online.';
  if ((c.discount || c.lines.some((l) => l.discount)) && !permissions.includes('sales.discount'))
    return 'Diskon manual saat offline hanya oleh staf yang punya izin diskon (persetujuan manager butuh koneksi).';
  return null;
}
