import { z } from 'zod';
import { ORDER_TYPE_VALUES } from './sales';
import { phoneSchema } from './selforder';

/** Phase 6: customers (CRM + consent), loyalty (tiers, points, rewards, referrals), promotions, vouchers, reviews. */

const uuid = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Tanggal harus YYYY-MM-DD');
const money = z.number().int().min(0).max(100_000_000_000);
const text = (max: number) => z.string().trim().max(max);
const optText = (max: number) => text(max).nullable().optional();
const email = z.string().trim().email('Email tidak valid').max(120).nullable().optional().or(z.literal('').transform(() => null));
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Jam HH:MM');

export const CUSTOMER_STATUSES = ['active', 'archived', 'erased'] as const;
export const LOYALTY_KINDS = ['earn', 'redeem', 'redeem_reversal', 'clawback', 'adjust', 'expire', 'referral'] as const;
export const REWARD_KINDS = ['amount', 'free_item'] as const;
export const PROMO_KIND_VALUES = ['order_percent', 'order_amount', 'item_percent', 'item_amount', 'buy_x_get_y'] as const;
export const PROMO_STATUSES = ['active', 'paused', 'archived'] as const;
export const PROMO_CHANNEL_VALUES = ['pos', 'self_order'] as const;

/** Member codes are 6 characters without look-alikes (0/O, 1/I/L). */
export const referralCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z2-9]{6}$/, 'Kode referral 6 karakter');

export const voucherCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9-]{3,24}$/, 'Kode voucher 3–24 huruf/angka');

// ---------------------------------------------------------------- customers
export const customerCreateSchema = z
  .object({
    name: text(80).min(1, 'Isi nama'),
    phone: phoneSchema,
    email,
    birthDate: date.nullable().optional(),
    note: optText(300),
    homeOutletId: uuid.nullable().optional(),
    /** the customer agreed that their data is kept for the membership (UU PDP); required to register */
    consentMembership: z.literal(true, { errorMap: () => ({ message: 'Pelanggan harus setuju datanya disimpan untuk member' }) }),
    marketingOptIn: z.boolean().default(false),
    referralCode: referralCodeSchema.nullable().optional(),
  })
  .strict();
export type CustomerCreateInput = z.infer<typeof customerCreateSchema>;

export const customerUpdateSchema = z
  .object({
    name: text(80).min(1).optional(),
    phone: phoneSchema.optional(),
    email,
    birthDate: date.nullable().optional(),
    note: optText(300),
    homeOutletId: uuid.nullable().optional(),
    marketingOptIn: z.boolean().optional(),
    status: z.enum(['active', 'archived']).optional(),
  })
  .strict();

/** Saved and ad-hoc filters on the customer list. Every field narrows the list. */
export const segmentRulesSchema = z
  .object({
    tierIds: z.array(uuid).max(20).optional(),
    minVisits: z.number().int().min(1).max(100_000).optional(),
    minSpend: money.optional(),
    /** visited within the last n days */
    activeWithinDays: z.number().int().min(1).max(3650).optional(),
    /** has not visited for at least n days (lapsed) */
    inactiveForDays: z.number().int().min(1).max(3650).optional(),
    /** 1–12 */
    birthdayMonth: z.number().int().min(1).max(12).optional(),
    marketingOnly: z.boolean().optional(),
    minPoints: z.number().int().min(1).max(10_000_000).optional(),
    homeOutletId: uuid.optional(),
  })
  .strict();
export type SegmentRules = z.infer<typeof segmentRulesSchema>;

const intParam = (min: number, max: number) => z.coerce.number().int().min(min).max(max);
export const customerQuerySchema = z.object({
  q: z.string().trim().max(80).optional(),
  status: z.enum(CUSTOMER_STATUSES).optional(),
  segmentId: uuid.optional(),
  tierId: uuid.optional(),
  minVisits: intParam(1, 100_000).optional(),
  minSpend: intParam(0, 100_000_000_000).optional(),
  activeWithinDays: intParam(1, 3650).optional(),
  inactiveForDays: intParam(1, 3650).optional(),
  birthdayMonth: intParam(1, 12).optional(),
  marketingOnly: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
  sort: z.enum(['recent', 'spend', 'points', 'name', 'visits']).default('recent'),
  page: intParam(1, 10_000).default(1),
  pageSize: intParam(1, 200).default(50),
});

/** POS lookup: phone (any common form) or part of the name. */
export const customerLookupSchema = z.object({ q: z.string().trim().min(2).max(80) });

export const segmentSchema = z.object({ name: text(60).min(1), rules: segmentRulesSchema }).strict();

export const pointsAdjustSchema = z
  .object({
    points: z
      .number()
      .int()
      .min(-1_000_000)
      .max(1_000_000)
      .refine((v) => v !== 0, 'Poin tidak boleh 0'),
    note: text(200).min(3, 'Tulis alasan'),
  })
  .strict();

export const customerEraseSchema = z.object({ reason: text(200).min(3, 'Tulis alasan') }).strict();

// ---------------------------------------------------------------- loyalty
export const loyaltySettingsSchema = z
  .object({
    enabled: z.boolean(),
    earnPer: z.number().int().min(100).max(10_000_000),
    expiryMonths: z.number().int().min(1).max(120).nullable(),
    referralEnabled: z.boolean(),
    referrerBonus: z.number().int().min(0).max(1_000_000),
    refereeBonus: z.number().int().min(0).max(1_000_000),
  })
  .partial()
  .strict();

export const tierSchema = z
  .object({
    name: text(40).min(1),
    minSpend: money,
    earnMultiplierBp: z.number().int().min(0).max(100_000).default(10_000),
    perks: optText(200),
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .nullable()
      .optional(),
  })
  .strict();
export const tierUpdateSchema = tierSchema.partial().extend({ status: z.enum(['active', 'archived']).optional() }).strict();

const rewardBase = z
  .object({
    name: text(60).min(1),
    kind: z.enum(REWARD_KINDS),
    pointsCost: z.number().int().min(1).max(10_000_000),
    value: money.default(0),
    productId: uuid.nullable().optional(),
    sortOrder: z.number().int().min(0).max(10_000).optional(),
  })
  .strict();
export const rewardSchema = rewardBase
  .refine((r) => r.kind !== 'amount' || r.value > 0, { message: 'Isi potongan hadiah', path: ['value'] })
  .refine((r) => r.kind !== 'free_item' || !!r.productId, { message: 'Pilih menu hadiah', path: ['productId'] });
export const rewardUpdateSchema = rewardBase.partial().extend({ status: z.enum(['active', 'archived']).optional() }).strict();

// ---------------------------------------------------------------- promotions
const promoBase = z
  .object({
    name: text(60).min(1, 'Isi nama promo'),
    description: optText(300),
    kind: z.enum(PROMO_KIND_VALUES),
    value: z.number().int().positive('Isi besar potongan').max(100_000_000),
    maxDiscount: money.positive().nullable().optional(),
    buyQty: z.number().int().min(1).max(20).nullable().optional(),
    getQty: z.number().int().min(1).max(20).nullable().optional(),
    priority: z.number().int().min(0).max(1000).default(100),
    stackable: z.boolean().default(true),
    productIds: z.array(uuid).max(200).default([]),
    categoryIds: z.array(uuid).max(100).default([]),
    minSubtotal: money.nullable().optional(),
    orderTypes: z.array(z.enum(ORDER_TYPE_VALUES)).max(4).default([]),
    channels: z.array(z.enum(PROMO_CHANNEL_VALUES)).max(2).default([]),
    outletIds: z.array(uuid).max(200).default([]),
    daysOfWeek: z.array(z.number().int().min(0).max(6)).max(7).default([]),
    timeStart: hhmm.nullable().optional(),
    timeEnd: hhmm.nullable().optional(),
    startsOn: date.nullable().optional(),
    endsOn: date.nullable().optional(),
    memberOnly: z.boolean().default(false),
    tierIds: z.array(uuid).max(20).default([]),
    voucherOnly: z.boolean().default(false),
  })
  .strict();
type PromoShape = Partial<z.infer<typeof promoBase>>;
const promoRules = <T extends z.ZodType<PromoShape>>(s: T) =>
  s
    .refine((p) => !p.kind || !['order_percent', 'item_percent', 'buy_x_get_y'].includes(p.kind) || (p.value ?? 0) <= 100, {
      message: 'Persen maksimal 100',
      path: ['value'],
    })
    .refine((p) => p.kind !== 'buy_x_get_y' || (!!p.buyQty && !!p.getQty), { message: 'Isi jumlah beli dan gratis', path: ['buyQty'] })
    .refine((p) => !p.timeStart === !p.timeEnd, { message: 'Isi jam mulai dan selesai', path: ['timeEnd'] })
    .refine((p) => !p.startsOn || !p.endsOn || p.startsOn <= p.endsOn, { message: 'Tanggal selesai sebelum tanggal mulai', path: ['endsOn'] });
export const promotionSchema = promoRules(promoBase);
export type PromotionInput = z.infer<typeof promotionSchema>;
export const promotionUpdateSchema = promoRules(promoBase.partial().extend({ status: z.enum(PROMO_STATUSES).optional() }).strict());

export const voucherCreateSchema = z
  .object({
    promotionId: uuid,
    /** one code typed by the owner … */
    code: voucherCodeSchema.optional(),
    /** … or this many generated codes with an optional prefix */
    count: z.number().int().min(1).max(500).optional(),
    prefix: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9]{0,8}$/, 'Awalan maks. 8 huruf/angka')
      .optional(),
    usageLimit: z.number().int().min(1).max(1_000_000).nullable().optional(),
    perCustomerLimit: z.number().int().min(1).max(1000).nullable().optional(),
    startsOn: date.nullable().optional(),
    endsOn: date.nullable().optional(),
  })
  .strict()
  .refine((v) => !!v.code !== !!v.count, { message: 'Isi satu kode atau jumlah kode yang dibuat', path: ['code'] });
export const voucherUpdateSchema = z
  .object({
    active: z.boolean().optional(),
    usageLimit: z.number().int().min(1).max(1_000_000).nullable().optional(),
    perCustomerLimit: z.number().int().min(1).max(1000).nullable().optional(),
    endsOn: date.nullable().optional(),
  })
  .strict();
export const voucherCheckSchema = z.object({ code: voucherCodeSchema, customerId: uuid.nullable().optional(), outletId: uuid.optional() }).strict();
export const promotionQuerySchema = z.object({ status: z.enum(PROMO_STATUSES).optional() });
export const voucherQuerySchema = z.object({
  promotionId: uuid.optional(),
  q: z.string().trim().max(40).optional(),
  page: intParam(1, 10_000).default(1),
  pageSize: intParam(1, 500).default(100),
});

// ---------------------------------------------------------------- reviews
export const guestReviewSchema = z
  .object({
    /** the visit as a whole (optional) */
    overall: z.object({ rating: z.number().int().min(1).max(5), comment: optText(500) }).strict().nullable().optional(),
    /** per ordered line, by its position on the order */
    items: z
      .array(z.object({ position: z.number().int().min(0).max(500), rating: z.number().int().min(1).max(5), comment: optText(300) }).strict())
      .max(50)
      .default([]),
  })
  .strict()
  .refine((r) => !!r.overall || r.items.length > 0, { message: 'Beri setidaknya satu nilai' });

export const reviewHideSchema = z.object({ hidden: z.boolean(), reason: text(200).min(3, 'Tulis alasan').optional() }).strict();
export const reviewQuerySchema = z.object({
  productId: uuid.optional(),
  outletId: uuid.optional(),
  rating: intParam(1, 5).optional(),
  hidden: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
  days: intParam(1, 3650).default(90),
  page: intParam(1, 10_000).default(1),
  pageSize: intParam(1, 200).default(50),
});

/** Guest pays a self-order from their phone (QRIS / e-wallet through the business's gateway). */
export const guestPaySchema = z.object({ method: z.enum(['qris', 'ewallet']) }).strict();
