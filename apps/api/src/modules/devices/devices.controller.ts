import { mediaUrl } from '../../common/media-url';
import { Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { deviceActivateSchema, deviceCreateSchema, pinLoginSchema } from '@tenant-os/contracts';
import { CONFIG, type AppConfig } from '../../config';
import { canAccessOutlet, clientIp, outletScope, Public, RequirePermissions, type TenantAuth, TenantAuthParam } from '../../common/auth-context';
import { AppError, badRequest, conflict, forbidden, notFound, unauthorized } from '../../common/errors';
import { newActivationCode, newToken, sha256, verifySecret } from '../../common/crypto';
import { ApiZodBody, ZBody } from '../../common/zod';
import { DbService } from '../../infra/db.service';
import { RateLimiter } from '../../infra/redis.service';
import { AuditService } from '../audit/audit.service';
import { SessionService } from '../auth/session.service';

export const DEVICE_COOKIE = 'tos_device';
const ACTIVATION_TTL_H = 24;
const PIN_MAX_FAILURES = 5;
const ctx = (a: TenantAuth) => ({ tenantId: a.tenant.id, userId: a.user.id });

@ApiTags('devices')
@Controller()
export class DevicesController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly sessions: SessionService,
    private readonly limiter: RateLimiter,
    @Inject(CONFIG) private readonly cfg: AppConfig,
  ) {}

  // ------------------------------------------------------------ back-office

  @Get('devices')
  @RequirePermissions('device.manage')
  list(@TenantAuthParam() auth: TenantAuth) {
    const scope = outletScope(auth);
    return this.db.tenant(ctx(auth), async (tx) => {
      const rows = await tx.device.findMany({
        where: { status: { not: 'revoked' }, ...(scope ? { outletId: { in: scope } } : {}) },
        orderBy: { createdAt: 'desc' },
        include: { outlet: { select: { id: true, name: true, code: true } } },
      });
      return rows.map(({ tokenHash: _t, activationHash: _a, ...d }) => d);
    });
  }

  @Post('devices')
  @RequirePermissions('device.manage')
  @ApiZodBody(deviceCreateSchema)
  create(@TenantAuthParam() auth: TenantAuth, @ZBody(deviceCreateSchema) b: z.infer<typeof deviceCreateSchema>, @Req() req: Request) {
    if (!canAccessOutlet(auth, b.outletId)) throw forbidden('Outlet di luar akses Anda');
    return this.db.tenant(ctx(auth), async (tx) => {
      const outlet = await tx.outlet.findUnique({ where: { id: b.outletId } });
      if (!outlet || outlet.status !== 'active') throw badRequest('INVALID_OUTLET', 'Outlet tidak ditemukan');
      const t = await tx.tenant.findUniqueOrThrow({ where: { id: auth.tenant.id }, include: { plan: true } });
      if ((await tx.device.count({ where: { status: { not: 'revoked' } } })) >= t.plan.maxDevices)
        throw conflict('PLAN_LIMIT', `Paket ${t.plan.name} hanya mengizinkan ${t.plan.maxDevices} perangkat`);
      const code = newActivationCode();
      const d = await tx.device.create({
        data: {
          tenantId: auth.tenant.id,
          outletId: b.outletId,
          name: b.name,
          type: b.type,
          activationHash: sha256(code),
          activationExpiry: new Date(Date.now() + ACTIVATION_TTL_H * 3_600_000),
          createdBy: auth.user.id,
        },
      });
      await this.audit.log(tx, { tenantId: d.tenantId, actorUserId: auth.user.id, action: 'device.created', entityType: 'device', entityId: d.id, data: { name: b.name, type: b.type, outlet: outlet.code }, ip: clientIp(req) });
      return { id: d.id, name: d.name, type: d.type, outletId: d.outletId, activationCode: code, activationExpiry: d.activationExpiry };
    });
  }

  @Post('devices/:id/revoke')
  @HttpCode(200)
  @RequirePermissions('device.manage')
  revoke(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const d = await tx.device.findUnique({ where: { id } });
      if (!d || !canAccessOutlet(auth, d.outletId)) throw notFound('Perangkat');
      await tx.device.update({ where: { id }, data: { status: 'revoked', tokenHash: null, activationHash: null } });
      await this.db.system.session.updateMany({ where: { deviceId: id, revokedAt: null }, data: { revokedAt: new Date() } });
      await this.audit.log(tx, { tenantId: d.tenantId, actorUserId: auth.user.id, action: 'device.revoked', entityType: 'device', entityId: id, data: { name: d.name }, ip: clientIp(req) });
      return { ok: true };
    });
  }

  // ------------------------------------------------------------ on the device

  @Public()
  @Post('pos/activate')
  @HttpCode(200)
  @ApiZodBody(deviceActivateSchema)
  async activate(@ZBody(deviceActivateSchema) b: { code: string }, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const ipKey = `activate:ip:${clientIp(req)}`;
    await this.limiter.assertAllowed(ipKey, 10);
    const d = await this.db.system.device.findUnique({ where: { activationHash: sha256(b.code) } });
    if (!d || d.status !== 'pending' || !d.activationExpiry || d.activationExpiry < new Date()) {
      await this.limiter.hit(ipKey, 15 * 60);
      throw badRequest('INVALID_CODE', 'Kode aktivasi tidak valid atau kedaluwarsa');
    }
    const token = newToken();
    await this.db.system.$transaction(async (tx) => {
      await tx.device.update({ where: { id: d.id }, data: { status: 'active', tokenHash: sha256(token), activationHash: null, activationExpiry: null, lastSeenAt: new Date() } });
      await this.audit.log(tx, { tenantId: d.tenantId, deviceId: d.id, action: 'device.activated', entityType: 'device', entityId: d.id, ip: clientIp(req) });
    });
    res.cookie(DEVICE_COOKIE, token, { ...this.sessions.cookieOptions(365 * 86_400_000) });
    return { id: d.id, name: d.name, type: d.type };
  }

  /** What a registered device shows on its lock screen: outlet and staff who can sign in with a PIN. */
  @Public()
  @Get('pos/device')
  async device(@Req() req: Request) {
    const d = await this.deviceFromCookie(req);
    const perm = d.type === 'pos' ? 'pos.access' : 'kds.access';
    const staff = await this.db.system.membership.findMany({
      where: {
        tenantId: d.tenantId,
        status: 'active',
        pinHash: { not: null },
        role: { permissions: { has: perm } },
        OR: [{ allOutlets: true }, { outlets: { some: { outletId: d.outletId } } }],
      },
      select: { id: true, user: { select: { name: true } }, role: { select: { name: true } } },
      orderBy: { createdAt: 'asc' },
    });
    return {
      device: { id: d.id, name: d.name, type: d.type, stationId: d.stationId },
      outlet: { id: d.outlet.id, name: d.outlet.name, code: d.outlet.code },
      tenant: { name: d.tenant.name, brandColor: d.tenant.brandColor, logoUrl: mediaUrl(d.tenant.logoKey, true) },
      staff: staff.map((s) => ({ membershipId: s.id, name: s.user.name, roleName: s.role.name })),
    };
  }

  @Public()
  @Post('pos/pin-login')
  @HttpCode(200)
  @ApiZodBody(pinLoginSchema)
  async pinLogin(@ZBody(pinLoginSchema) b: { membershipId: string; pin: string }, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const d = await this.deviceFromCookie(req);
    const key = `pin:${b.membershipId}`;
    await this.limiter.assertAllowed(key, PIN_MAX_FAILURES);
    const m = await this.db.system.membership.findUnique({
      where: { id: b.membershipId },
      include: { role: true, outlets: { select: { outletId: true } }, user: { select: { id: true, name: true, status: true } } },
    });
    const perm = d.type === 'pos' ? 'pos.access' : 'kds.access';
    const allowed =
      m &&
      m.tenantId === d.tenantId &&
      m.status === 'active' &&
      m.user.status === 'active' &&
      m.role.permissions.includes(perm) &&
      (m.allOutlets || m.outlets.some((o) => o.outletId === d.outletId));
    const ok = allowed && m.pinHash ? await verifySecret(m.pinHash, b.pin) : false;
    if (!ok || !m) {
      const n = await this.limiter.hit(key, 15 * 60);
      if (m && n === PIN_MAX_FAILURES)
        await this.db.system.$transaction((tx) =>
          this.audit.log(tx, { tenantId: d.tenantId, actorUserId: m.userId, deviceId: d.id, action: 'auth.pin_locked', entityType: 'membership', entityId: m.id, ip: clientIp(req) }),
        );
      throw new AppError(401, 'INVALID_PIN', 'PIN salah');
    }
    await this.limiter.reset(key);
    await this.db.system.$transaction(async (tx) => {
      await this.sessions.create(tx, res, { userId: m.userId, tenantId: d.tenantId, deviceId: d.id, outletId: d.outletId, ip: clientIp(req), userAgent: req.headers['user-agent'] });
      await tx.device.update({ where: { id: d.id }, data: { lastSeenAt: new Date() } });
      await this.audit.log(tx, { tenantId: d.tenantId, actorUserId: m.userId, deviceId: d.id, action: 'auth.pin_login', entityType: 'membership', entityId: m.id, ip: clientIp(req) });
    });
    return { name: m.user.name, outletId: d.outletId };
  }

  private deviceFromCookie(req: Request) {
    return deviceFromRequest(this.db, req);
  }
}

/** The registered device behind the long-lived device cookie: active, with an active outlet and business. */
export async function deviceFromRequest(db: DbService, req: Request) {
  const token = req.cookies?.[DEVICE_COOKIE];
  if (typeof token !== 'string' || token.length < 20) throw unauthorized('Perangkat belum diaktifkan');
  const d = await db.system.device.findUnique({
    where: { tokenHash: sha256(token) },
    include: { outlet: true, tenant: { select: { name: true, brandColor: true, status: true, logoKey: true } } },
  });
  if (!d || d.status !== 'active' || d.outlet.status !== 'active' || d.tenant.status !== 'active')
    throw unauthorized('Perangkat tidak aktif. Aktifkan ulang dengan kode baru.');
  return d;
}
