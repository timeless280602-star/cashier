import { z } from 'zod';

const uuid = z.string().uuid();
const money = z.number().int().min(0).max(100_000_000);
const label = z.string().trim().min(1, 'Wajib diisi').max(120);
const sortOrder = z.number().int().min(0).max(10_000);

// ---------------------------------------------------------------- catalog
export const categoryCreateSchema = z.object({ name: label, sortOrder: sortOrder.optional() }).strict();
export const categoryUpdateSchema = z
  .object({ name: label.optional(), sortOrder: sortOrder.optional(), status: z.enum(['active', 'archived']).optional() })
  .strict();

export const skuSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9][A-Z0-9-]{0,31}$/, 'SKU: huruf besar, angka, dan tanda hubung (maks. 32)');

export const productCreateSchema = z
  .object({
    name: label,
    sku: skuSchema,
    categoryId: uuid.nullable().optional(),
    description: z.string().trim().max(500).nullable().optional(),
    basePrice: money,
    imageKey: z.string().regex(/^[a-z0-9]{24}\.(webp)$/).nullable().optional(),
    sortOrder: sortOrder.optional(),
    modifierGroupIds: z.array(uuid).max(20).optional(),
  })
  .strict();
export const productUpdateSchema = productCreateSchema
  .partial()
  .extend({ status: z.enum(['active', 'archived']).optional() })
  .strict();

const optionSchema = z
  .object({
    id: uuid.optional(), // existing option: update in place; no id: create
    name: label,
    priceDelta: money.default(0),
    isDefault: z.boolean().default(false),
    isAvailable: z.boolean().default(true),
  })
  .strict();
export const modifierGroupSchema = z
  .object({
    name: label,
    minSelect: z.number().int().min(0).max(20),
    maxSelect: z.number().int().min(1).max(20),
    options: z.array(optionSchema).min(1, 'Minimal satu pilihan').max(40),
  })
  .strict()
  .refine((g) => g.minSelect <= g.maxSelect, { message: 'Minimal pilihan tidak boleh melebihi maksimal', path: ['minSelect'] })
  .refine((g) => g.minSelect <= g.options.length, { message: 'Minimal pilihan melebihi jumlah pilihan', path: ['minSelect'] });

export const productOutletSchema = z
  .object({
    priceOverride: money.nullable().optional(),
    isAvailable: z.boolean().optional(),
    isListed: z.boolean().optional(),
  })
  .strict();

export const availabilitySchema = z.object({ outletId: uuid, productId: uuid, isAvailable: z.boolean() }).strict();

export const ORDER_TYPE_VALUES = ['dine_in', 'takeaway', 'delivery', 'pickup'] as const;
export const salesSettingsSchema = z
  .object({
    taxEnabled: z.boolean(),
    taxName: z.string().trim().min(1).max(30),
    taxRateBp: z.number().int().min(0).max(10_000),
    taxIncludesService: z.boolean(),
    serviceEnabled: z.boolean(),
    serviceRateBp: z.number().int().min(0).max(10_000),
    serviceOrderTypes: z.array(z.enum(ORDER_TYPE_VALUES)).max(4),
    kitchenTrigger: z.enum(['on_paid', 'on_create']),
    /** when sold items take their ingredients out of stock */
    stockTrigger: z.enum(['on_paid', 'on_prepare']),
    receiptHeader: z.string().trim().max(200).nullable(),
    receiptFooter: z.string().trim().max(200).nullable(),
    /** guests may order from a QR code and pay at the cashier */
    selfOrderEnabled: z.boolean(),
    /** unpaid self-orders are cancelled after this many minutes */
    selfOrderExpiryMin: z.number().int().min(5).max(240),
    /** the counter QR (no table) may also take takeaway orders */
    selfOrderTakeaway: z.boolean(),
    /** Phase 6: guests may pay a self-order from their phone (needs the business's payment gateway) */
    selfOrderPayOnline: z.boolean(),
    /** Phase 8: the till may take cash while offline and sync later */
    offlineCashEnabled: z.boolean(),
    /** offline sales arriving later than this are flagged as stale */
    offlineMaxHours: z.number().int().min(1).max(720),
  })
  .partial()
  .strict();

// ---------------------------------------------------------------- sales
export const discountSchema = z
  .object({ type: z.enum(['percent', 'amount']), value: z.number().int().positive().max(100_000_000) })
  .strict()
  .refine((d) => d.type !== 'percent' || d.value <= 100, { message: 'Diskon persen maksimal 100%', path: ['value'] });

/** Manager authorisation on a shared POS: the approver's own PIN, checked server-side. */
export const approverSchema = z.object({ membershipId: uuid, pin: z.string().regex(/^\d{6}$/, 'PIN harus 6 digit') }).strict();

export const orderCreateSchema = z
  .object({
    clientRef: uuid,
    outletId: uuid.optional(), // required for back-office sessions; a POS device implies its outlet
    /** dine-in at an open table: the order joins that table's bill */
    tableSessionId: uuid.optional(),
    type: z.enum(ORDER_TYPE_VALUES),
    tableLabel: z.string().trim().max(20).nullable().optional(),
    customerName: z.string().trim().max(80).nullable().optional(),
    /** Phase 6: member attached at the till (earns points when paid, member promotions apply) */
    customerId: uuid.nullable().optional(),
    /** Phase 6: voucher code typed or scanned at the till */
    voucherCode: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9-]{3,24}$/, 'Kode voucher 3–24 huruf/angka')
      .nullable()
      .optional(),
    /** Phase 6: loyalty reward traded for points (needs customerId) */
    rewardId: uuid.nullable().optional(),
    note: z.string().trim().max(300).nullable().optional(),
    lines: z
      .array(
        z
          .object({
            productId: uuid,
            qty: z.number().int().min(1).max(999),
            optionIds: z.array(uuid).max(40).default([]),
            note: z.string().trim().max(200).nullable().optional(),
            discount: discountSchema.nullable().optional(),
          })
          .strict(),
      )
      .min(1, 'Pesanan masih kosong')
      .max(200),
    discount: discountSchema.nullable().optional(),
    /** what the POS showed: the server refuses the order if its own total differs */
    expectedTotal: z.number().int().min(0),
    approver: approverSchema.optional(),
  })
  .strict()
  .refine((o) => !o.rewardId || !!o.customerId, { message: 'Pilih pelanggan sebelum menukar poin', path: ['rewardId'] });
export type OrderCreateInput = z.infer<typeof orderCreateSchema>;

export const paymentCreateSchema = z
  .object({
    method: z.enum(['cash', 'qris', 'card', 'ewallet', 'va']),
    /** cash: money handed over (may exceed the amount due; change is returned). gateway: amount to charge, default = remaining. */
    amount: z.number().int().positive().max(1_000_000_000).optional(),
  })
  .strict()
  .refine((p) => p.method !== 'cash' || p.amount !== undefined, { message: 'Isi uang diterima', path: ['amount'] });

export const voidSchema = z.object({ reason: z.string().trim().min(3, 'Tulis alasan').max(200), approver: approverSchema.optional() }).strict();

export const refundCreateSchema = z
  .object({
    amount: z.number().int().positive().max(1_000_000_000),
    reason: z.string().trim().min(3, 'Tulis alasan').max(200),
    approver: approverSchema.optional(),
  })
  .strict();

export const fulfillmentSchema = z.object({ status: z.enum(['preparing', 'ready', 'completed']) }).strict();

export const orderListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(30),
  outletId: uuid.optional(),
  q: z.string().trim().max(40).optional(),
  paymentStatus: z.enum(['unpaid', 'partially_paid', 'paid', 'failed', 'partially_refunded', 'refunded']).optional(),
  fulfillmentStatus: z.enum(['pending', 'preparing', 'ready', 'completed', 'cancelled']).optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  /** Phase 8: offline sales only (synced), or only those flagged and not yet reviewed (flagged) */
  offline: z.enum(['synced', 'flagged']).optional(),
});

// ---------------------------------------------------------------- payment gateway (per tenant)
/** Each business (tenant) chooses its own provider and stores its own credentials. */
export const GATEWAY_PROVIDERS = ['midtrans', 'xendit', 'mock'] as const;
export const gatewayConfigSchema = z
  .discriminatedUnion('provider', [
    z.object({
      provider: z.literal('midtrans'),
      environment: z.enum(['sandbox', 'production']),
      enabled: z.boolean().default(true),
      /** omitted on update = keep the stored key */
      credentials: z.object({ serverKey: z.string().trim().min(10).max(200) }).strict().optional(),
    }),
    z.object({
      provider: z.literal('xendit'),
      environment: z.enum(['sandbox', 'production']),
      enabled: z.boolean().default(true),
      credentials: z.object({ secretKey: z.string().trim().min(10).max(200), callbackToken: z.string().trim().min(10).max(200) }).strict().optional(),
    }),
    z.object({
      provider: z.literal('mock'),
      environment: z.literal('sandbox'),
      enabled: z.boolean().default(true),
      credentials: z.object({ secret: z.string().min(16).max(200) }).strict().optional(),
    }),
  ]);
export type GatewayConfigInput = z.infer<typeof gatewayConfigSchema>;
