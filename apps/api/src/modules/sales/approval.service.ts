import { HttpStatus, Injectable } from '@nestjs/common';
import type { Permission } from '@tenant-os/contracts';
import type { Tx } from '@tenant-os/db';
import type { TenantAuth } from '../../common/auth-context';
import { verifySecret } from '../../common/crypto';
import { AppError } from '../../common/errors';
import { RateLimiter } from '../../infra/redis.service';

const PIN_MAX_FAILURES = 5;

export interface Approver {
  membershipId: string;
  pin: string;
}

/**
 * Sensitive POS actions (manual discount, void, refund) need a permission. When the person at
 * the till lacks it, a manager can authorise on the spot with their own PIN. The approver must
 * be active, hold the permission in their role, and have access to the outlet. Wrong PINs count
 * towards the same lockout as PIN sign-in.
 * Returns the user id recorded as the approver.
 */
@Injectable()
export class ApprovalService {
  constructor(private readonly limiter: RateLimiter) {}

  async require(tx: Tx, auth: TenantAuth, perm: Permission, outletId: string, approver?: Approver): Promise<string> {
    if (auth.tenant.permissions.includes(perm)) return auth.user.id;
    if (!approver)
      throw new AppError(HttpStatus.FORBIDDEN, 'APPROVAL_REQUIRED', 'Butuh persetujuan manager', { permission: perm });
    const key = `pin:${approver.membershipId}`;
    await this.limiter.assertAllowed(key, PIN_MAX_FAILURES);
    const m = await tx.membership.findUnique({
      where: { id: approver.membershipId },
      include: { role: true, outlets: { select: { outletId: true } }, user: { select: { status: true } } },
    });
    const eligible =
      m &&
      m.status === 'active' &&
      m.user.status === 'active' &&
      m.role.permissions.includes(perm) &&
      (m.allOutlets || m.outlets.some((o) => o.outletId === outletId));
    const ok = eligible && m.pinHash ? await verifySecret(m.pinHash, approver.pin) : false;
    if (!ok || !m) {
      await this.limiter.hit(key, 15 * 60);
      throw new AppError(HttpStatus.FORBIDDEN, 'APPROVAL_DENIED', 'PIN salah atau staf ini tidak berwenang menyetujui', { permission: perm });
    }
    await this.limiter.reset(key);
    return m.userId;
  }
}
