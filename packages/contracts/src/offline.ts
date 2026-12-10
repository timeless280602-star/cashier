import { z } from 'zod';
import { discountSchema, ORDER_TYPE_VALUES } from './sales';

const uuid = z.string().uuid();
const money = z.number().int().min(0).max(1_000_000_000);

/**
 * Phase 8: a cash sale the till made while it could not reach the server. It already happened (the customer paid
 * and left with a receipt), so the server records it as sold and flags what it would have refused live instead of
 * refusing it. The device sends what it charged: unit prices, promotion amounts and the tax/service settings it used.
 */
export const OFFLINE_FLAGS = [
  'price_changed',
  'promo_changed',
  'unavailable',
  'settings_changed',
  'discount_unapproved',
  'operator_inactive',
  'offline_disabled',
  'stale',
  'clock_skew',
] as const;
export type OfflineFlag = (typeof OFFLINE_FLAGS)[number];

export const OFFLINE_FLAG_LABEL: Record<OfflineFlag, string> = {
  price_changed: 'Harga berubah',
  promo_changed: 'Promo berbeda',
  unavailable: 'Menu habis atau tidak dijual',
  settings_changed: 'Pajak/service berubah',
  discount_unapproved: 'Diskon tanpa izin',
  operator_inactive: 'Kasir tidak aktif',
  offline_disabled: 'Offline dimatikan',
  stale: 'Terlambat disinkron',
  clock_skew: 'Jam perangkat salah',
};
export const OFFLINE_FLAG_HELP: Record<OfflineFlag, string> = {
  price_changed: 'Harga di perangkat berbeda dengan harga menu saat disinkron. Pesanan dicatat dengan harga yang dibayar pelanggan.',
  promo_changed: 'Potongan promo di perangkat berbeda dengan aturan promo saat disinkron. Dicatat sesuai struk.',
  unavailable: 'Menu sudah habis, diarsipkan, atau tidak dijual di outlet ini saat disinkron.',
  settings_changed: 'Tarif pajak atau service di perangkat berbeda dengan pengaturan outlet saat disinkron.',
  discount_unapproved: 'Diskon manual diberikan offline oleh kasir yang tidak punya izin diskon (persetujuan manager butuh koneksi).',
  operator_inactive: 'Akun kasir sudah nonaktif atau tidak lagi punya akses ke outlet ini saat disinkron.',
  offline_disabled: 'Outlet ini tidak mengizinkan transaksi offline saat disinkron.',
  stale: 'Transaksi tiba lebih lama dari batas jam offline outlet.',
  clock_skew: 'Jam perangkat lebih maju dari server; waktu transaksi diganti dengan waktu sinkron.',
};

const offlineLineSchema = z
  .object({
    productId: uuid,
    qty: z.number().int().min(1).max(999),
    optionIds: z.array(uuid).max(40).default([]),
    note: z.string().trim().max(200).nullable().optional(),
    discount: discountSchema.nullable().optional(),
    /** what the device charged per unit (base price + options) */
    unitPrice: money,
    /** promotions on this line as the device computed them */
    promoDiscount: money.default(0),
    /** what the receipt said, kept when the menu has changed since */
    name: z.string().trim().min(1).max(120),
    modifiers: z
      .array(z.object({ optionId: uuid, groupId: uuid.optional(), name: z.string().trim().max(80), priceDelta: z.number().int().min(-100_000_000).max(100_000_000) }).strict())
      .max(40)
      .default([]),
  })
  .strict();

export const offlineSaleSchema = z
  .object({
    /** the cart's id: one order per cart, however often the device retries */
    clientRef: uuid,
    /** the number printed on the offline receipt (install prefix + sequence, e.g. K7QF-0012) */
    localRef: z.string().regex(/^[A-Z0-9-]{3,32}$/),
    occurredAt: z.string().datetime({ offset: true }),
    /** who was signed in on the till (PIN checked on the device while offline) */
    operatorMembershipId: uuid,
    type: z.enum(ORDER_TYPE_VALUES),
    tableLabel: z.string().trim().max(20).nullable().optional(),
    customerName: z.string().trim().max(80).nullable().optional(),
    note: z.string().trim().max(300).nullable().optional(),
    lines: z.array(offlineLineSchema).min(1).max(200),
    discount: discountSchema.nullable().optional(),
    promotions: z
      .array(z.object({ promotionId: uuid, name: z.string().trim().max(120), amount: z.number().int().positive(), lines: z.array(z.number().int().min(0)).max(200) }).strict())
      .max(20)
      .default([]),
    /** the tax and service settings the device priced with */
    settings: z
      .object({
        taxEnabled: z.boolean(),
        taxName: z.string().trim().min(1).max(30),
        taxRateBp: z.number().int().min(0).max(10_000),
        taxIncludesService: z.boolean(),
        serviceEnabled: z.boolean(),
        serviceRateBp: z.number().int().min(0).max(10_000),
        serviceOrderTypes: z.array(z.enum(ORDER_TYPE_VALUES)).max(4),
      })
      .strict(),
    expectedTotal: money,
    /** offline sales are cash only: electronic payments need the provider's confirmation */
    payment: z.object({ idempotencyKey: z.string().min(8).max(80), tendered: money }).strict(),
  })
  .strict()
  .refine((s) => s.payment.tendered >= s.expectedTotal, { message: 'Uang diterima kurang dari total', path: ['payment', 'tendered'] });
export type OfflineSaleInput = z.infer<typeof offlineSaleSchema>;

/** Each sale is checked on its own on the server, so one malformed entry does not hold up the rest of the queue. */
export const posSyncSchema = z.object({ sales: z.array(z.record(z.unknown())).min(1).max(25) }).strict();
export type PosSyncInput = z.infer<typeof posSyncSchema>;

export type OfflineSyncResult =
  | { clientRef: string; status: 'created' | 'exists'; orderId: string; number: number; code: string; flags: OfflineFlag[] }
  /** permanent: the device keeps the sale and shows it to a manager; it is not sent again by itself */
  | { clientRef: string; status: 'rejected'; error: { code: string; message: string } }
  /** temporary (database busy, server restarting): the device tries again later */
  | { clientRef: string; status: 'retry'; error: { code: string; message: string } };

export const offlineReviewSchema = z.object({ note: z.string().trim().max(300).nullable().optional() }).strict();
