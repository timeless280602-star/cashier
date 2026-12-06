import { Inject, Injectable } from '@nestjs/common';
import type { Response } from 'express';
import type { Tx } from '@tenant-os/db';
import { CONFIG, type AppConfig } from '../../config';
import { newToken, sha256 } from '../../common/crypto';
import { SESSION_COOKIE } from '../../common/auth.guard';

export interface NewSession {
  userId: string;
  tenantId?: string | null;
  mfaPending?: boolean;
  deviceId?: string;
  outletId?: string;
  ip?: string;
  userAgent?: string;
}

@Injectable()
export class SessionService {
  constructor(@Inject(CONFIG) private readonly cfg: AppConfig) {}

  /** Creates the session row (on a tos_system transaction) and sets the cookie. */
  async create(tx: Tx, res: Response, s: NewSession) {
    const token = newToken();
    const ttlMs = s.deviceId ? this.cfg.DEVICE_SESSION_HOURS * 3_600_000 : this.cfg.SESSION_ABSOLUTE_DAYS * 86_400_000;
    const session = await tx.session.create({
      data: {
        userId: s.userId,
        tokenHash: sha256(token),
        tenantId: s.tenantId ?? null,
        mfaPending: s.mfaPending ?? false,
        deviceId: s.deviceId ?? null,
        outletId: s.outletId ?? null,
        ip: s.ip ?? null,
        userAgent: s.userAgent?.slice(0, 300) ?? null,
        expiresAt: new Date(Date.now() + ttlMs),
      },
    });
    res.cookie(SESSION_COOKIE, token, this.cookieOptions(ttlMs));
    return session;
  }

  clear(res: Response) {
    res.clearCookie(SESSION_COOKIE, this.cookieOptions(0));
  }

  cookieOptions(maxAge: number) {
    return { httpOnly: true, secure: this.cfg.COOKIE_SECURE, sameSite: 'lax' as const, path: '/', maxAge };
  }
}
