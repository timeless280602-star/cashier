import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { Permission } from '@tenant-os/contracts';
import type { Request } from 'express';
import { forbidden, unauthorized } from './errors';

export interface AuthContext {
  sessionId: string;
  user: { id: string; email: string; name: string; isPlatformAdmin: boolean; mfaEnabled: boolean };
  mfaPending: boolean;
  /** Present when a tenant is selected and the membership is active. */
  tenant?: {
    id: string;
    membershipId: string;
    roleId: string;
    roleKey: string;
    permissions: string[];
    allOutlets: boolean;
    outletIds: string[];
  };
  /** Present for PIN sessions started on a registered POS/KDS device. */
  device?: { id: string; outletId: string; type: 'pos' | 'kds'; stationId: string | null };
}

export type AuthedRequest = Request & { auth?: AuthContext };

export const IS_PUBLIC = 'tos:public';
export const ALLOW_MFA_PENDING = 'tos:allowMfaPending';
export const REQUIRE_TENANT = 'tos:requireTenant';
export const PERMISSIONS_KEY = 'tos:permissions';
export const PLATFORM_ONLY = 'tos:platform';

export const Public = () => SetMetadata(IS_PUBLIC, true);
export const AllowMfaPending = () => SetMetadata(ALLOW_MFA_PENDING, true);
export const TenantRequired = () => SetMetadata(REQUIRE_TENANT, true);
/** Requires a selected tenant AND every listed permission. */
export const RequirePermissions = (...perms: Permission[]) => SetMetadata(PERMISSIONS_KEY, perms);
export const PlatformAdminOnly = () => SetMetadata(PLATFORM_ONLY, true);

export const Auth = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthContext => {
  const req = ctx.switchToHttp().getRequest<AuthedRequest>();
  if (!req.auth) throw unauthorized();
  return req.auth;
});

export type TenantAuth = AuthContext & { tenant: NonNullable<AuthContext['tenant']> };

export const TenantAuthParam = createParamDecorator((_: unknown, ctx: ExecutionContext): TenantAuth => {
  const req = ctx.switchToHttp().getRequest<AuthedRequest>();
  if (!req.auth) throw unauthorized();
  if (!req.auth.tenant) throw forbidden('Pilih bisnis terlebih dahulu');
  return req.auth as TenantAuth;
});

/** Outlets the caller may act on: null means every outlet of the tenant. */
export function outletScope(auth: TenantAuth): string[] | null {
  if (auth.device) return [auth.device.outletId];
  return auth.tenant.allOutlets ? null : auth.tenant.outletIds;
}

export function canAccessOutlet(auth: TenantAuth, outletId: string): boolean {
  const scope = outletScope(auth);
  return scope === null || scope.includes(outletId);
}

export function clientIp(req: Request): string | undefined {
  return req.ip ?? req.socket.remoteAddress ?? undefined;
}
