import { z } from 'zod';

const uuid = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Tanggal harus YYYY-MM-DD');

export const INSIGHT_DIMENSIONS = [
  'day',
  'week',
  'month',
  'hour',
  'weekday',
  'outlet',
  'category',
  'product',
  'employee',
  'payment',
  'channel',
  'type',
  'segment',
] as const;
export type InsightDimension = (typeof INSIGHT_DIMENSIONS)[number];

export const ORDER_TYPES = ['dine_in', 'takeaway', 'delivery', 'pickup'] as const;
export const PAYMENT_METHODS = ['cash', 'qris', 'card', 'ewallet', 'va'] as const;

/** Filters shared by every analytics view and export. `segment`: member, guest, or tier:<id>. */
export const insightFilterShape = {
  from: date,
  to: date,
  outletId: uuid.optional(),
  channel: z.enum(['pos', 'self_order']).optional(),
  type: z.enum(ORDER_TYPES).optional(),
  employeeId: uuid.optional(),
  method: z.enum(PAYMENT_METHODS).optional(),
  segment: z
    .string()
    .regex(/^(member|guest|tier:[0-9a-f-]{36})$/, 'Segmen tidak dikenal')
    .optional(),
  categoryId: uuid.optional(),
};

const checkRange = (r: { from: string; to: string }, ctx: z.RefinementCtx) => {
  if (r.from > r.to)
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Tanggal awal harus sebelum tanggal akhir',
      path: ['from'],
    });
  else if (Date.parse(r.to) - Date.parse(r.from) > 366 * 86_400_000)
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Periode paling panjang 1 tahun', path: ['to'] });
};

export const insightFilterSchema = z.object(insightFilterShape).strict().superRefine(checkRange);
export type InsightFilter = z.infer<typeof insightFilterSchema>;

export const insightBreakdownSchema = z
  .object({ ...insightFilterShape, by: z.enum(INSIGHT_DIMENSIONS) })
  .strict()
  .superRefine(checkRange);
export type InsightBreakdownQuery = z.infer<typeof insightBreakdownSchema>;

export const insightForecastSchema = z
  .object({ outletId: uuid.optional(), horizon: z.coerce.number().int().min(7).max(28).default(14) })
  .strict();

export const EXPORT_REPORTS = [
  'overview',
  'breakdown',
  'menu',
  'hours',
  'outlets',
  'promotions',
  'customers',
  'forecast',
  'profit-loss',
  'balance-sheet',
  'cash-flow',
] as const;
export type ExportReport = (typeof EXPORT_REPORTS)[number];
export const EXPORT_FORMATS = ['csv', 'xlsx', 'pdf'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

/** Export takes the same filters as the view it exports; balance sheet uses `asOf` (defaults to `to`). */
export const insightExportSchema = z
  .object({
    ...insightFilterShape,
    from: date.optional(),
    to: date.optional(),
    asOf: date.optional(),
    by: z.enum(INSIGHT_DIMENSIONS).optional(),
    horizon: z.coerce.number().int().min(7).max(28).optional(),
    report: z.enum(EXPORT_REPORTS),
    format: z.enum(EXPORT_FORMATS),
  })
  .strict();
export type InsightExportQuery = z.infer<typeof insightExportSchema>;
