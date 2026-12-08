import { Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Req } from '@nestjs/common';
import { ApiHeader, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { z } from 'zod';
import {
  fulfillmentSchema,
  orderCreateSchema,
  orderListQuerySchema,
  paymentCreateSchema,
  refundCreateSchema,
  voidSchema,
} from '@tenant-os/contracts';
import { clientIp, RequirePermissions, TenantAuthParam, TenantRequired, type TenantAuth } from '../../common/auth-context';
import { badRequest, forbidden } from '../../common/errors';
import { ApiZodBody, ZBody, ZQuery } from '../../common/zod';
import { SalesService } from './sales.service';

function idemKey(v: string | undefined): string {
  if (!v || !/^[A-Za-z0-9_-]{8,100}$/.test(v)) throw badRequest('IDEMPOTENCY_KEY_REQUIRED', 'Header Idempotency-Key wajib (8–100 karakter)');
  return v;
}
/** Anyone selling at the outlet (POS) or reading sales in the back office. */
function assertCanRead(auth: TenantAuth) {
  const p = auth.tenant.permissions;
  if (!p.includes('sales.read') && !p.includes('pos.access')) throw forbidden();
}

@ApiTags('sales')
@Controller()
export class SalesController {
  constructor(private readonly sales: SalesService) {}

  @Post('orders')
  @RequirePermissions('pos.access')
  @ApiZodBody(orderCreateSchema)
  create(@TenantAuthParam() auth: TenantAuth, @ZBody(orderCreateSchema) b: z.infer<typeof orderCreateSchema>, @Req() req: Request) {
    return this.sales.createOrder(auth, b, { ip: clientIp(req) });
  }

  /** Today's orders at the device's outlet (POS), searchable by number, code or customer. */
  @Get('pos/orders')
  @RequirePermissions('pos.access')
  posOrders(@TenantAuthParam() auth: TenantAuth, @ZQuery(orderListQuerySchema) q: z.infer<typeof orderListQuerySchema>) {
    return this.sales.listOrders(auth, q, { todayOnly: !!auth.device });
  }

  @Get('orders')
  @RequirePermissions('sales.read')
  list(@TenantAuthParam() auth: TenantAuth, @ZQuery(orderListQuerySchema) q: z.infer<typeof orderListQuerySchema>) {
    return this.sales.listOrders(auth, q);
  }

  @Get('orders/:id')
  @TenantRequired()
  get(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    assertCanRead(auth);
    return this.sales.getOrder(auth, id);
  }

  @Post('orders/:id/payments')
  @RequirePermissions('pos.access')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiZodBody(paymentCreateSchema)
  pay(
    @TenantAuthParam() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @ZBody(paymentCreateSchema) b: z.infer<typeof paymentCreateSchema>,
    @Req() req: Request,
  ) {
    return this.sales.pay(auth, id, idemKey(key), b, { ip: clientIp(req) });
  }

  @Get('payments/:id')
  @RequirePermissions('pos.access')
  payment(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    return this.sales.getPayment(auth, id);
  }

  @Post('payments/:id/cancel')
  @HttpCode(200)
  @RequirePermissions('pos.access')
  cancelPayment(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    return this.sales.cancelPendingPayment(auth, id, { ip: clientIp(req) });
  }

  @Post('orders/:id/void')
  @HttpCode(200)
  @TenantRequired()
  @ApiZodBody(voidSchema)
  void(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @ZBody(voidSchema) b: z.infer<typeof voidSchema>, @Req() req: Request) {
    assertCanRead(auth);
    return this.sales.voidOrder(auth, id, b.reason, b.approver, { ip: clientIp(req) });
  }

  @Post('orders/:id/refunds')
  @TenantRequired()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiZodBody(refundCreateSchema)
  refund(
    @TenantAuthParam() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @ZBody(refundCreateSchema) b: z.infer<typeof refundCreateSchema>,
    @Req() req: Request,
  ) {
    assertCanRead(auth);
    return this.sales.refund(auth, id, idemKey(key), b, { ip: clientIp(req) });
  }

  @Patch('orders/:id/fulfillment')
  @TenantRequired()
  @ApiZodBody(fulfillmentSchema)
  fulfillment(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @ZBody(fulfillmentSchema) b: z.infer<typeof fulfillmentSchema>, @Req() req: Request) {
    const p = auth.tenant.permissions;
    if (!p.includes('pos.access') && !p.includes('kds.access')) throw forbidden();
    return this.sales.advanceFulfillment(auth, id, b.status, { ip: clientIp(req) });
  }
}
