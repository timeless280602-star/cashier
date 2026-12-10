import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { listQuerySchema } from '@tenant-os/contracts';
import { RequirePermissions, type TenantAuth, TenantAuthParam } from '../../common/auth-context';
import { ZQuery } from '../../common/zod';
import { DbService } from '../../infra/db.service';

const auditQuery = listQuerySchema.extend({
  action: z.string().trim().max(80).optional(),
  entityType: z.string().trim().max(40).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});

@ApiTags('audit')
@Controller('audit-logs')
export class AuditController {
  constructor(private readonly db: DbService) {}

  @Get()
  @RequirePermissions('audit.read')
  async list(@TenantAuthParam() auth: TenantAuth, @ZQuery(auditQuery) q: z.infer<typeof auditQuery>) {
    return this.db.tenant({ tenantId: auth.tenant.id, userId: auth.user.id }, async (tx) => {
      const where = {
        ...(q.action ? { action: { startsWith: q.action } } : {}),
        ...(q.entityType ? { entityType: q.entityType } : {}),
        ...(q.from || q.to ? { createdAt: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) } } : {}),
      };
      const [total, rows] = await Promise.all([
        tx.auditLog.count({ where }),
        tx.auditLog.findMany({ where, orderBy: { id: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      ]);
      const actorIds = [...new Set(rows.map((r) => r.actorUserId).filter((x): x is string => !!x))];
      const actors = actorIds.length
        ? await tx.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, name: true, email: true } })
        : [];
      const byId = new Map(actors.map((a) => [a.id, a]));
      return {
        total,
        page: q.page,
        pageSize: q.pageSize,
        items: rows.map((r) => ({
          id: r.id.toString(),
          action: r.action,
          entityType: r.entityType,
          entityId: r.entityId,
          data: r.data,
          ip: r.ip,
          deviceId: r.deviceId,
          createdAt: r.createdAt,
          actor: r.actorUserId ? byId.get(r.actorUserId) ?? { id: r.actorUserId, name: 'Pengguna', email: '' } : null,
        })),
      };
    });
  }
}
