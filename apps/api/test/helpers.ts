import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { authenticator } from 'otplib';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { DbService } from '../src/infra/db.service';
import { RedisService } from '../src/infra/redis.service';
import { TEST_ENV } from './env';

let seq = 0;
export const uniq = (p = 'u') => `${p}${Date.now().toString(36)}${(seq++).toString(36)}`;

export async function createApp() {
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = mod.createNestApplication({ rawBody: true });
  configureApp(app);
  await app.init();
  await app.get(RedisService).client.flushdb();
  return app;
}

/** A browser-like client: keeps cookies, always sends the allowed Origin. */
export class Client {
  readonly agent: ReturnType<typeof request.agent>;
  constructor(readonly app: INestApplication) {
    this.agent = request.agent(app.getHttpServer());
  }
  get(url: string) {
    return this.agent.get(`/api/v1${url}`);
  }
  post(url: string, body?: object) {
    return this.agent.post(`/api/v1${url}`).set('Origin', TEST_ENV.WEB_ORIGIN).send(body ?? {});
  }
  patch(url: string, body?: object) {
    return this.agent.patch(`/api/v1${url}`).set('Origin', TEST_ENV.WEB_ORIGIN).send(body ?? {});
  }
  put(url: string, body?: object) {
    return this.agent.put(`/api/v1${url}`).set('Origin', TEST_ENV.WEB_ORIGIN).send(body ?? {});
  }
  delete(url: string) {
    return this.agent.delete(`/api/v1${url}`).set('Origin', TEST_ENV.WEB_ORIGIN);
  }
}

export const PASSWORD = 'kopisusu-12345';

export async function registerOwner(app: INestApplication, opts: { business?: string; outlet?: string } = {}) {
  const c = new Client(app);
  const email = `${uniq('owner')}@test.dev`;
  const r = await c.post('/auth/register', {
    name: 'Owner Test',
    email,
    password: PASSWORD,
    businessName: opts.business ?? `Biz ${uniq()}`,
    outletName: opts.outlet ?? 'Kemang',
  });
  if (r.status !== 201) throw new Error(`register failed ${r.status} ${JSON.stringify(r.body)}`);
  const me = await c.get('/auth/me');
  return { c, email, tenantId: r.body.tenantId as string, me: me.body };
}

export async function loginAs(app: INestApplication, email: string, password = PASSWORD) {
  const c = new Client(app);
  const r = await c.post('/auth/login', { email, password });
  if (r.status !== 200) throw new Error(`login failed ${r.status} ${JSON.stringify(r.body)}`);
  return c;
}

/** Sets a tenant's plan directly (stands in for the platform admin in tests that need more outlets). */
export async function setPlan(app: INestApplication, tenantId: string, code: string) {
  const db = app.get(DbService);
  const plan = await db.system.plan.findUniqueOrThrow({ where: { code } });
  await db.system.tenant.update({ where: { id: tenantId }, data: { planId: plan.id } });
}

export async function roleId(c: Client, key: string): Promise<string> {
  const r = await c.get('/roles');
  const role = r.body.find((x: any) => x.key === key);
  if (!role) throw new Error(`role ${key} not found: ${JSON.stringify(r.body)}`);
  return role.id;
}

/** Owner invites `email` with role `key`; the invitee accepts by creating an account. Returns the invitee's client. */
export async function inviteAndAccept(app: INestApplication, owner: Client, key: string, scope: { allOutlets?: boolean; outletIds?: string[] }) {
  const email = `${uniq(key)}@test.dev`;
  const inv = await owner.post('/invitations', { email, roleId: await roleId(owner, key), allOutlets: false, outletIds: [], ...scope });
  if (inv.status !== 201) throw new Error(`invite failed ${inv.status} ${JSON.stringify(inv.body)}`);
  const token = (inv.body.link as string).split('/invite/')[1]!;
  const c = new Client(app);
  const acc = await c.post(`/invitations/token/${token}/accept`, { name: `Staf ${key}`, password: PASSWORD });
  if (acc.status !== 200) throw new Error(`accept failed ${acc.status} ${JSON.stringify(acc.body)}`);
  const me = await c.get('/auth/me');
  return { c, email, membershipId: acc.body.membershipId as string, me: me.body };
}

export const totpFor = (secret: string, offsetSec = 0) =>
  authenticator.clone({ epoch: Date.now() + offsetSec * 1000 }).generate(secret);
