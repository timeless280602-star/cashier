import { z } from 'zod';
import { ORDER_TYPE_VALUES } from './sales';

const uuid = z.string().uuid();

/** Physical quantities: at most three decimals (1 mg, 1 ml, 0.001 pcs), never money. */
const decimals3 = (v: number) => Math.abs(Math.round(v * 1000) - v * 1000) < 1e-6;
export const qtySchema = z
  .number()
  .positive('Jumlah harus lebih dari 0')
  .max(1_000_000_000)
  .refine(decimals3, 'Maksimal 3 angka di belakang koma');
const qtyOrZero = z.number().min(0).max(1_000_000_000).refine(decimals3, 'Maksimal 3 angka di belakang koma');
/** Cost per base unit may carry fractions of a rupiah (a gram of coffee costs Rp 0,25 at bulk prices). */
const unitCost = z.number().min(0).max(1_000_000_000).refine((v) => Math.abs(Math.round(v * 10_000) - v * 10_000) < 1e-4, 'Maksimal 4 angka di belakang koma');

export const BASE_UNIT_VALUES = ['g', 'ml', 'pcs'] as const;
export const STOCK_ITEM_KINDS = ['ingredient', 'packaging', 'other'] as const;
export const WASTE_REASONS = ['expired', 'damaged', 'spilled', 'prep_error', 'other'] as const; // the ones staff pick by hand
export const STOCK_MOVE_KINDS = ['opening', 'receipt', 'sale', 'waste', 'transfer_out', 'transfer_in', 'count', 'adjustment', 'purchase_return'] as const;

const sku = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[A-Za-z0-9._-]+$/, 'Kode hanya huruf, angka, titik, minus, garis bawah')
  .transform((v) => v.toUpperCase());

export const itemUnitSchema = z
  .object({
    name: z.string().trim().min(1).max(30),
    factor: qtySchema,
  })
  .strict();

export const inventoryItemSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    sku,
    kind: z.enum(STOCK_ITEM_KINDS).default('ingredient'),
    baseUnit: z.enum(BASE_UNIT_VALUES),
    standardCost: unitCost.default(0),
    trackBatches: z.boolean().default(false),
    note: z.string().trim().max(300).nullable().optional(),
    units: z
      .array(itemUnitSchema)
      .max(10)
      .default([])
      .refine((u) => new Set(u.map((x) => x.name.toLowerCase())).size === u.length, 'Nama satuan tidak boleh sama'),
  })
  .strict();
export type InventoryItemInput = z.infer<typeof inventoryItemSchema>;

export const inventoryItemUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    sku,
    kind: z.enum(STOCK_ITEM_KINDS),
    standardCost: unitCost,
    trackBatches: z.boolean(),
    note: z.string().trim().max(300).nullable(),
    status: z.enum(['active', 'archived']),
    units: z
      .array(itemUnitSchema)
      .max(10)
      .refine((u) => new Set(u.map((x) => x.name.toLowerCase())).size === u.length, 'Nama satuan tidak boleh sama'),
  })
  .partial()
  .strict();

export const locationSchema = z.object({ name: z.string().trim().min(1).max(60) }).strict();
export const locationUpdateSchema = z.object({ name: z.string().trim().min(1).max(60), status: z.enum(['active', 'archived']) }).partial().strict();

export const reorderRuleSchema = z
  .object({ locationId: uuid, itemId: uuid, reorderPoint: qtyOrZero, parLevel: qtyOrZero })
  .strict()
  .refine((r) => r.parLevel >= r.reorderPoint, { message: 'Stok ideal harus ≥ titik pesan ulang', path: ['parLevel'] });

/** A quantity as entered: in the base unit, or in one of the item's units (by name). */
const enteredQty = { qty: qtySchema, unit: z.string().trim().max(30).nullable().optional() };

export const receiptSchema = z
  .object({
    clientRef: uuid,
    locationId: uuid,
    kind: z.enum(['receipt', 'opening']).default('receipt'),
    supplierName: z.string().trim().max(80).nullable().optional(),
    reference: z.string().trim().max(60).nullable().optional(),
    note: z.string().trim().max(300).nullable().optional(),
    /** Phase 5: a known supplier, and how the goods are paid (payable = a bill for later) */
    supplierId: uuid.nullable().optional(),
    payment: z.enum(['cash', 'bank', 'payable']).default('cash'),
    payAccountId: uuid.nullable().optional(),
    dueOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    lines: z
      .array(
        z
          .object({
            itemId: uuid,
            ...enteredQty,
            /** price per entered unit (e.g. per pack), minor units */
            unitPrice: z.number().int().min(0).max(1_000_000_000),
            batchCode: z.string().trim().max(40).nullable().optional(),
            expiresOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(100),
  })
  .strict();
export type ReceiptInput = z.infer<typeof receiptSchema>;

export const wasteSchema = z
  .object({
    clientRef: uuid,
    locationId: uuid,
    lines: z
      .array(
        z
          .object({
            itemId: uuid,
            ...enteredQty,
            reason: z.enum(WASTE_REASONS),
            batchId: uuid.nullable().optional(),
            note: z.string().trim().max(200).nullable().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(50)
      .refine((l) => new Set(l.map((x) => x.itemId)).size === l.length, 'Satu bahan cukup satu baris'),
  })
  .strict();
export type WasteInput = z.infer<typeof wasteSchema>;

export const adjustmentSchema = z
  .object({
    clientRef: uuid,
    locationId: uuid,
    itemId: uuid,
    /** signed, base units */
    delta: z
      .number()
      .min(-1_000_000_000)
      .max(1_000_000_000)
      .refine((v) => v !== 0, 'Koreksi tidak boleh 0')
      .refine(decimals3, 'Maksimal 3 angka di belakang koma'),
    note: z.string().trim().min(3, 'Tulis alasan koreksi').max(200),
  })
  .strict();

export const transferCreateSchema = z
  .object({
    fromLocationId: uuid,
    toLocationId: uuid,
    note: z.string().trim().max(300).nullable().optional(),
    lines: z
      .array(z.object({ itemId: uuid, ...enteredQty }).strict())
      .min(1)
      .max(100)
      .refine((l) => new Set(l.map((x) => x.itemId)).size === l.length, 'Satu bahan cukup satu baris'),
  })
  .strict()
  .refine((t) => t.fromLocationId !== t.toLocationId, { message: 'Lokasi asal dan tujuan harus berbeda', path: ['toLocationId'] });

/** Quantities actually sent or received per line; missing lines mean "as requested/sent". */
export const transferQtySchema = z
  .object({ lines: z.array(z.object({ lineId: uuid, qty: qtyOrZero }).strict()).max(100).default([]), note: z.string().trim().max(300).nullable().optional() })
  .strict();
export const transferCancelSchema = z.object({ reason: z.string().trim().min(3).max(200) }).strict();

export const countCreateSchema = z
  .object({
    locationId: uuid,
    note: z.string().trim().max(300).nullable().optional(),
    /** omit to count every active item */
    itemIds: z.array(uuid).min(1).max(500).optional(),
  })
  .strict();
export const countLinesSchema = z
  .object({ lines: z.array(z.object({ itemId: uuid, countedQty: qtyOrZero.nullable() }).strict()).min(1).max(500) })
  .strict();

export const recipeConditionSchema = z.object({ optionId: uuid, selected: z.boolean() }).strict();
export const recipeLineSchema = z
  .object({
    itemId: uuid,
    qty: qtySchema,
    conditions: z.array(recipeConditionSchema).max(4).default([]),
    orderTypes: z.array(z.enum(ORDER_TYPE_VALUES)).max(4).default([]),
  })
  .strict();
export const recipeSaveSchema = z
  .object({
    lines: z.array(recipeLineSchema).max(40),
    /** ISO time; omitted = now. A future time schedules the change (e.g. a new supplier from the 1st). */
    effectiveFrom: z.string().datetime({ offset: true }).optional(),
    note: z.string().trim().max(200).nullable().optional(),
  })
  .strict();
export type RecipeSaveInput = z.infer<typeof recipeSaveSchema>;
