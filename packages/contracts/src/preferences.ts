import { z } from 'zod';
import { NOTIFICATION_KINDS, type NotificationKind } from './notifications';

/** Personal appearance and onboarding, stored per user (follows them to every device, the till included). */
export const FONT_SCALES = ['sm', 'md', 'lg'] as const;
export type FontScale = (typeof FONT_SCALES)[number];
export const FONT_SCALE_LABEL: Record<FontScale, string> = { sm: 'Kecil', md: 'Sedang', lg: 'Besar' };
/** multiplier on every font size */
export const FONT_SCALE_FACTOR: Record<FontScale, number> = { sm: 0.9, md: 1, lg: 1.15 };
export const THEME_MODES = ['light', 'dark', 'system'] as const;
export type ThemeMode = (typeof THEME_MODES)[number];
export const TOURS = ['app', 'pos', 'kds'] as const;
export type TourKey = (typeof TOURS)[number];

const hex = z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'Format warna #RRGGBB');
export const appearanceSchema = z
  .object({
    /** null = follow the business colour */
    accent: hex.nullable().optional(),
    fontScale: z.enum(FONT_SCALES).optional(),
    mode: z.enum(THEME_MODES).optional(),
  })
  .strict();
export type Appearance = z.infer<typeof appearanceSchema>;
export const preferencesUpdateSchema = z
  .object({
    appearance: appearanceSchema.optional(),
    /** a tour finished or skipped; null shows it again */
    tours: z.record(z.enum(TOURS), z.enum(['done', 'skipped']).nullable()).optional(),
    /** notification kinds this person does not want to see */
    notifications: z.object({ mute: z.array(z.enum(NOTIFICATION_KINDS)).max(NOTIFICATION_KINDS.length) }).strict().optional(),
  })
  .strict();
export interface UserPreferences {
  appearance?: Appearance;
  tours?: Partial<Record<TourKey, 'done' | 'skipped'>>;
  notifications?: { mute: NotificationKind[] };
}
