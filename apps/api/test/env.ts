/** Test environment. CI provides the same variables; values here are local defaults. */
const PG = process.env.TEST_PG_HOST ?? 'localhost:5432';
export const TEST_DB = 'tenant_os_test';
export const TEST_ENV: Record<string, string> = {
  NODE_ENV: 'test',
  DATABASE_URL: `postgresql://tos_app:${process.env.TOS_APP_PASSWORD ?? 'app_dev'}@${PG}/${TEST_DB}`,
  DATABASE_SYSTEM_URL: `postgresql://tos_system:${process.env.TOS_SYSTEM_PASSWORD ?? 'system_dev'}@${PG}/${TEST_DB}`,
  DATABASE_OWNER_URL: `postgresql://tos_owner:${process.env.TOS_OWNER_PASSWORD ?? 'owner_dev'}@${PG}/${TEST_DB}`,
  TEST_DATABASE_ADMIN_URL: process.env.TEST_DATABASE_ADMIN_URL ?? `postgresql://postgres:postgres@${PG}/postgres`,
  REDIS_URL: process.env.TEST_REDIS_URL ?? 'redis://localhost:6379/15',
  WEB_ORIGIN: 'http://web.test',
  COOKIE_SECURE: 'false',
  MFA_ENCRYPTION_KEY: '0'.repeat(63) + '1',
  DEFAULT_PLAN_CODE: 'starter',
  SEED_ADMIN_EMAIL: 'admin@tenantos.test',
  SEED_ADMIN_PASSWORD: 'admin-pass-12345',
  PAYMENT_ALLOW_MOCK: 'true',
  MEDIA_DIR: '/tmp/tos-test-media',
  SELF_ORDER_SWEEP_MS: '0',
  FINANCE_POST_MS: '0',
  NOTIFY_SCAN_MS: '0',
};
