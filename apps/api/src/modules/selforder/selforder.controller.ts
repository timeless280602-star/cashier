import { Controller, Delete, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { z } from 'zod';
import { orderCodeSchema, selfOrderCreateSchema, selfOrderPointSchema, selfOrderPointsQuerySchema } from '@tenant-os/contracts';
import { clientIp, Public, RequirePermissions, TenantAuthParam, type TenantAuth } from '../../common/auth-context';
import { badRequest } from '../../common/errors';
import { ApiZodBody, ZBody, ZQuery } from '../../common/zod';
import { SelfOrderService } from './selforder.service';

const ip = (req: Request) => clientIp(req) ?? 'unknown';
const optionalOutlet = z.object({ outletId: z.string().uuid().optional() });

/** What a guest's phone may call: no session, rate-limited, scoped by the token in the path. */
@ApiTags('self-order (public)')
@Controller('public')
export class SelfOrderPublicController {
  constructor(private readonly so: SelfOrderService) {}

  @Public()
  @Get('so/:token')
  @Header('Cache-Control', 'no-store')
  menu(@Param('token') token: string, @Req() req: Request) {
    return this.so.publicMenu(token, ip(req));
  }

  @Public()
  @Post('so/:token/orders')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  @ApiZodBody(selfOrderCreateSchema)
  place(@Param('token') token: string, @ZBody(selfOrderCreateSchema) b: z.infer<typeof selfOrderCreateSchema>, @Req() req: Request) {
    return this.so.placeOrder(token, b, ip(req));
  }

  @Public()
  @Get('track/:token')
  @Header('Cache-Control', 'no-store')
  track(@Param('token') token: string, @Req() req: Request) {
    return this.so.track(token, ip(req));
  }
}

@ApiTags('self-order')
@Controller()
export class SelfOrderController {
  constructor(private readonly so: SelfOrderService) {}

  /** Unpaid self-orders waiting at the counter. */
  @Get('pos/self-orders')
  @RequirePermissions('pos.access')
  queue(@TenantAuthParam() auth: TenantAuth, @ZQuery(optionalOutlet) q: z.infer<typeof optionalOutlet>) {
    return this.so.queue(auth, q.outletId);
  }

  /** Order lookup by the 6-character code the guest shows (typed or scanned). */
  @Get('pos/orders/by-code/:code')
  @RequirePermissions('pos.access')
  byCode(@TenantAuthParam() auth: TenantAuth, @Param('code') raw: string, @Query('outletId') outletId?: string) {
    const code = orderCodeSchema.safeParse(raw);
    if (!code.success) throw badRequest('INVALID_CODE', 'Kode pesanan 6 karakter');
    if (outletId && !/^[0-9a-f-]{36}$/i.test(outletId)) throw badRequest('OUTLET_REQUIRED', 'Pilih outlet');
    return this.so.byCode(auth, code.data, outletId);
  }

  @Get('self-order/points')
  @RequirePermissions('floor.manage')
  points(@TenantAuthParam() auth: TenantAuth, @ZQuery(selfOrderPointsQuerySchema) q: z.infer<typeof selfOrderPointsQuerySchema>) {
    return this.so.points(auth, q.outletId);
  }

  @Post('self-order/points')
  @RequirePermissions('floor.manage')
  @ApiZodBody(selfOrderPointSchema)
  issue(@TenantAuthParam() auth: TenantAuth, @ZBody(selfOrderPointSchema) b: z.infer<typeof selfOrderPointSchema>, @Req() req: Request) {
    return this.so.issuePoint(auth, b, clientIp(req));
  }

  @Delete('self-order/points/:id')
  @RequirePermissions('floor.manage')
  revoke(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    return this.so.revokePoint(auth, id, clientIp(req));
  }
}
