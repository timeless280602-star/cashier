import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().default(4000),
  DATABASE_URL: z.string().url(), // tos_app (RLS enforced)
  DATABASE_SYSTEM_URL: z.string().url(), // tos_system (BYPASSRLS) — auth & platform only
  REDIS_URL: z.string().url(),
  WEB_ORIGIN: z.string().url(), // allowed Origin for state-changing requests
  COOKIE_SECURE: z.enum(['true', 'false']).default('true').transform((v) => v === 'true'),
  TRUST_PROXY: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  SESSION_IDLE_HOURS: z.coerce.number().positive().default(12),
  SESSION_ABSOLUTE_DAYS: z.coerce.number().positive().default(14),
  DEVICE_SESSION_HOURS: z.coerce.number().positive().default(16),
  MFA_ENCRYPTION_KEY: z
    .string()
    .regex(/^[0-9a-f]{64}$/i, 'MFA_ENCRYPTION_KEY must be 32 bytes hex (openssl rand -hex 32)'),
  DEFAULT_PLAN_CODE: z.string().default('starter'),
  /**
   * Each business picks its own payment gateway in the back office (Midtrans, Xendit). `mock` is a
   * signed local sandbox that a business may only choose when this flag is on (dev/tests, never production).
   */
  PAYMENT_ALLOW_MOCK: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  /** Public base URL used to show webhook URLs to owners; defaults to WEB_ORIGIN (the web proxies /api). */
  PUBLIC_URL: z.preprocess((v) => (v === '' ? undefined : v), z.string().url().optional()),
  /** Where uploaded menu photos are written (a Docker volume in compose). S3 adapter later. */
  MEDIA_DIR: z.string().default('./var/media'),
  /** How often unpaid self-orders past their expiry are cancelled; 0 turns the sweeper off (tests). */
  SELF_ORDER_SWEEP_MS: z.coerce.number().int().min(0).default(30_000),
  /** How often the journal poster turns sales, stock movements and refunds into journals; 0 = only on demand (tests). */
  FINANCE_POST_MS: z.coerce.number().int().min(0).default(10_000),
  /** notification scanner period; 0 = off (tests call scan() directly) */
  NOTIFY_SCAN_MS: z.coerce.number().int().min(0).default(60_000),
  /** How often lapsed loyalty points expire and tiers follow the rolling year; 0 = off (tests). */
  LOYALTY_SWEEP_MS: z.coerce.number().int().min(0).default(3_600_000),
}).refine((c) => !(c.PAYMENT_ALLOW_MOCK && c.NODE_ENV === 'production'), {
  message: 'PAYMENT_ALLOW_MOCK is not allowed in production',
  path: ['PAYMENT_ALLOW_MOCK'],
});

export type AppConfig = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment:\n${issues}`);
  }
  return parsed.data;
}

export const CONFIG = Symbol('CONFIG');
