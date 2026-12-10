import type { z } from 'zod';
import { mediaUrl } from '../../common/media-url';
import type { preferencesUpdateSchema, TourKey, UserPreferences } from '@tenant-os/contracts';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { authenticator } from 'otplib';
import type { Response } from 'express';
import { provisionTenant } from '@tenant-os/db';
import type { LoginInput, RegisterInput } from '@tenant-os/contracts';
import { CONFIG, type AppConfig } from '../../config';
import { DbService } from '../../infra/db.service';
import { RateLimiter, RedisService } from '../../infra/redis.service';
import { AuditService } from '../audit/audit.service';
import { SessionService } from './session.service';
import { decrypt, dummyVerify, encrypt, hashSecret, verifySecret } from '../../common/crypto';
import { AppError, badRequest, conflict, forbidden } from '../../common/errors';
import type { AuthContext } from '../../common/auth-context';

authenticator.options = { window: 1, step: 30, digits: 6 };

export const LOGIN_MAX_FAILURES = 5;
const LOGIN_WINDOW_SEC = 15 * 60;
const IP_MAX_FAILURES = 50;

interface Meta {
  ip?: string;
  userAgent?: string;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly db: DbService,
    private readonly limiter: RateLimiter,
    private readonly redis: RedisService,
    private readonly audit: AuditService,
    private readonly sessions: SessionService,
    @Inject(CONFIG) private readonly cfg: AppConfig,
  ) {}

  async register(input: RegisterInput, res: Response, meta: Meta) {
    await this.limiter.assertAllowed(`register:ip:${meta.ip}`, 20);
    await this.limiter.hit(`register:ip:${meta.ip}`, 3600);
    const exists = await this.db.system.user.findUnique({ where: { email: input.email }, select: { id: true } });
    if (exists) throw conflict('EMAIL_TAKEN', 'Email sudah terdaftar. Silakan masuk.');
    const passwordHash = await hashSecret(input.password);
    return this.db.system.$transaction(async (tx) => {
      const user = await tx.user.create({ data: { email: input.email, name: input.name, passwordHash } });
      const { tenant, outlet } = await provisionTenant(tx, {
        userId: user.id,
        businessName: input.businessName,
        planCode: this.cfg.DEFAULT_PLAN_CODE,
        outletName: input.outletName,
      });
      await this.audit.log(tx, {
        tenantId: tenant.id,
        actorUserId: user.id,
        action: 'tenant.created',
        entityType: 'tenant',
        entityId: tenant.id,
        data: { name: tenant.name, firstOutlet: outlet?.name ?? null },
        ip: meta.ip,
      });
      await this.sessions.create(tx, res, { userId: user.id, tenantId: tenant.id, ...meta });
      return { userId: user.id, tenantId: tenant.id };
    });
  }

  async login(input: LoginInput, res: Response, meta: Meta) {
    const emailKey = `login:email:${input.email}`;
    const ipKey = `login:ip:${meta.ip}`;
    await this.limiter.assertAllowed(emailKey, LOGIN_MAX_FAILURES);
    await this.limiter.assertAllowed(ipKey, IP_MAX_FAILURES);

    const user = await this.db.system.user.findUnique({ where: { email: input.email } });
    const ok = user ? await verifySecret(user.passwordHash, input.password) : await dummyVerify(input.password);
    if (!user || !ok || user.status !== 'active') {
      const n = await this.limiter.hit(emailKey, LOGIN_WINDOW_SEC);
      await this.limiter.hit(ipKey, LOGIN_WINDOW_SEC);
      if (user && n === LOGIN_MAX_FAILURES)
        await this.db.system.$transaction((tx) =>
          this.audit.log(tx, { tenantId: null, actorUserId: user.id, action: 'auth.login_locked', entityType: 'user', entityId: user.id, ip: meta.ip }),
        );
      throw new AppError(HttpStatus.UNAUTHORIZED, 'INVALID_CREDENTIALS', 'Email atau password salah');
    }
    await this.limiter.reset(emailKey);

    const membership = await this.db.system.membership.findFirst({
      where: { userId: user.id, status: 'active', tenant: { status: 'active' } },
      orderBy: { createdAt: 'asc' },
      select: { tenantId: true },
    });
    await this.db.system.$transaction(async (tx) => {
      await this.sessions.create(tx, res, {
        userId: user.id,
        tenantId: membership?.tenantId ?? null,
        mfaPending: user.mfaEnabled,
        ...meta,
      });
      if (membership)
        await this.audit.log(tx, {
          tenantId: membership.tenantId,
          actorUserId: user.id,
          action: 'auth.login',
          entityType: 'user',
          entityId: user.id,
          ip: meta.ip,
        });
    });
    return { mfaRequired: user.mfaEnabled };
  }

  async verifyMfa(auth: AuthContext, code: string) {
    if (!auth.mfaPending) return { ok: true };
    const key = `mfa:${auth.sessionId}`;
    await this.limiter.assertAllowed(key, 5);
    const user = await this.db.system.user.findUniqueOrThrow({ where: { id: auth.user.id } });
    if (!user.mfaSecretEnc || !(await this.checkTotp(user.id, user.mfaSecretEnc, code))) {
      await this.limiter.hit(key, 15 * 60);
      throw badRequest('INVALID_CODE', 'Kode tidak valid');
    }
    await this.db.system.session.update({ where: { id: auth.sessionId }, data: { mfaPending: false } });
    return { ok: true };
  }

  /** Merges appearance and tour progress into the signed-in user's preferences. */
  async updatePreferences(auth: AuthContext, b: z.infer<typeof preferencesUpdateSchema>) {
    const u = await this.db.system.user.findUniqueOrThrow({ where: { id: auth.user.id }, select: { preferences: true } });
    const cur = (u.preferences ?? {}) as UserPreferences;
    const tours = { ...cur.tours };
    for (const [k, v] of Object.entries(b.tours ?? {})) {
      if (v === null) delete tours[k as TourKey];
      else tours[k as TourKey] = v;
    }
    const next: UserPreferences = { appearance: { ...cur.appearance, ...b.appearance }, tours, ...(b.notifications ?? cur.notifications ? { notifications: b.notifications ?? cur.notifications } : {}) };
    await this.db.system.user.update({ where: { id: auth.user.id }, data: { preferences: next as object } });
    return next;
  }

  async logout(auth: AuthContext | undefined, res: Response) {
    if (auth) await this.db.system.session.update({ where: { id: auth.sessionId }, data: { revokedAt: new Date() } });
    this.sessions.clear(res);
  }

  async me(auth: AuthContext) {
    const memberships = await this.db.system.membership.findMany({
      where: { userId: auth.user.id, status: 'active' },
      include: { tenant: { select: { id: true, name: true, slug: true, status: true } }, role: { select: { name: true } } },
      orderBy: { createdAt: 'asc' },
    });
    let tenant = null;
    if (auth.tenant) {
      const t = await this.db.system.tenant.findUniqueOrThrow({ where: { id: auth.tenant.id }, include: { plan: true } });
      const outlets = await this.db.system.outlet.findMany({
        where: {
          tenantId: t.id,
          status: 'active',
          ...(auth.tenant.allOutlets ? {} : { id: { in: auth.tenant.outletIds } }),
        },
        select: { id: true, name: true, code: true },
        orderBy: { createdAt: 'asc' },
      });
      tenant = {
        id: t.id,
        name: t.name,
        slug: t.slug,
        timezone: t.timezone,
        locale: t.locale,
        currency: t.currency,
        brandColor: t.brandColor,
        logoUrl: mediaUrl(t.logoKey),
        plan: { code: t.plan.code, name: t.plan.name },
        role: { key: auth.tenant.roleKey },
        // Phase 8: the till stamps offline sales with who was signed in
        membershipId: auth.tenant.membershipId,
        permissions: auth.tenant.permissions,
        allOutlets: auth.tenant.allOutlets,
        outlets,
      };
    }
    const prefs = await this.db.system.user.findUnique({ where: { id: auth.user.id }, select: { preferences: true } });
    return {
      user: { ...auth.user, preferences: (prefs?.preferences ?? {}) as UserPreferences },
      mfaPending: auth.mfaPending,
      device: auth.device ?? null,
      tenant,
      memberships: memberships.map((m) => ({
        tenantId: m.tenant.id,
        tenantName: m.tenant.name,
        tenantStatus: m.tenant.status,
        roleName: m.role.name,
      })),
    };
  }

  async switchTenant(auth: AuthContext, tenantId: string) {
    if (auth.device) throw forbidden('Tidak bisa berganti bisnis dari perangkat POS');
    const m = await this.db.system.membership.findUnique({
      where: { tenantId_userId: { tenantId, userId: auth.user.id } },
      include: { tenant: { select: { status: true } } },
    });
    if (!m || m.status !== 'active') throw forbidden('Anda bukan anggota bisnis ini');
    if (m.tenant.status !== 'active') throw new AppError(HttpStatus.FORBIDDEN, 'TENANT_SUSPENDED', 'Layanan bisnis ini sedang dinonaktifkan');
    await this.db.system.session.update({ where: { id: auth.sessionId }, data: { tenantId } });
    return { tenantId };
  }

  async listSessions(auth: AuthContext) {
    const rows = await this.db.system.session.findMany({
      where: { userId: auth.user.id, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { lastSeenAt: 'desc' },
      select: { id: true, ip: true, userAgent: true, createdAt: true, lastSeenAt: true, deviceId: true },
    });
    return rows.map((r) => ({ ...r, current: r.id === auth.sessionId }));
  }

  async revokeSession(auth: AuthContext, id: string) {
    const r = await this.db.system.session.updateMany({
      where: { id, userId: auth.user.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return { revoked: r.count };
  }

  async changePassword(auth: AuthContext, current: string, next: string) {
    const user = await this.db.system.user.findUniqueOrThrow({ where: { id: auth.user.id } });
    if (!(await verifySecret(user.passwordHash, current))) throw badRequest('INVALID_PASSWORD', 'Password saat ini salah');
    const passwordHash = await hashSecret(next);
    await this.db.system.$transaction(async (tx) => {
      await tx.user.update({ where: { id: user.id }, data: { passwordHash } });
      await tx.session.updateMany({
        where: { userId: user.id, id: { not: auth.sessionId }, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await this.audit.log(tx, { tenantId: auth.tenant?.id ?? null, actorUserId: user.id, action: 'auth.password_changed', entityType: 'user', entityId: user.id });
    });
    return { ok: true };
  }

  async setupMfa(auth: AuthContext) {
    if (auth.user.mfaEnabled) throw conflict('MFA_ALREADY_ENABLED', 'MFA sudah aktif');
    const secret = authenticator.generateSecret();
    await this.db.system.user.update({
      where: { id: auth.user.id },
      data: { mfaSecretEnc: encrypt(secret, this.cfg.MFA_ENCRYPTION_KEY) },
    });
    return { secret, otpauthUrl: authenticator.keyuri(auth.user.email, 'TENANT OS', secret) };
  }

  async enableMfa(auth: AuthContext, code: string) {
    const user = await this.db.system.user.findUniqueOrThrow({ where: { id: auth.user.id } });
    if (user.mfaEnabled) return { ok: true };
    if (!user.mfaSecretEnc) throw badRequest('MFA_NOT_SETUP', 'Mulai pengaturan MFA terlebih dahulu');
    if (!(await this.checkTotp(user.id, user.mfaSecretEnc, code))) throw badRequest('INVALID_CODE', 'Kode tidak valid');
    await this.db.system.$transaction(async (tx) => {
      await tx.user.update({ where: { id: user.id }, data: { mfaEnabled: true } });
      await this.audit.log(tx, { tenantId: auth.tenant?.id ?? null, actorUserId: user.id, action: 'auth.mfa_enabled', entityType: 'user', entityId: user.id });
    });
    return { ok: true };
  }

  async disableMfa(auth: AuthContext, code: string, password: string) {
    const user = await this.db.system.user.findUniqueOrThrow({ where: { id: auth.user.id } });
    if (!user.mfaEnabled || !user.mfaSecretEnc) return { ok: true };
    if (!(await verifySecret(user.passwordHash, password))) throw badRequest('INVALID_PASSWORD', 'Password salah');
    if (!(await this.checkTotp(user.id, user.mfaSecretEnc, code))) throw badRequest('INVALID_CODE', 'Kode tidak valid');
    await this.db.system.$transaction(async (tx) => {
      await tx.user.update({ where: { id: user.id }, data: { mfaEnabled: false, mfaSecretEnc: null } });
      await this.audit.log(tx, { tenantId: auth.tenant?.id ?? null, actorUserId: user.id, action: 'auth.mfa_disabled', entityType: 'user', entityId: user.id });
    });
    return { ok: true };
  }

  async setOwnPin(auth: AuthContext, pin: string) {
    if (!auth.tenant || auth.device) throw forbidden('Pilih bisnis terlebih dahulu');
    const pinHash = await hashSecret(pin);
    await this.db.tenant({ tenantId: auth.tenant.id, userId: auth.user.id }, async (tx) => {
      await tx.membership.update({ where: { id: auth.tenant!.membershipId }, data: { pinHash } });
      await this.audit.log(tx, { tenantId: auth.tenant!.id, actorUserId: auth.user.id, action: 'member.pin_set', entityType: 'membership', entityId: auth.tenant!.membershipId });
    });
    return { ok: true };
  }

  /** TOTP check with replay protection: each code is accepted once per user. */
  private async checkTotp(userId: string, secretEnc: string, code: string) {
    const secret = decrypt(secretEnc, this.cfg.MFA_ENCRYPTION_KEY);
    if (!authenticator.check(code, secret)) return false;
    const fresh = await this.redis.client.set(`mfa:used:${userId}:${code}`, '1', 'EX', 120, 'NX');
    return fresh === 'OK';
  }
}
