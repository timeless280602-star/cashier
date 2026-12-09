import type { INestApplication } from '@nestjs/common';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp, inviteAndAccept, registerOwner } from './helpers';
import { TEST_ENV } from './env';

describe('personal appearance, onboarding tours, business logo', () => {
  let app: INestApplication;
  beforeAll(async () => {
    app = await createApp();
  });
  afterAll(async () => app?.close());

  it('each user keeps their own accent, font size, mode and tour progress', async () => {
    const o = await registerOwner(app);
    const me0 = await o.c.get('/auth/me');
    expect(me0.body.user.preferences).toEqual({});
    const r = await o.c.patch('/auth/me/preferences', { appearance: { accent: '#1D4ED8', fontScale: 'lg', mode: 'dark' }, tours: { app: 'skipped' } });
    expect(r.status).toBe(200);
    // a partial update merges; null on a tour shows it again
    await o.c.patch('/auth/me/preferences', { appearance: { fontScale: 'sm' }, tours: { pos: 'done' } });
    await o.c.patch('/auth/me/preferences', { tours: { app: null } });
    const me = await o.c.get('/auth/me');
    expect(me.body.user.preferences).toEqual({ appearance: { accent: '#1D4ED8', fontScale: 'sm', mode: 'dark' }, tours: { pos: 'done' } });
    expect((await o.c.patch('/auth/me/preferences', { appearance: { accent: 'blue' } })).status).toBe(400);
    expect((await o.c.patch('/auth/me/preferences', { appearance: { fontScale: 'xl' } })).status).toBe(400);
    expect((await o.c.patch('/auth/me/preferences', { secret: 1 })).status).toBe(400);
    // another person in the same business has their own
    const cashier = await inviteAndAccept(app, o.c, 'cashier', { allOutlets: true });
    expect((await cashier.c.get('/auth/me')).body.user.preferences).toEqual({});
  });

  it('the owner uploads a logo, gets its colours, and it shows on the app, the till and the QR menu', async () => {
    const o = await registerOwner(app);
    // a logo: rust circle with a cream ring on white paper
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><rect width="300" height="300" fill="#ffffff"/><circle cx="150" cy="150" r="120" fill="#943F2D"/><circle cx="150" cy="150" r="60" fill="#1F5F4A"/></svg>');
    const png = await sharp(svg).png().toBuffer();
    const up = await o.c.agent.post('/api/v1/media/logo').set('Origin', TEST_ENV.WEB_ORIGIN).attach('file', png, { filename: 'logo.png', contentType: 'image/png' });
    expect(up.status).toBe(201);
    expect(up.body.logoUrl).toMatch(/^\/api\/v1\/media\/[a-z0-9]{24}\.webp$/);
    expect(up.body.palette.length).toBeGreaterThanOrEqual(2);
    const near = (hex: string, want: string) => {
      const p = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
      const [a, b] = [p(hex), p(want)];
      return Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!) < 30;
    };
    expect(near(up.body.palette[0], '#943F2D')).toBe(true); // the dominant brand colour first, white paper ignored
    expect(up.body.palette.some((h: string) => near(h, '#1F5F4A'))).toBe(true);
    const img = await o.c.get(up.body.logoUrl.replace('/api/v1', ''));
    expect(img.status).toBe(200);
    expect((await sharp(img.body).metadata()).width).toBe(512);
    expect((await o.c.get('/auth/me')).body.tenant.logoUrl).toBe(up.body.logoUrl);
    expect((await o.c.get('/tenant')).body.logoUrl).toBe(up.body.logoUrl);

    const cover = await o.c.agent.post('/api/v1/media/cover').set('Origin', TEST_ENV.WEB_ORIGIN).attach('file', png, { filename: 'c.png', contentType: 'image/png' });
    expect(cover.status).toBe(201);
    expect((await o.c.get('/tenant')).body.coverUrl).toBe(cover.body.coverUrl);

    // only people who may change business settings
    const cashier = await inviteAndAccept(app, o.c, 'cashier', { allOutlets: true });
    expect((await cashier.c.agent.post('/api/v1/media/logo').set('Origin', TEST_ENV.WEB_ORIGIN).attach('file', png, { filename: 'l.png', contentType: 'image/png' })).status).toBe(403);
    expect((await o.c.agent.post('/api/v1/media/logo').set('Origin', TEST_ENV.WEB_ORIGIN).attach('file', Buffer.from('nope'), { filename: 'l.png', contentType: 'image/png' })).status).toBe(400);

    expect((await o.c.agent.delete('/api/v1/media/logo').set('Origin', TEST_ENV.WEB_ORIGIN)).status).toBe(204);
    expect((await o.c.get('/tenant')).body.logoUrl).toBeNull();
    const audit = await o.c.get('/audit-logs?action=tenant.');
    const actions = audit.body.items.map((a: { action: string }) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['tenant.logo_updated', 'tenant.cover_updated', 'tenant.logo_removed']));
  });
});
