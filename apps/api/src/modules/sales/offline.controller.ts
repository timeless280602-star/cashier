import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { z } from 'zod';
import { offlineReviewSchema, posSyncSchema } from '@tenant-os/contracts';
import { clientIp, Public, RequirePermissions, TenantAuthParam, type TenantAuth } from '../../common/auth-context';
import { forbidden, tooMany } from '../../common/errors';
import { ApiZodBody, ZBody } from '../../common/zod';
import { DbService } from '../../infra/db.service';
import { RateLimiter } from '../../infra/redis.service';
import { deviceFromRequest } from '../devices/devices.controller';
import { OfflineSyncService } from './offline.service';

/** Sync requests a till may send per minute (each carries up to 25 sales). */
const SYNC_PER_MINUTE = 30;

@ApiTags('sales')
@Controller()
export class OfflineSyncController {
  constructor(
    private readonly db: DbService,
    private readonly offline: OfflineSyncService,
    private readonly limiter: RateLimiter,
  ) {}

  /** Reachability probe for tills that went offline (and the server clock, to warn about a wrong device clock). */
  @Public()
  @Get('pos/ping')
  ping() {
    return { ok: true, serverTime: new Date().toISOString() };
  }

  /**
   * The till's queue of cash sales made while offline. Authenticated by the device cookie, not the staff session:
   * a session may have expired during a long outage, and who sold each sale (PIN checked on the till) travels with it.
   */
  @Public()
  @Post('pos/sync')
  @HttpCode(200)
  @ApiZodBody(posSyncSchema)
  async sync(@ZBody(posSyncSchema) b: z.infer<typeof posSyncSchema>, @Req() req: Request) {
    const d = await deviceFromRequest(this.db, req);
    if (d.type !== 'pos') throw forbidden('Hanya perangkat kasir yang bisa mengirim transaksi offline');
    const n = await this.limiter.hit(`sync:${d.id}`, 60);
    if (n > SYNC_PER_MINUTE) throw tooMany(60);
    const results = await this.offline.sync(d, b.sales, { ip: clientIp(req) });
    await this.db.system.device.update({ where: { id: d.id }, data: { lastSeenAt: new Date() } });
    return { results, serverTime: new Date().toISOString() };
  }

  /** Flagged offline sales nobody has reviewed yet, per outlet (dashboard and order list badge). */
  @Get('sales/offline-review')
  @RequirePermissions('sales.review')
  queue(@TenantAuthParam() auth: TenantAuth) {
    return this.offline.reviewQueue(auth);
  }

  @Post('orders/:id/offline-review')
  @HttpCode(200)
  @RequirePermissions('sales.review')
  @ApiZodBody(offlineReviewSchema)
  review(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @ZBody(offlineReviewSchema) b: z.infer<typeof offlineReviewSchema>) {
    return this.offline.review(auth, id, b.note);
  }
}
