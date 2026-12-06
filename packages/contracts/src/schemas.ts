import { z } from 'zod';
import { isPermission } from './permissions';

const email = z.string().trim().toLowerCase().email('Email tidak valid').max(254);
const password = z
  .string()
  .min(10, 'Password minimal 10 karakter')
  .max(200)
  .refine((v) => /[a-zA-Z]/.test(v) && /\d/.test(v), 'Password harus berisi huruf dan angka');
const name = z.string().trim().min(2, 'Minimal 2 karakter').max(120);
const uuid = z.string().uuid();
const totp = z.string().trim().regex(/^\d{6}$/, 'Kode harus 6 digit');
const pin = z.string().regex(/^\d{6}$/, 'PIN harus 6 digit');
const timezone = z
  .string()
  .max(64)
  .refine((tz) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  }, 'Zona waktu tidak dikenal');

export const registerSchema = z.object({
  name,
  email,
  password,
  businessName: name,
  outletName: name.optional(),
});
export type RegisterInput = z.infer<typeof registerSchema>;

export const loginSchema = z.object({ email, password: z.string().min(1).max(200) });
export type LoginInput = z.infer<typeof loginSchema>;

export const mfaCodeSchema = z.object({ code: totp });
export const mfaDisableSchema = z.object({ code: totp, password: z.string().min(1).max(200) });
export const switchTenantSchema = z.object({ tenantId: uuid });

export const tenantUpdateSchema = z
  .object({
    name: name.optional(),
    timezone: timezone.optional(),
    locale: z.enum(['id-ID', 'en-US']).optional(),
    brandColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'Format warna #RRGGBB').optional(),
  })
  .strict();

export const outletCreateSchema = z.object({
  name,
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{2,8}$/, 'Kode 2-8 huruf/angka'),
  address: z.string().trim().max(300).optional(),
  phone: z.string().trim().max(30).optional(),
  timezone: timezone.optional(),
});
export const outletUpdateSchema = outletCreateSchema.partial().strict();

export const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).optional(),
  status: z.string().trim().max(20).optional(),
});
export type ListQuery = z.infer<typeof listQuerySchema>;

const outletScope = {
  allOutlets: z.boolean().default(false),
  outletIds: z.array(uuid).max(200).default([]),
};
const refineScope = (v: { allOutlets: boolean; outletIds: string[] }) => v.allOutlets || v.outletIds.length > 0;
const scopeMessage = { message: 'Pilih minimal satu outlet atau semua outlet', path: ['outletIds'] };

export const invitationCreateSchema = z
  .object({ email, roleId: uuid, ...outletScope })
  .refine(refineScope, scopeMessage);

export const invitationAcceptSchema = z.object({ name: name.optional(), password: password.optional() });

export const memberUpdateSchema = z
  .object({
    roleId: uuid.optional(),
    status: z.enum(['active', 'suspended']).optional(),
    allOutlets: z.boolean().optional(),
    outletIds: z.array(uuid).max(200).optional(),
  })
  .strict();

export const memberPinSchema = z.object({ pin });

const permissionList = z
  .array(z.string())
  .max(200)
  .refine((list) => list.every(isPermission), 'Permission tidak dikenal')
  .transform((list) => [...new Set(list)]);

export const roleCreateSchema = z.object({ name, permissions: permissionList });
export const roleUpdateSchema = z.object({ name: name.optional(), permissions: permissionList.optional() }).strict();

export const deviceCreateSchema = z.object({
  name,
  type: z.enum(['pos', 'kds']),
  outletId: uuid,
});
export const deviceActivateSchema = z.object({ code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{8}$/) });
export const pinLoginSchema = z.object({ membershipId: uuid, pin });

export const platformTenantUpdateSchema = z
  .object({ status: z.enum(['active', 'suspended']).optional(), planId: uuid.optional() })
  .strict();
