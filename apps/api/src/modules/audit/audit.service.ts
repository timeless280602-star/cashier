import { Injectable } from '@nestjs/common';
import type { Prisma, Tx } from '@tenant-os/db';

export interface AuditEntry {
  tenantId: string | null;
  actorUserId?: string | null;
  deviceId?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  data?: Prisma.InputJsonValue;
  ip?: string | null;
}

/** Writes audit rows inside the caller's transaction, so the log and the change commit together. */
@Injectable()
export class AuditService {
  async log(tx: Tx, e: AuditEntry) {
    await tx.auditLog.create({
      data: {
        tenantId: e.tenantId,
        actorUserId: e.actorUserId ?? null,
        deviceId: e.deviceId ?? null,
        action: e.action,
        entityType: e.entityType,
        entityId: e.entityId ?? null,
        data: e.data,
        ip: e.ip ?? null,
      },
    });
  }
}
