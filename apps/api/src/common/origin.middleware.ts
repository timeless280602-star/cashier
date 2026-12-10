import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

/**
 * CSRF defence for cookie-authenticated requests: a state-changing request must carry an
 * Origin (or Referer) header matching WEB_ORIGIN. Combined with SameSite=Lax cookies.
 * Provider webhooks are exempt: they come from the gateway, not a browser, and are verified by signature.
 */
@Injectable()
export class OriginCheckMiddleware implements NestMiddleware {
  constructor(private readonly allowed: string) {}
  use(req: Request, res: Response, next: NextFunction) {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    if (WEBHOOK_PATH.test(req.originalUrl)) return next();
    const origin = req.headers.origin ?? (req.headers.referer ? safeOrigin(req.headers.referer) : undefined);
    if (origin !== this.allowed)
      return res.status(403).json({ error: { code: 'BAD_ORIGIN', message: 'Permintaan ditolak (origin tidak dikenal)' } });
    next();
  }
}

const WEBHOOK_PATH = /^\/api\/v1\/payments\/webhooks\/[a-z0-9_-]+\/[0-9a-f-]{36}\/?(\?.*)?$/i;

function safeOrigin(url: string) {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}
