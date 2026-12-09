import { z } from 'zod';
import { qtySchema } from './inventory';

/** Phase 5: suppliers, purchase orders, bills and payments, chart of accounts, journals, expenses. */

const uuid = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Tanggal harus YYYY-MM-DD');
const money = z.number().int().min(0).max(100_000_000_000);
const positiveMoney = z.number().int().positive('Jumlah harus lebih dari 0').max(100_000_000_000);
const text = (max: number) => z.string().trim().max(max);
const optText = (max: number) => text(max).nullable().optional();

export const PO_STATUSES = ['draft', 'submitted', 'approved', 'partially_received', 'received', 'closed', 'cancelled'] as const;
export const PURCHASE_PAYMENTS = ['cash', 'bank', 'payable'] as const;
export const RETURN_SETTLEMENTS = ['credit', 'cash', 'bank'] as const;
export const ACCOUNT_TYPES = ['asset', 'liability', 'equity', 'revenue', 'cogs', 'expense', 'other_income', 'other_expense'] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

// ---------------------------------------------------------------- suppliers
export const supplierSchema = z
  .object({
    name: text(80).min(1),
    contactName: optText(80),
    phone: optText(30),
    email: z.string().trim().email('Email tidak valid').max(120).nullable().optional().or(z.literal('').transform(() => null)),
    address: optText(300),
    paymentTermsDays: z.number().int().min(0).max(365).default(0),
    taxId: optText(40),
    bankAccount: optText(120),
    note: optText(300),
  })
  .strict();
export type SupplierInput = z.infer<typeof supplierSchema>;
export const supplierUpdateSchema = supplierSchema
  .extend({ status: z.enum(['active', 'archived']) })
  .partial()
  .strict();

export const supplierItemSchema = z
  .object({
    itemId: uuid,
    supplierSku: optText(40),
    /** the item's base unit or one of its units */
    unit: text(30).nullable().optional(),
    lastPrice: money.nullable().optional(),
  })
  .strict();

// ---------------------------------------------------------------- purchase orders
const poLine = z
  .object({
    itemId: uuid,
    qty: qtySchema,
    unit: text(30).nullable().optional(),
    /** per entered unit, minor units */
    unitPrice: money,
  })
  .strict();

export const purchaseOrderSchema = z
  .object({
    supplierId: uuid,
    locationId: uuid,
    expectedOn: date.nullable().optional(),
    note: optText(300),
    lines: z
      .array(poLine)
      .min(1, 'Tambahkan minimal satu bahan')
      .max(100)
      .refine((l) => new Set(l.map((x) => x.itemId)).size === l.length, 'Satu bahan cukup satu baris'),
    /** send for approval right away (approved at once when the author may approve) */
    submit: z.boolean().default(false),
  })
  .strict();
export type PurchaseOrderInput = z.infer<typeof purchaseOrderSchema>;

export const reasonSchema = z.object({ reason: text(200).min(3, 'Tulis alasan (min. 3 huruf)') }).strict();

export const poReceiveSchema = z
  .object({
    clientRef: uuid,
    reference: optText(60),
    note: optText(300),
    payment: z.enum(PURCHASE_PAYMENTS).default('payable'),
    payAccountId: uuid.nullable().optional(),
    dueOn: date.nullable().optional(),
    lines: z
      .array(
        z
          .object({
            poLineId: uuid,
            /** in the purchase order's unit */
            qty: qtySchema,
            /** the price actually invoiced per PO unit; defaults to the PO price */
            unitPrice: money.nullable().optional(),
            batchCode: optText(40),
            expiresOn: date.nullable().optional(),
          })
          .strict(),
      )
      .min(1, 'Isi jumlah yang diterima')
      .max(100),
  })
  .strict();
export type PoReceiveInput = z.infer<typeof poReceiveSchema>;

// ---------------------------------------------------------------- bills, payments, returns
export const billPaymentSchema = z
  .object({
    clientRef: uuid,
    amount: positiveMoney,
    accountId: uuid,
    paidOn: date,
    reference: optText(60),
    note: optText(300),
  })
  .strict();
export type BillPaymentInput = z.infer<typeof billPaymentSchema>;

export const purchaseReturnSchema = z
  .object({
    clientRef: uuid,
    supplierId: uuid,
    locationId: uuid,
    receiptId: uuid.nullable().optional(),
    settlement: z.enum(RETURN_SETTLEMENTS),
    /** credit: the bill the credit goes to (defaults to the oldest open bill of the supplier) */
    billId: uuid.nullable().optional(),
    /** cash/bank: where the money comes back */
    accountId: uuid.nullable().optional(),
    reason: text(200).min(3, 'Tulis alasan retur'),
    note: optText(300),
    lines: z
      .array(
        z
          .object({
            itemId: uuid,
            qty: qtySchema,
            unit: text(30).nullable().optional(),
            /** credit agreed per entered unit */
            unitPrice: money,
          })
          .strict(),
      )
      .min(1)
      .max(50)
      .refine((l) => new Set(l.map((x) => x.itemId)).size === l.length, 'Satu bahan cukup satu baris'),
  })
  .strict();
export type PurchaseReturnInput = z.infer<typeof purchaseReturnSchema>;

// ---------------------------------------------------------------- accounts and journals
const accountCode = z
  .string()
  .trim()
  .min(1)
  .max(20)
  .regex(/^[0-9A-Za-z.-]+$/, 'Kode akun hanya angka, huruf, titik, minus');

export const accountSchema = z
  .object({
    code: accountCode,
    name: text(80).min(1),
    type: z.enum(ACCOUNT_TYPES),
    isCash: z.boolean().default(false),
    description: optText(200),
  })
  .strict()
  .refine((a) => !a.isCash || a.type === 'asset', { message: 'Akun kas/bank harus berjenis aset', path: ['isCash'] });
export const accountUpdateSchema = z
  .object({ code: accountCode, name: text(80).min(1), description: optText(200), status: z.enum(['active', 'archived']) })
  .partial()
  .strict();

const journalLine = z
  .object({
    accountId: uuid,
    outletId: uuid.nullable().optional(),
    debit: money.default(0),
    credit: money.default(0),
    memo: optText(120),
  })
  .strict()
  .refine((l) => (l.debit > 0) !== (l.credit > 0), 'Isi debit atau kredit (salah satu) di setiap baris');

export const manualJournalSchema = z
  .object({
    clientRef: uuid,
    date,
    description: text(200).min(3),
    lines: z.array(journalLine).min(2, 'Jurnal minimal dua baris').max(50),
  })
  .strict()
  .refine((j) => j.lines.reduce((a, l) => a + l.debit - l.credit, 0) === 0, {
    message: 'Total debit harus sama dengan total kredit',
    path: ['lines'],
  });
export type ManualJournalInput = z.infer<typeof manualJournalSchema>;

export const reverseJournalSchema = z.object({ date: date.nullable().optional(), reason: text(200).min(3) }).strict();

export const cashTransferSchema = z
  .object({
    clientRef: uuid,
    fromAccountId: uuid,
    toAccountId: uuid,
    /** amount that leaves the source account */
    amount: positiveMoney,
    /** part of the amount kept by the bank or gateway (an expense) */
    fee: money.default(0),
    date,
    outletId: uuid.nullable().optional(),
    note: optText(200),
  })
  .strict()
  .refine((t) => t.fromAccountId !== t.toAccountId, { message: 'Akun asal dan tujuan harus berbeda', path: ['toAccountId'] })
  .refine((t) => t.fee < t.amount, { message: 'Biaya harus lebih kecil dari jumlah', path: ['fee'] });
export type CashTransferInput = z.infer<typeof cashTransferSchema>;

export const expenseSchema = z
  .object({
    clientRef: uuid,
    outletId: uuid.nullable().optional(),
    accountId: uuid,
    spentOn: date,
    amount: positiveMoney,
    description: text(200).min(2),
    payment: z.enum(PURCHASE_PAYMENTS).default('cash'),
    payAccountId: uuid.nullable().optional(),
    supplierId: uuid.nullable().optional(),
    dueOn: date.nullable().optional(),
    reference: optText(60),
  })
  .strict()
  .refine((e) => e.payment !== 'payable' || !!e.supplierId, { message: 'Pilih pemasok untuk biaya tempo', path: ['supplierId'] });
export type ExpenseInput = z.infer<typeof expenseSchema>;

export const closePeriodSchema = z.object({ through: date }).strict();

export const reportRangeSchema = z
  .object({ from: date, to: date, outletId: uuid.optional() })
  .strict()
  .refine((r) => r.from <= r.to, { message: 'Tanggal awal harus sebelum tanggal akhir', path: ['from'] });
