import { CanActivate, ExecutionContext, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { CONFIG, type AppConfig } from '../config';
import { DbService } from '../infra/db.service';
import {
  ALLOW_MFA_PENDING,
  type AuthContext,
  type AuthedRequest,
  IS_PUBLIC,
  PERMISSIONS_KEY,
  PLATFORM_ONLY,
  REQUIRE_TENANT,
} from './auth-context';
import { AppError, forbidden, unauthorized } from './errors';
import { sha256 } from './crypto';

export const SESSION_COOKIE = 'tos_session';
/** A PIN session on a shared device can never do more than this, whatever the role allows. */
export const DEVICE_PERMISSIONS = [
  'pos.access',
  'kds.access',
  'catalog.availability',
  // a manager signed in on the device may authorise these directly; a cashier needs a manager PIN
  'sales.discount',
  'sales.void',
  'sales.refund',
  'reservations.manage',
  // Phase 8: the till's cash drawer; a manager on the till may move cash and clear refused offline sales
  'pos.drawer',
  'cash.manage',
  'sales.review',
];
const TOUCH_EVERY_MS = 5 * 60_000;

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly db: DbService,
    @Inject(CONFIG) private readonly cfg: AppConfig,
  ) {}

  private meta<T>(key: string, ctx: ExecutionContext): T | undefined {
    return this.reflector.getAllAndOverride<T>(key, [ctx.getHandler(), ctx.getClass()]);
  }

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const isPublic = this.meta<boolean>(IS_PUBLIC, ctx);
    const loaded = await this.resolve(req.cookies);
    if (loaded.auth) req.auth = loaded.auth;
    if (isPublic) return true;

    const auth = loaded.auth;
    if (!auth) throw unauthorized();
    if (auth.mfaPending && !this.meta<boolean>(ALLOW_MFA_PENDING, ctx))
      throw new AppError(HttpStatus.UNAUTHORIZED, 'MFA_REQUIRED', 'Masukkan kode autentikator terlebih dahulu');

    if (this.meta<boolean>(PLATFORM_ONLY, ctx)) {
      if (!auth.user.isPlatformAdmin || auth.device) throw forbidden();
      return true;
    }

    const perms = this.meta<string[]>(PERMISSIONS_KEY, ctx);
    const needsTenant = this.meta<boolean>(REQUIRE_TENANT, ctx) || (perms && perms.length > 0);
    if (needsTenant && !auth.tenant) {
      if (loaded.tenantSuspended)
        throw new AppError(HttpStatus.FORBIDDEN, 'TENANT_SUSPENDED', 'Layanan bisnis ini sedang dinonaktifkan. Hubungi admin platform.');
      throw forbidden('Pilih bisnis terlebih dahulu');
    }
    if (perms?.length && !perms.every((p) => auth.tenant!.permissions.includes(p))) throw forbidden();
    return true;
  }

  /** Resolves the session cookie (also used by the realtime socket handshake). */
  async resolve(cookies: Record<string, string> | undefined): Promise<{ auth?: AuthContext; tenantSuspended?: boolean }> {
    const token = cookies?.[SESSION_COOKIE];
    if (typeof token !== 'string' || token.length < 20 || token.length > 200) return {};
    const session = await this.db.system.session.findUnique({
      where: { tokenHash: sha256(token) },
      include: { user: true },
    });
    const now = Date.now();
    if (!session || session.revokedAt || session.expiresAt.getTime() <= now || session.user.status !== 'active') return {};
    const idleMs = (session.deviceId ? this.cfg.DEVICE_SESSION_HOURS : this.cfg.SESSION_IDLE_HOURS) * 3_600_000;
    if (now - session.lastSeenAt.getTime() > idleMs) return {};
    if (now - session.lastSeenAt.getTime() > TOUCH_EVERY_MS)
      await this.db.system.session.update({ where: { id: session.id }, data: { lastSeenAt: new Date(now) } });

    const auth: AuthContext = {
      sessionId: session.id,
      mfaPending: session.mfaPending,
      user: {
        id: session.user.id,
        email: session.user.email,
        name: session.user.name,
        isPlatformAdmin: session.user.isPlatformAdmin,
        mfaEnabled: session.user.mfaEnabled,
      },
    };
    if (!session.tenantId || session.mfaPending) return { auth };

    const m = await this.db.system.membership.findUnique({
      where: { tenantId_userId: { tenantId: session.tenantId, userId: session.userId } },
      include: { tenant: { select: { status: true } }, role: true, outlets: { select: { outletId: true } } },
    });
    if (!m || m.status !== 'active') return { auth };
    if (m.tenant.status !== 'active') return { auth, tenantSuspended: true };

    let permissions = m.role.permissions;
    let allOutlets = m.allOutlets;
    let outletIds = m.outlets.map((o) => o.outletId);
    if (session.deviceId) {
      const device = await this.db.system.device.findUnique({ where: { id: session.deviceId } });
      if (!device || device.status !== 'active' || device.tenantId !== session.tenantId) return {};
      permissions = permissions.filter((p) => DEVICE_PERMISSIONS.includes(p));
      allOutlets = false;
      outletIds = [device.outletId];
      auth.device = { id: device.id, outletId: device.outletId, type: device.type, stationId: device.stationId };
    }
    auth.tenant = {
      id: m.tenantId,
      membershipId: m.id,
      roleId: m.roleId,
      roleKey: m.role.key,
      permissions,
      allOutlets,
      outletIds,
    };
    return { auth };
  }
}
