import { mediaUrl } from '../../common/media-url';
import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { z } from 'zod';
import { listQuerySchema, outletCreateSchema, outletUpdateSchema, tenantUpdateSchema } from '@tenant-os/contracts';
import {
  canAccessOutlet,
  clientIp,
  outletScope,
  RequirePermissions,
  TenantAuthParam,
  TenantRequired,
  type TenantAuth,
} from '../../common/auth-context';
import { conflict, notFound } from '../../common/errors';
import { ApiZodBody, ZBody, ZQuery } from '../../common/zod';
import { DbService } from '../../infra/db.service';
import { AuditService } from '../audit/audit.service';
import type { Tx } from '@tenant-os/db';

const ctx = (a: TenantAuth) => ({ tenantId: a.tenant.id, userId: a.user.id });

@ApiTags('tenant')
@Controller()
export class TenantController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  @Get('tenant')
  @TenantRequired()
  profile(@TenantAuthParam() auth: TenantAuth) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const t = await tx.tenant.findUniqueOrThrow({ where: { id: auth.tenant.id }, include: { plan: true } });
      const [outlets, members, devices] = await Promise.all([
        tx.outlet.count({ where: { status: 'active' } }),
        tx.membership.count({ where: { status: 'active' } }),
        tx.device.count({ where: { status: { not: 'revoked' } } }),
      ]);
      return {
        id: t.id,
        name: t.name,
        slug: t.slug,
        status: t.status,
        timezone: t.timezone,
        locale: t.locale,
        currency: t.currency,
        brandColor: t.brandColor,
        logoUrl: mediaUrl(t.logoKey),
        coverUrl: mediaUrl(t.coverKey),
        plan: { code: t.plan.code, name: t.plan.name, maxOutlets: t.plan.maxOutlets, maxMembers: t.plan.maxMembers, maxDevices: t.plan.maxDevices },
        usage: { outlets, members, devices },
      };
    });
  }

  @Patch('tenant')
  @RequirePermissions('tenant.settings.manage')
  @ApiZodBody(tenantUpdateSchema)
  update(@TenantAuthParam() auth: TenantAuth, @ZBody(tenantUpdateSchema) body: z.infer<typeof tenantUpdateSchema>, @Req() req: Request) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const before = await tx.tenant.findUniqueOrThrow({ where: { id: auth.tenant.id } });
      const t = await tx.tenant.update({ where: { id: auth.tenant.id }, data: body });
      await this.audit.log(tx, {
        tenantId: t.id,
        actorUserId: auth.user.id,
        action: 'tenant.updated',
        entityType: 'tenant',
        entityId: t.id,
        data: diff(before, body),
        ip: clientIp(req),
      });
      return { id: t.id, name: t.name, timezone: t.timezone, locale: t.locale, brandColor: t.brandColor };
    });
  }

  @Get('outlets')
  @TenantRequired()
  outlets(@TenantAuthParam() auth: TenantAuth, @ZQuery(listQuerySchema) q: z.infer<typeof listQuerySchema>) {
    const scope = outletScope(auth);
    return this.db.tenant(ctx(auth), async (tx) => {
      const where = {
        ...(scope ? { id: { in: scope } } : {}),
        ...(q.status === 'archived' ? { status: 'archived' as const } : q.status === 'all' ? {} : { status: 'active' as const }),
        ...(q.q ? { OR: [{ name: { contains: q.q, mode: 'insensitive' as const } }, { code: { contains: q.q.toUpperCase() } }] } : {}),
      };
      const [total, items] = await Promise.all([
        tx.outlet.count({ where }),
        tx.outlet.findMany({
          where,
          orderBy: { createdAt: 'asc' },
          skip: (q.page - 1) * q.pageSize,
          take: q.pageSize,
          include: { _count: { select: { members: true, devices: { where: { status: 'active' } } } } },
        }),
      ]);
      return {
        total,
        page: q.page,
        pageSize: q.pageSize,
        items: items.map(({ _count, ...o }) => ({ ...o, memberCount: _count.members, deviceCount: _count.devices })),
      };
    });
  }

  @Post('outlets')
  @RequirePermissions('outlet.manage')
  @ApiZodBody(outletCreateSchema)
  createOutlet(@TenantAuthParam() auth: TenantAuth, @ZBody(outletCreateSchema) body: z.infer<typeof outletCreateSchema>, @Req() req: Request) {
    return this.db.tenant(ctx(auth), async (tx) => {
      await this.assertOutletQuota(tx, auth.tenant.id);
      if (await tx.outlet.findFirst({ where: { code: body.code }, select: { id: true } }))
        throw conflict('OUTLET_CODE_TAKEN', `Kode outlet ${body.code} sudah dipakai`);
      const o = await tx.outlet.create({ data: { ...body, tenantId: auth.tenant.id } });
      await this.audit.log(tx, { tenantId: o.tenantId, actorUserId: auth.user.id, action: 'outlet.created', entityType: 'outlet', entityId: o.id, data: body, ip: clientIp(req) });
      return o;
    });
  }

  @Patch('outlets/:id')
  @RequirePermissions('outlet.manage')
  @ApiZodBody(outletUpdateSchema)
  updateOutlet(
    @TenantAuthParam() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @ZBody(outletUpdateSchema) body: z.infer<typeof outletUpdateSchema>,
    @Req() req: Request,
  ) {
    if (!canAccessOutlet(auth, id)) throw notFound('Outlet');
    return this.db.tenant(ctx(auth), async (tx) => {
      const before = await tx.outlet.findUnique({ where: { id } });
      if (!before) throw notFound('Outlet');
      if (body.code && body.code !== before.code && (await tx.outlet.findFirst({ where: { code: body.code }, select: { id: true } })))
        throw conflict('OUTLET_CODE_TAKEN', `Kode outlet ${body.code} sudah dipakai`);
      const o = await tx.outlet.update({ where: { id }, data: body });
      await this.audit.log(tx, { tenantId: o.tenantId, actorUserId: auth.user.id, action: 'outlet.updated', entityType: 'outlet', entityId: id, data: diff(before, body), ip: clientIp(req) });
      return o;
    });
  }

  @Post('outlets/:id/archive')
  @HttpCode(200)
  @RequirePermissions('outlet.manage')
  archive(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    return this.setStatus(auth, id, 'archived', clientIp(req));
  }

  @Post('outlets/:id/restore')
  @HttpCode(200)
  @RequirePermissions('outlet.manage')
  restore(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    return this.setStatus(auth, id, 'active', clientIp(req));
  }

  private setStatus(auth: TenantAuth, id: string, status: 'active' | 'archived', ip?: string) {
    if (!canAccessOutlet(auth, id)) throw notFound('Outlet');
    return this.db.tenant(ctx(auth), async (tx) => {
      const o = await tx.outlet.findUnique({ where: { id } });
      if (!o) throw notFound('Outlet');
      if (o.status === status) return o;
      if (status === 'active') await this.assertOutletQuota(tx, auth.tenant.id);
      const updated = await tx.outlet.update({ where: { id }, data: { status } });
      if (status === 'archived') {
        // Devices of an archived outlet stop working immediately.
        await tx.device.updateMany({ where: { outletId: id, status: { not: 'revoked' } }, data: { status: 'revoked', tokenHash: null, activationHash: null } });
      }
      await this.audit.log(tx, { tenantId: o.tenantId, actorUserId: auth.user.id, action: status === 'archived' ? 'outlet.archived' : 'outlet.restored', entityType: 'outlet', entityId: id, ip });
      return updated;
    });
  }

  private async assertOutletQuota(tx: Tx, tenantId: string) {
    const t = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, include: { plan: true } });
    const active = await tx.outlet.count({ where: { status: 'active' } });
    if (active >= t.plan.maxOutlets)
      throw conflict('PLAN_LIMIT', `Paket ${t.plan.name} hanya mengizinkan ${t.plan.maxOutlets} outlet aktif`);
  }
}

function diff(before: Record<string, any>, changes: Record<string, any>) {
  const out: Record<string, { from: any; to: any }> = {};
  for (const [k, v] of Object.entries(changes)) if (v !== undefined && before[k] !== v) out[k] = { from: before[k] ?? null, to: v };
  return out;
}
