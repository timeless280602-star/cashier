import { Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { z } from 'zod';
import { cashMovementSchema, cashSessionCloseSchema, cashSessionOpenSchema, cashSessionQuerySchema } from '@tenant-os/contracts';
import { clientIp, RequirePermissions, TenantAuthParam, TenantRequired, type TenantAuth } from '../../common/auth-context';
import { badRequest } from '../../common/errors';
import { ApiZodBody, ZBody, ZQuery } from '../../common/zod';
import { DrawerService } from './drawer.service';

@ApiTags('sales')
@Controller()
export class DrawerController {
  constructor(private readonly drawer: DrawerService) {}

  /** The till's open drawer session (running expected cash) and the last one closed. */
  @Get('pos/drawer')
  @RequirePermissions('pos.access')
  current(@TenantAuthParam() auth: TenantAuth) {
    return this.drawer.current(auth);
  }

  @Post('pos/drawer/open')
  @RequirePermissions('pos.access')
  @ApiZodBody(cashSessionOpenSchema)
  open(@TenantAuthParam() auth: TenantAuth, @ZBody(cashSessionOpenSchema) b: z.infer<typeof cashSessionOpenSchema>, @Req() req: Request) {
    return this.drawer.open(auth, b.openingFloat, { ip: clientIp(req) });
  }

  /** Cash in or out, or "open the drawer" without a sale. Idempotency-Key header: the same tap twice counts once. */
  @Post('pos/drawer/movements')
  @RequirePermissions('pos.access')
  @ApiZodBody(cashMovementSchema)
  move(
    @TenantAuthParam() auth: TenantAuth,
    @ZBody(cashMovementSchema) b: z.infer<typeof cashMovementSchema>,
    @Headers('idempotency-key') key: string | undefined,
    @Req() req: Request,
  ) {
    if (!key || !/^[A-Za-z0-9_-]{8,100}$/.test(key)) throw badRequest('IDEMPOTENCY_KEY_REQUIRED', 'Header Idempotency-Key wajib (8–100 karakter)');
    return this.drawer.move(auth, b, key, { ip: clientIp(req) });
  }

  @Post('pos/drawer/close')
  @HttpCode(200)
  @RequirePermissions('pos.access')
  @ApiZodBody(cashSessionCloseSchema)
  close(@TenantAuthParam() auth: TenantAuth, @ZBody(cashSessionCloseSchema) b: z.infer<typeof cashSessionCloseSchema>, @Req() req: Request) {
    return this.drawer.close(auth, b, { ip: clientIp(req) });
  }

  // ---------------------------------------------------------------- back office
  @Get('cash/sessions')
  @TenantRequired()
  list(@TenantAuthParam() auth: TenantAuth, @ZQuery(cashSessionQuerySchema) q: z.infer<typeof cashSessionQuerySchema>) {
    return this.drawer.list(auth, q);
  }

  @Get('cash/sessions/:id')
  @TenantRequired()
  get(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    return this.drawer.get(auth, id);
  }
}
