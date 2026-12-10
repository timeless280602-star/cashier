import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, createApp, loginAs, PASSWORD, registerOwner, totpFor, uniq } from './helpers';

let app: INestApplication;
beforeAll(async () => {
  app = await createApp();
});
afterAll(async () => {
  await app.close();
});

describe('registration and login', () => {
  it('registers an owner with a tenant, owner role and first outlet', async () => {
    const { me } = await registerOwner(app, { business: 'Kopi Uji', outlet: 'Kemang Raya' });
    expect(me.tenant.name).toBe('Kopi Uji');
    expect(me.tenant.role.key).toBe('owner');
    expect(me.tenant.allOutlets).toBe(true);
    expect(me.tenant.outlets).toHaveLength(1);
    expect(me.tenant.outlets[0].code).toBe('KR');
    expect(me.tenant.permissions).toContain('member.manage');
  });

  it('sets an httpOnly SameSite=Lax session cookie and never returns the token in the body', async () => {
    const c = new Client(app);
    const r = await c.post('/auth/register', { name: 'Rina', email: `${uniq()}@test.dev`, password: PASSWORD, businessName: 'Kopi Cookie' });
    const cookie = String(r.headers['set-cookie']);
    expect(cookie).toMatch(/tos_session=/);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(JSON.stringify(r.body)).not.toMatch(/tos_session/);
  });

  it('rejects a duplicate email and weak passwords', async () => {
    const { email } = await registerOwner(app);
    const c = new Client(app);
    const dup = await c.post('/auth/register', { name: 'Dup', email: email.toUpperCase(), password: PASSWORD, businessName: 'Dup Biz' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('EMAIL_TAKEN');
    const weak = await c.post('/auth/register', { name: 'Weak', email: `${uniq()}@test.dev`, password: 'short', businessName: 'W' });
    expect(weak.status).toBe(400);
    expect(weak.body.error.details.fields.password).toBeTruthy();
  });

  it('locks login after 5 failures, even for the right password, then reports Retry-After', async () => {
    const { email } = await registerOwner(app);
    const c = new Client(app);
    for (let i = 0; i < 5; i++) expect((await c.post('/auth/login', { email, password: 'wrong-password-1' })).status).toBe(401);
    const locked = await c.post('/auth/login', { email, password: PASSWORD });
    expect(locked.status).toBe(429);
    expect(locked.body.error.code).toBe('RATE_LIMITED');
    expect(Number(locked.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('gives the same error for unknown email and wrong password', async () => {
    const c = new Client(app);
    const a = await c.post('/auth/login', { email: `${uniq()}@nobody.dev`, password: 'whatever-123' });
    const { email } = await registerOwner(app);
    const b = await c.post('/auth/login', { email, password: 'whatever-123' });
    expect(a.status).toBe(401);
    expect(b.body).toEqual(a.body);
  });

  it('logs out and revokes the session server-side', async () => {
    const { email } = await registerOwner(app);
    const c = await loginAs(app, email);
    const cookie = (await c.get('/auth/me')).request.cookies;
    expect((await c.get('/auth/me')).status).toBe(200);
    expect((await c.post('/auth/logout')).status).toBe(200);
    expect((await c.get('/auth/me')).status).toBe(401);
    // replaying the old cookie value does not work either
    const replay = await request(app.getHttpServer()).get('/api/v1/auth/me').set('Cookie', cookie);
    expect(replay.status).toBe(401);
  });

  it('lists own sessions and revokes another one', async () => {
    const { email } = await registerOwner(app);
    const a = await loginAs(app, email);
    const b = await loginAs(app, email);
    const list = await a.get('/auth/sessions');
    const other = list.body.find((s: any) => !s.current);
    expect(list.body.length).toBeGreaterThanOrEqual(2);
    expect((await a.delete(`/auth/sessions/${other.id}`)).status).toBe(200);
    const bMe = await b.get('/auth/me');
    expect([200, 401]).toContain(bMe.status); // b may own a different "other"; at least one session is gone
    expect((await a.get('/auth/sessions')).body.length).toBe(list.body.length - 1);
  });

  it('changing password signs out other sessions', async () => {
    const { email } = await registerOwner(app);
    const a = await loginAs(app, email);
    const b = await loginAs(app, email);
    const r = await a.post('/auth/password', { currentPassword: PASSWORD, newPassword: 'new-password-999' });
    expect(r.status).toBe(200);
    expect((await b.get('/auth/me')).status).toBe(401);
    expect((await a.get('/auth/me')).status).toBe(200);
    await loginAs(app, email, 'new-password-999');
  });
});

describe('CSRF origin check', () => {
  it('rejects state-changing requests without the web origin', async () => {
    const r = await request(app.getHttpServer()).post('/api/v1/auth/login').send({ email: 'a@b.co', password: 'x' });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('BAD_ORIGIN');
    const evil = await request(app.getHttpServer()).post('/api/v1/auth/login').set('Origin', 'https://evil.example').send({});
    expect(evil.status).toBe(403);
  });
});

describe('MFA (TOTP)', () => {
  it('enrols, then requires a code at login, and rejects code replay', async () => {
    const { c, email } = await registerOwner(app);
    const setup = await c.post('/auth/mfa/setup');
    expect(setup.status).toBe(200);
    expect(setup.body.otpauthUrl).toMatch(/^otpauth:\/\/totp\//);
    const secret = setup.body.secret as string;
    expect((await c.post('/auth/mfa/enable', { code: '000000' })).status).toBe(400);
    const enableCode = totpFor(secret);
    expect((await c.post('/auth/mfa/enable', { code: enableCode })).status).toBe(200);

    const l = new Client(app);
    const login = await l.post('/auth/login', { email, password: PASSWORD });
    expect(login.body.mfaRequired).toBe(true);
    const blocked = await l.get('/outlets');
    expect(blocked.status).toBe(401);
    expect(blocked.body.error.code).toBe('MFA_REQUIRED');
    expect((await l.get('/auth/me')).body.mfaPending).toBe(true);
    expect((await l.patch('/auth/me/preferences', { appearance: { mode: 'dark' } })).status).toBe(401);

    // the code already used to enable MFA cannot be replayed
    expect((await l.post('/auth/mfa/verify', { code: enableCode })).status).toBe(400);
    expect((await l.post('/auth/mfa/verify', { code: totpFor(secret, 30) })).status).toBe(200);
    expect((await l.get('/outlets')).status).toBe(200);
  });

  it('stores the TOTP secret encrypted', async () => {
    const { c, email } = await registerOwner(app);
    const { body } = await c.post('/auth/mfa/setup');
    const { DbService } = await import('../src/infra/db.service');
    const user = await app.get(DbService).system.user.findUniqueOrThrow({ where: { email } });
    expect(user.mfaSecretEnc).toBeTruthy();
    expect(user.mfaSecretEnc).not.toContain(body.secret);
  });
});
