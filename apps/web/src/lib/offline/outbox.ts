'use client';
import { useEffect, useSyncExternalStore } from 'react';
import type { OfflineFlag, OfflineSaleInput, OfflineSyncResult } from '@tenant-os/contracts';
import { resolveSelection, type PricingResult } from '@tenant-os/domain';
import { ApiError, onReach, reach } from '@/lib/api';
import type { OrderDetail, PosMenu } from '@/lib/sales';
import { idb, idbAvailable, tx } from './idb';
import { clockOffsetMs } from './net';

/**
 * Phase 8: cash sales made while offline wait here until the server has recorded them.
 *
 * Exactly once: the entry is written to IndexedDB (durably) before the receipt is shown; the server dedupes on the
 * cart id and the payment key, so a batch that is sent again after a lost answer records nothing twice. Entries
 * the server has recorded stay a day (reprints, the sync panel), then go.
 */
export interface OutboxEntry {
  clientRef: string;
  localRef: string;
  sale: OfflineSaleInput;
  /** what the customer got on paper, for reprints and the sync panel */
  receipt: OrderDetail;
  status: 'pending' | 'synced' | 'rejected';
  attempts: number;
  lastError: { code: string; message: string } | null;
  createdAt: number;
  syncedAt?: number;
  result?: { orderId: string; number: number; code: string; flags: OfflineFlag[] };
}

const BATCH = 25;
const KEEP_SYNCED_MS = 24 * 3_600_000;
const BACKOFF = [2_000, 5_000, 15_000, 30_000, 60_000];

// ---------------------------------------------------------------- receipt numbers: install prefix + counter
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** Writes the sale and its receipt number in one durable transaction. */
export async function enqueue(build: (localRef: string) => Omit<OutboxEntry, 'localRef' | 'status' | 'attempts' | 'lastError' | 'createdAt'>): Promise<OutboxEntry> {
  if (!idbAvailable()) throw new Error('Penyimpanan perangkat tidak tersedia, transaksi offline tidak bisa disimpan');
  const entry = await tx(['kv', 'outbox'], 'readwrite', async (t) => {
    const kv = t.objectStore('kv');
    let prefix = (await idb.req(kv.get('install'))) as string | undefined;
    if (!prefix) {
      const r = crypto.getRandomValues(new Uint8Array(4));
      prefix = Array.from(r, (b) => ALPHABET[b % ALPHABET.length]).join('');
      kv.put(prefix, 'install');
    }
    const seq = (((await idb.req(kv.get('seq'))) as number | undefined) ?? 0) + 1;
    kv.put(seq, 'seq');
    const localRef = `${prefix}-${String(seq).padStart(4, '0')}`;
    const b = build(localRef);
    const existing = (await idb.req(t.objectStore('outbox').get(b.clientRef))) as OutboxEntry | undefined;
    // the same cart queued twice (a double tap): keep the first
    if (existing) return existing;
    const e: OutboxEntry = { ...b, localRef, status: 'pending', attempts: 0, lastError: null, createdAt: Date.now() };
    t.objectStore('outbox').put(e);
    return e;
  });
  await refresh();
  void flush(true);
  return entry;
}

// ---------------------------------------------------------------- state for the UI
export interface SyncState {
  pending: number;
  rejected: number;
  syncing: boolean;
  lastSyncAt: number | null;
  lastError: string | null;
  /** the server no longer accepts this till (revoked): sales wait until it is activated again */
  deviceRefused: boolean;
}
let state: SyncState = { pending: 0, rejected: 0, syncing: false, lastSyncAt: null, lastError: null, deviceRefused: false };
const subs = new Set<() => void>();
function patch(p: Partial<SyncState>) {
  state = { ...state, ...p };
  for (const f of subs) f();
}

export async function entries(): Promise<OutboxEntry[]> {
  if (!idbAvailable()) return [];
  try {
    return (await idb.all<OutboxEntry>('outbox')).sort((a, b) => a.createdAt - b.createdAt);
  } catch {
    return [];
  }
}

async function refresh() {
  const all = await entries();
  patch({ pending: all.filter((e) => e.status === 'pending').length, rejected: all.filter((e) => e.status === 'rejected').length });
  return all;
}

// ---------------------------------------------------------------- the sync loop
let running = false;
let failures = 0;
let nextAt = 0;

function backoff(message: string) {
  nextAt = Date.now() + BACKOFF[Math.min(failures, BACKOFF.length - 1)]!;
  failures++;
  patch({ lastError: message });
}

async function send(batch: OutboxEntry[]) {
  let res: Response;
  try {
    res = await reach('/api/v1/pos/sync', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sales: batch.map((e) => e.sale) }),
      cache: 'no-store',
    });
  } catch (e) {
    backoff(e instanceof ApiError ? e.message : 'Tidak ada koneksi');
    return false;
  }
  if (res.status === 401) {
    patch({ deviceRefused: true });
    backoff('Perangkat tidak lagi diizinkan server. Minta manager mengaktifkan ulang; transaksi tetap tersimpan.');
    return false;
  }
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    backoff(body?.error?.message ?? `Sinkron gagal (${res.status})`);
    return false;
  }
  const { results } = (await res.json()) as { results: OfflineSyncResult[] };
  const by = new Map(results.map((r) => [r.clientRef, r]));
  let progressed = false;
  await tx('outbox', 'readwrite', async (t) => {
    const store = t.objectStore('outbox');
    for (const e of batch) {
      const r = by.get(e.clientRef);
      if (!r) continue;
      const cur = (await idb.req(store.get(e.clientRef))) as OutboxEntry | undefined;
      if (!cur || cur.status !== 'pending') continue;
      if (r.status === 'created' || r.status === 'exists') {
        progressed = true;
        store.put({ ...cur, status: 'synced', syncedAt: Date.now(), lastError: null, result: { orderId: r.orderId, number: r.number, code: r.code, flags: r.flags } });
      } else if (r.status === 'rejected') {
        progressed = true;
        store.put({ ...cur, status: 'rejected', attempts: cur.attempts + 1, lastError: r.error });
      } else if (r.status === 'retry') store.put({ ...cur, attempts: cur.attempts + 1, lastError: r.error });
    }
  });
  if (!progressed) {
    backoff(results.some((r) => r.status === 'retry') ? 'Server sibuk, dicoba lagi otomatis' : 'Sinkron tertunda');
    return false;
  }
  failures = 0;
  nextAt = 0;
  patch({ deviceRefused: false, lastError: null, lastSyncAt: Date.now() });
  return true;
}

async function run() {
  running = true;
  patch({ syncing: true });
  try {
    for (let rounds = 0; rounds < 40; rounds++) {
      const all = await refresh();
      // recorded more than a day ago: no longer needed on this till
      const old = all.filter((e) => e.status === 'synced' && Date.now() - (e.syncedAt ?? 0) > KEEP_SYNCED_MS);
      for (const e of old) await idb.del('outbox', e.clientRef);
      const pending = all.filter((e) => e.status === 'pending');
      if (!pending.length) break;
      if (!(await send(pending.slice(0, BATCH)))) break;
    }
  } finally {
    running = false;
    patch({ syncing: false });
    await refresh();
  }
}

/** Sends what is waiting. `force` ignores the back-off (the cashier pressed "Sinkron sekarang", or a sale was just queued). */
export async function flush(force = false) {
  if (running || !idbAvailable()) return;
  if (!force && Date.now() < nextAt) return;
  // one tab at a time sends; the others see the result through IndexedDB
  const locks = typeof navigator !== 'undefined' ? (navigator as Navigator & { locks?: LockManager }).locks : undefined;
  if (locks) await locks.request('tenant-os-pos-sync', { ifAvailable: true }, async (lock) => (lock ? run() : undefined));
  else await run();
}

let loops = 0;
let stopLoop: (() => void) | null = null;
/** One loop per page, however many components show the sync state. */
function startLoop() {
  if (loops++ === 0) stopLoop = begin();
  return () => {
    if (--loops === 0) {
      stopLoop?.();
      stopLoop = null;
    }
  };
}
function begin() {
  void refresh().then(() => flush(true));
  const timer = setInterval(() => {
    void refresh().then((all) => (all.some((e) => e.status === 'pending') ? flush() : undefined));
  }, 10_000);
  const off = onReach((ok) => {
    if (ok && state.pending) void flush(true);
  });
  const vis = () => document.visibilityState === 'visible' && void flush(true);
  document.addEventListener('visibilitychange', vis);
  return () => {
    clearInterval(timer);
    off();
    document.removeEventListener('visibilitychange', vis);
  };
}

export function useSync(): SyncState {
  useEffect(() => startLoop(), []);
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => void subs.delete(f);
    },
    () => state,
    () => state,
  );
}

/** A manager has dealt with a sale the server refused (money returned, sale entered again): take it off the till. */
export async function dismiss(clientRef: string) {
  await idb.del('outbox', clientRef);
  await refresh();
}

// ---------------------------------------------------------------- building the sale and its receipt
interface CartLike {
  clientRef: string;
  type: OfflineSaleInput['type'];
  tableLabel: string;
  customerName: string;
  discount: OfflineSaleInput['discount'];
  lines: { productId: string; name: string; unitPrice: number; optionIds: string[]; qty: number; discount: OfflineSaleInput['discount']; note: string }[];
}

/** The offline sale exactly as priced on the till, and the receipt the customer gets. */
export function offlineSale(
  o: { cart: CartLike; priced: PricingResult; menu: PosMenu; operator: { membershipId: string; name: string }; tendered: number; paymentKey: string; outletAddress?: string | null },
) {
  const { cart, priced, menu } = o;
  const at = new Date(Date.now() + clockOffsetMs);
  const products = new Map(menu.products.map((p) => [p.id, p]));
  const lines = cart.lines.map((l, i) => {
    const p = products.get(l.productId);
    const sel = p ? resolveSelection(p.price, p.groups, l.optionIds) : null;
    const groupName = new Map(p?.groups.flatMap((g) => g.options.map((x) => [x.id, g.name] as const)) ?? []);
    return {
      productId: l.productId,
      qty: l.qty,
      optionIds: l.optionIds,
      note: l.note || null,
      discount: l.discount ?? null,
      unitPrice: l.unitPrice,
      promoDiscount: priced.lines[i]!.promoDiscount,
      name: l.name,
      modifiers: (sel?.modifiers ?? []).map((m) => ({ optionId: m.optionId, groupId: m.groupId, name: m.name, priceDelta: m.priceDelta, groupName: groupName.get(m.optionId) ?? '' })),
    };
  });
  const s = menu.settings;
  const sale: OfflineSaleInput = {
    clientRef: cart.clientRef,
    localRef: 'PENDING',
    occurredAt: at.toISOString(),
    operatorMembershipId: o.operator.membershipId,
    type: cart.type,
    tableLabel: cart.type === 'dine_in' ? cart.tableLabel || null : null,
    customerName: cart.customerName || null,
    note: null,
    lines: lines.map(({ modifiers, ...l }) => ({ ...l, modifiers: modifiers.map(({ groupName: _g, ...m }) => m) })),
    discount: cart.discount ?? null,
    promotions: priced.promotions.map((p) => ({ promotionId: p.promotionId, name: p.name, amount: p.amount, lines: p.lines })),
    settings: {
      taxEnabled: s.taxEnabled,
      taxName: s.taxName,
      taxRateBp: s.taxRateBp,
      taxIncludesService: s.taxIncludesService,
      serviceEnabled: s.serviceEnabled,
      serviceRateBp: s.serviceRateBp,
      serviceOrderTypes: s.serviceOrderTypes,
    },
    expectedTotal: priced.total,
    payment: { idempotencyKey: o.paymentKey, tendered: o.tendered },
  };
  const receipt = (localRef: string): OrderDetail => ({
    id: `offline:${cart.clientRef}`,
    number: 0,
    code: '',
    channel: 'pos',
    outlet: { id: menu.outlet.id, name: menu.outlet.name, code: menu.outlet.code, address: o.outletAddress ?? null, phone: null },
    businessDate: at.toISOString().slice(0, 10),
    type: cart.type,
    tableLabel: sale.tableLabel ?? null,
    customerName: sale.customerName ?? null,
    note: null,
    paymentStatus: 'paid',
    fulfillmentStatus: 'pending',
    sentToKitchenAt: null,
    gross: priced.gross,
    itemDiscount: priced.itemDiscount,
    subtotal: priced.subtotal,
    promoDiscount: priced.promoDiscount,
    promotions: priced.promotions.map((p) => ({ source: 'promotion' as const, promotionId: p.promotionId, rewardId: null, voucher: false, name: p.name, amount: p.amount })),
    customer: null,
    orderDiscount: priced.orderDiscount,
    orderDiscountRule: cart.discount ?? null,
    net: priced.net,
    service: priced.service,
    tax: priced.tax,
    total: priced.total,
    paidTotal: priced.total,
    refundedTotal: 0,
    due: 0,
    pricing: { ...priced.applied, receiptHeader: s.receiptHeader, receiptFooter: s.receiptFooter },
    cancelledAt: null,
    cancelReason: null,
    createdAt: at.toISOString(),
    items: cart.lines.map((l, i) => {
      const pl = priced.lines[i]!;
      return {
        id: l.productId + i,
        status: 'pending' as const,
        stationId: null,
        productId: l.productId,
        name: l.name,
        sku: products.get(l.productId)?.sku ?? '',
        qty: l.qty,
        unitPrice: l.unitPrice,
        modifiers: lines[i]!.modifiers.map((m) => ({ groupId: m.groupId, groupName: m.groupName, optionId: m.optionId, name: m.name, priceDelta: m.priceDelta })),
        note: l.note || null,
        discountRule: l.discount ?? null,
        ...pl,
      };
    }),
    payments: [
      { id: o.paymentKey, method: 'cash', provider: null, status: 'succeeded', amount: priced.total, tendered: o.tendered, change: o.tendered - priced.total, display: null, expiresAt: null, paidAt: at.toISOString(), createdAt: at.toISOString() },
    ],
    refunds: [],
    offline: { ref: localRef, operator: o.operator.name, pending: true },
  });
  return {
    clientRef: cart.clientRef,
    build: (localRef: string) => ({ clientRef: cart.clientRef, sale: { ...sale, localRef }, receipt: receipt(localRef) }),
  };
}
