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
