/**
 * Phase 9 release checks that guard every future table and route, not one feature:
 * - every table holding tenant data has row-level security on (the API role sees only its tenant's rows);
 * - the API role cannot read secrets (password hashes, MFA secrets, sessions);
 * - writes from a browser need the allowed Origin (CSRF), and the API sends hardening headers.
 * (Sign-in lockout and rate limits are covered in auth, devices, customers and selforder tests.)
 */
import type { INestApplication } from '@nestjs/common';
import { Client as PgClient } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_ENV } from './env';
import { createApp, registerOwner } from './helpers';

let app: INestApplication;
beforeAll(async () => {
  app = await createApp();
});
afterAll(async () => app?.close());

describe('release security checks', () => {
  it('every tenant table has row-level security, and the app role cannot read secrets', async () => {
    const pg = new PgClient({ connectionString: TEST_ENV.DATABASE_OWNER_URL });
    await pg.connect();
    try {
      const { rows } = await pg.query<{ t: string; rls: boolean }>(`
        SELECT c.relname AS t, c.relrowsecurity AS rls FROM pg_class c
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
          AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped)`);
      expect(rows.length).toBeGreaterThan(60);
      // sessions carry the selected tenant but are identity data: the app role has no grant on them at all
      expect(rows.filter((r) => !r.rls && r.t !== 'sessions').map((r) => r.t)).toEqual([]);
      const priv = async (sql: string) => (await pg.query<{ ok: boolean }>(sql)).rows[0]!.ok;
      expect(await priv(`SELECT has_table_privilege('tos_app', 'sessions', 'SELECT') AS ok`)).toBe(false);
      expect(await priv(`SELECT has_column_privilege('tos_app', 'users', 'password_hash', 'SELECT') AS ok`)).toBe(false);
      expect(await priv(`SELECT has_column_privilege('tos_app', 'users', 'mfa_secret_enc', 'SELECT') AS ok`)).toBe(false);
      expect(await priv(`SELECT has_column_privilege('tos_app', 'users', 'preferences', 'UPDATE') AS ok`)).toBe(false);
      expect(await priv(`SELECT rolbypassrls AS ok FROM pg_roles WHERE rolname = 'tos_app'`)).toBe(false);
    } finally {
      await pg.end();
    }
  });

  it('browser writes need the allowed Origin; responses carry hardening headers', async () => {
    const o = await registerOwner(app);
    const s = request(app.getHttpServer());
    // the session cookie alone is not enough from another site
    const cookie = (await o.c.get('/auth/me')).request.cookies as unknown as string;
    const evil = await s.patch('/api/v1/auth/me/preferences').set('Origin', 'https://evil.example').set('Cookie', cookie ?? '').send({ appearance: { mode: 'dark' } });
    expect([401, 403]).toContain(evil.status);
    const noOrigin = await o.c.agent.patch('/api/v1/auth/me/preferences').send({ appearance: { mode: 'dark' } });
    expect(noOrigin.status).toBe(403);
    const ok = await o.c.patch('/auth/me/preferences', { appearance: { mode: 'dark' } });
    expect(ok.status).toBe(200);
    const h = (await s.get('/health')).headers;
    expect(h['x-content-type-options']).toBe('nosniff');
    expect(h['x-powered-by']).toBeUndefined();
  });

});
