import { Controller, Get, Param, ParseUUIDPipe, Patch, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { z } from 'zod';
import { listQuerySchema, platformTenantUpdateSchema } from '@tenant-os/contracts';
import { Auth, type AuthContext, clientIp, PlatformAdminOnly } from '../../common/auth-context';
import { badRequest, notFound } from '../../common/errors';
import { ApiZodBody, ZBody, ZQuery } from '../../common/zod';
import { DbService } from '../../infra/db.service';
import type { Prisma, TenantStatus } from '@tenant-os/db';
import { AuditService } from '../audit/audit.service';

/** Super-admin console. Uses the tos_system connection; reads tenant metadata, never transactions. */
@ApiTags('platform')
@PlatformAdminOnly()
@Controller('platform')
export class PlatformController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  @Get('overview')
  async overview() {
    const s = this.db.system;
    const [tenants, active, suspended, users, outlets, devices] = await Promise.all([
      s.tenant.count(),
      s.tenant.count({ where: { status: 'active' } }),
      s.tenant.count({ where: { status: 'suspended' } }),
      s.user.count({ where: { status: 'active' } }),
      s.outlet.count({ where: { status: 'active' } }),
      s.device.count({ where: { status: 'active' } }),
    ]);
    return { tenants, active, suspended, users, outlets, devices };
  }

  @Get('plans')
  plans() {
    return this.db.system.plan.findMany({ orderBy: { maxOutlets: 'asc' } });
  }

  @Get('tenants')
  async tenants(@ZQuery(listQuerySchema) q: z.infer<typeof listQuerySchema>) {
    const where: Prisma.TenantWhereInput = {
      ...(q.status === 'active' || q.status === 'suspended' ? { status: q.status as TenantStatus } : {}),
      ...(q.q ? { OR: [{ name: { contains: q.q, mode: 'insensitive' as const } }, { slug: { contains: q.q.toLowerCase() } }] } : {}),
    };
    const [total, rows] = await Promise.all([
      this.db.system.tenant.count({ where }),
      this.db.system.tenant.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
        include: {
          plan: { select: { id: true, code: true, name: true } },
          _count: { select: { outlets: { where: { status: 'active' } }, memberships: { where: { status: 'active' } }, devices: { where: { status: 'active' } } } },
          memberships: { where: { role: { key: 'owner' } }, take: 1, orderBy: { createdAt: 'asc' }, select: { user: { select: { name: true, email: true } } } },
        },
      }),
    ]);
    return {
      total,
      page: q.page,
      pageSize: q.pageSize,
      items: rows.map((t) => ({
        id: t.id,
        name: t.name,
        slug: t.slug,
        status: t.status,
        createdAt: t.createdAt,
        plan: t.plan,
        owner: t.memberships[0]?.user ?? null,
        usage: { outlets: t._count.outlets, members: t._count.memberships, devices: t._count.devices },
      })),
    };
  }

  @Patch('tenants/:id')
  @ApiZodBody(platformTenantUpdateSchema)
  async update(
    @Auth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @ZBody(platformTenantUpdateSchema) b: z.infer<typeof platformTenantUpdateSchema>,
    @Req() req: Request,
  ) {
    return this.db.system.$transaction(async (tx) => {
      const t = await tx.tenant.findUnique({ where: { id }, include: { plan: true } });
      if (!t) throw notFound('Tenant');
      if (b.planId && !(await tx.plan.findUnique({ where: { id: b.planId } }))) throw badRequest('INVALID_PLAN', 'Paket tidak ditemukan');
      const updated = await tx.tenant.update({ where: { id }, data: b, include: { plan: true } });
      if (b.status === 'suspended') await tx.session.updateMany({ where: { tenantId: id, deviceId: { not: null }, revokedAt: null }, data: { revokedAt: new Date() } });
      await this.audit.log(tx, {
        tenantId: id,
        actorUserId: auth.user.id,
        action: 'platform.tenant_updated',
        entityType: 'tenant',
        entityId: id,
        data: {
          ...(b.status && b.status !== t.status ? { status: { from: t.status, to: b.status } } : {}),
          ...(b.planId && b.planId !== t.planId ? { plan: { from: t.plan.code, to: updated.plan.code } } : {}),
        },
        ip: clientIp(req),
      });
      return { id: updated.id, status: updated.status, plan: { id: updated.plan.id, code: updated.plan.code, name: updated.plan.name } };
    });
  }
}
