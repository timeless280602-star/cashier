import { z } from 'zod';

/** Phase 8: the till's cash drawer (optional session, cash in/out, count). */
const money = z.number().int().min(0).max(1_000_000_000_000);
const approverSchema = z.object({ membershipId: z.string().uuid(), pin: z.string().regex(/^\d{4,8}$/) }).strict();

export const CASH_MOVEMENT_KINDS = ['float_in', 'drop', 'expense', 'no_sale'] as const;
export type CashMovementKind = (typeof CASH_MOVEMENT_KINDS)[number];
export const CASH_MOVEMENT_LABEL: Record<CashMovementKind, string> = {
  float_in: 'Tambah uang kembalian',
  drop: 'Setor ke brankas/bank',
  expense: 'Bayar keperluan dari laci',
  no_sale: 'Buka laci tanpa transaksi',
};

export const cashSessionOpenSchema = z.object({ openingFloat: money }).strict();
export const cashMovementSchema = z
  .object({
    kind: z.enum(CASH_MOVEMENT_KINDS),
    amount: money.default(0),
    reason: z.string().trim().min(3, 'Tulis alasan (min. 3 huruf)').max(200),
    approver: approverSchema.optional(),
  })
  .strict()
  .refine((m) => (m.kind === 'no_sale' ? m.amount === 0 : m.amount > 0), { message: 'Isi nominal', path: ['amount'] });
export const cashSessionCloseSchema = z
  .object({ countedCash: money, note: z.string().trim().max(300).nullable().optional(), approver: approverSchema.optional() })
  .strict();
export const cashSessionQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(30),
  outletId: z.string().uuid().optional(),
  status: z.enum(['open', 'closed']).optional(),
});
