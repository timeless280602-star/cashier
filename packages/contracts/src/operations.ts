import { z } from 'zod';

const uuid = z.string().uuid();
const name = z.string().trim().min(1, 'Wajib diisi').max(60);
const sortOrder = z.number().int().min(0).max(10_000);

// ---------------------------------------------------------------- stations & routing
export const STATION_KINDS = ['kitchen', 'bar', 'pastry', 'other'] as const;
export const stationSchema = z
  .object({
    outletId: uuid,
    name,
    kind: z.enum(STATION_KINDS),
    isDefault: z.boolean().default(false),
    sortOrder: sortOrder.optional(),
    /** categories whose items this station prepares at this outlet */
    categoryIds: z.array(uuid).max(200).default([]),
  })
  .strict();
export const stationUpdateSchema = stationSchema.omit({ outletId: true }).partial().extend({ status: z.enum(['active', 'archived']).optional() }).strict();
export const deviceStationSchema = z.object({ stationId: uuid.nullable() }).strict();

// ---------------------------------------------------------------- KDS
export const kdsItemBumpSchema = z.object({ status: z.enum(['preparing', 'ready']) }).strict();
export const kdsTicketBumpSchema = z.object({ status: z.enum(['preparing', 'ready']), stationId: uuid.nullable().optional() }).strict();
export const kdsQuerySchema = z.object({ outletId: uuid.optional(), stationId: uuid.optional() });

// ---------------------------------------------------------------- floor plan
export const areaSchema = z.object({ outletId: uuid, name, sortOrder: sortOrder.optional() }).strict();
export const areaUpdateSchema = areaSchema.omit({ outletId: true }).partial().strict();
const geometry = {
  x: z.number().int().min(0).max(200),
  y: z.number().int().min(0).max(200),
  w: z.number().int().min(1).max(20),
  h: z.number().int().min(1).max(20),
};
export const tableSchema = z
  .object({
    areaId: uuid,
    label: z.string().trim().min(1, 'Wajib diisi').max(12),
    seats: z.number().int().min(1).max(50),
    shape: z.enum(['square', 'round', 'rect']).default('square'),
    ...geometry,
  })
  .strict();
export const tableUpdateSchema = tableSchema.partial().extend({ status: z.enum(['active', 'archived']).optional() }).strict();
export const tableLayoutSchema = z.object({ tables: z.array(z.object({ id: uuid, ...geometry }).strict()).min(1).max(300) }).strict();

// ---------------------------------------------------------------- table sessions
export const sessionOpenSchema = z
  .object({ tableId: uuid, guestCount: z.number().int().min(1).max(200), note: z.string().trim().max(200).nullable().optional(), reservationId: uuid.optional() })
  .strict();
export const sessionMoveSchema = z.object({ toTableId: uuid }).strict();
export const sessionMergeSchema = z.object({ intoSessionId: uuid }).strict();

// ---------------------------------------------------------------- split & merge bills
export const orderSplitSchema = z
  .object({ items: z.array(z.object({ itemId: uuid, qty: z.number().int().min(1).max(999) }).strict()).min(1).max(200) })
  .strict();
export const orderMergeSchema = z.object({ orderIds: z.array(uuid).min(1).max(30) }).strict();

// ---------------------------------------------------------------- reservations
export const reservationSchema = z
  .object({
    outletId: uuid,
    tableId: uuid.nullable().optional(),
    customerName: z.string().trim().min(1, 'Wajib diisi').max(80),
    phone: z.string().trim().regex(/^[0-9+ -]{6,20}$/, 'Nomor tidak valid').nullable().optional(),
    partySize: z.number().int().min(1).max(200),
    startsAt: z.string().datetime({ offset: true }),
    durationMin: z.number().int().min(15).max(720).default(90),
    note: z.string().trim().max(300).nullable().optional(),
  })
  .strict();
export const reservationUpdateSchema = reservationSchema
  .omit({ outletId: true })
  .partial()
  .extend({ status: z.enum(['booked', 'cancelled', 'no_show', 'completed']).optional() })
  .strict();
export const reservationListSchema = z.object({ outletId: uuid, date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) });
