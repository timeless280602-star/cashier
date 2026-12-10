import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  customerCreateSchema,
  customerEraseSchema,
  customerLookupSchema,
  customerQuerySchema,
  customerUpdateSchema,
  loyaltySettingsSchema,
  pointsAdjustSchema,
  promotionQuerySchema,
  promotionSchema,
  promotionUpdateSchema,
  reviewHideSchema,
  reviewQuerySchema,
  rewardSchema,
  rewardUpdateSchema,
  segmentSchema,
  tierSchema,
  tierUpdateSchema,
  voucherCheckSchema,
  voucherCreateSchema,
  voucherQuerySchema,
  voucherUpdateSchema,
} from '@tenant-os/contracts';
import type { Request } from 'express';
import { z } from 'zod';
import { clientIp, RequirePermissions, TenantAuthParam, TenantRequired, type TenantAuth } from '../../common/auth-context';
import { badRequest, forbidden } from '../../common/errors';
import { ApiZodBody, ZBody, ZQuery } from '../../common/zod';
import { CustomersService } from './customers.service';
import { PromotionService } from './promotions.service';
import { ReviewsService } from './reviews.service';

const anyOf = (a: TenantAuth, ...perms: string[]) => {
  if (!perms.some((p) => a.tenant.permissions.includes(p))) throw forbidden();
};
const summaryQuery = z.object({ days: z.coerce.number().int().min(1).max(3650).default(90), outletId: z.string().uuid().optional() });

/** Members, segments and the loyalty program (back office), and the member lookup at the till. */
@ApiTags('customers')
@Controller()
export class CustomersController {
  constructor(private readonly customers: CustomersService) {}

  // ------------------------------------------------------------ POS
  @Get('pos/customers')
  @RequirePermissions('pos.access')
  lookup(@TenantAuthParam() auth: TenantAuth, @ZQuery(customerLookupSchema) q: z.infer<typeof customerLookupSchema>) {
    return this.customers.lookup(auth, q.q);
  }

  /** The cashier registers a member with the customer's consent. */
  @Post('pos/customers')
  @RequirePermissions('pos.access')
  @ApiZodBody(customerCreateSchema)
  posCreate(@TenantAuthParam() auth: TenantAuth, @ZBody(customerCreateSchema) b: z.infer<typeof customerCreateSchema>, @Req() req: Request) {
    return this.customers.create(auth, b, 'pos', clientIp(req));
  }

  @Get('pos/customers/:id')
  @RequirePermissions('pos.access')
  posGet(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    return this.customers.pos(auth, id);
  }

  @Post('pos/vouchers/check')
  @HttpCode(200)
  @RequirePermissions('pos.access')
  @ApiZodBody(voucherCheckSchema)
  checkVoucher(@TenantAuthParam() auth: TenantAuth, @ZBody(voucherCheckSchema) b: z.infer<typeof voucherCheckSchema>) {
    return this.customers.checkVoucher(auth, b);
  }

  // ------------------------------------------------------------ back office
  @Get('customers')
  @RequirePermissions('customers.read')
  list(@TenantAuthParam() auth: TenantAuth, @ZQuery(customerQuerySchema) q: z.infer<typeof customerQuerySchema>) {
    return this.customers.list(auth, q);
  }

  @Get('customers/segments')
  @RequirePermissions('customers.read')
  segments(@TenantAuthParam() auth: TenantAuth) {
    return this.customers.segments(auth);
  }

  @Post('customers/segments')
  @RequirePermissions('customers.manage')
  @ApiZodBody(segmentSchema)
  createSegment(@TenantAuthParam() auth: TenantAuth, @ZBody(segmentSchema) b: z.infer<typeof segmentSchema>) {
    return this.customers.saveSegment(auth, null, b);
  }

  @Patch('customers/segments/:id')
  @RequirePermissions('customers.manage')
  @ApiZodBody(segmentSchema)
  updateSegment(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @ZBody(segmentSchema) b: z.infer<typeof segmentSchema>) {
    return this.customers.saveSegment(auth, id, b);
  }

  @Delete('customers/segments/:id')
  @RequirePermissions('customers.manage')
  deleteSegment(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    return this.customers.deleteSegment(auth, id);
  }

  @Get('customers/:id')
  @RequirePermissions('customers.read')
  detail(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    return this.customers.detail(auth, id);
  }

  @Post('customers')
  @RequirePermissions('customers.manage')
  @ApiZodBody(customerCreateSchema)
  create(@TenantAuthParam() auth: TenantAuth, @ZBody(customerCreateSchema) b: z.infer<typeof customerCreateSchema>, @Req() req: Request) {
    return this.customers.create(auth, b, 'back_office', clientIp(req));
  }

  @Patch('customers/:id')
  @RequirePermissions('customers.manage')
  @ApiZodBody(customerUpdateSchema)
  update(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @ZBody(customerUpdateSchema) b: z.infer<typeof customerUpdateSchema>, @Req() req: Request) {
    return this.customers.update(auth, id, b, clientIp(req));
  }

  @Post('customers/:id/points')
  @RequirePermissions('customers.manage')
  @ApiZodBody(pointsAdjustSchema)
  adjust(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @ZBody(pointsAdjustSchema) b: z.infer<typeof pointsAdjustSchema>, @Req() req: Request) {
    return this.customers.adjustPoints(auth, id, b, clientIp(req));
  }

  /** Right to erasure: removes the customer's personal data for good. */
  @Post('customers/:id/erase')
  @RequirePermissions('customers.manage')
  @ApiZodBody(customerEraseSchema)
  erase(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @ZBody(customerEraseSchema) b: z.infer<typeof customerEraseSchema>, @Req() req: Request) {
    return this.customers.erase(auth, id, b.reason, clientIp(req));
  }

  // ------------------------------------------------------------ loyalty program
  @Get('loyalty')
  @TenantRequired()
  program(@TenantAuthParam() auth: TenantAuth) {
    anyOf(auth, 'customers.read', 'loyalty.manage');
    return this.customers.program(auth);
  }

  @Put('loyalty/settings')
  @RequirePermissions('loyalty.manage')
  @ApiZodBody(loyaltySettingsSchema)
  settings(@TenantAuthParam() auth: TenantAuth, @ZBody(loyaltySettingsSchema) b: z.infer<typeof loyaltySettingsSchema>, @Req() req: Request) {
    return this.customers.saveSettings(auth, b, clientIp(req));
  }

  @Post('loyalty/tiers')
  @RequirePermissions('loyalty.manage')
  @ApiZodBody(tierSchema)
  createTier(@TenantAuthParam() auth: TenantAuth, @ZBody(tierSchema) b: z.infer<typeof tierSchema>, @Req() req: Request) {
    return this.customers.saveTier(auth, null, b, clientIp(req));
  }

  @Patch('loyalty/tiers/:id')
  @RequirePermissions('loyalty.manage')
  @ApiZodBody(tierUpdateSchema)
  updateTier(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @ZBody(tierUpdateSchema) b: z.infer<typeof tierUpdateSchema>, @Req() req: Request) {
    return this.customers.saveTier(auth, id, b, clientIp(req));
  }

  @Post('loyalty/rewards')
  @RequirePermissions('loyalty.manage')
  @ApiZodBody(rewardSchema)
  createReward(@TenantAuthParam() auth: TenantAuth, @ZBody(rewardSchema) b: z.infer<typeof rewardSchema>, @Req() req: Request) {
    return this.customers.saveReward(auth, null, b, clientIp(req));
  }

  @Patch('loyalty/rewards/:id')
  @RequirePermissions('loyalty.manage')
  @ApiZodBody(rewardUpdateSchema)
  updateReward(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @ZBody(rewardUpdateSchema) b: z.infer<typeof rewardUpdateSchema>, @Req() req: Request) {
    return this.customers.saveReward(auth, id, b, clientIp(req));
  }
}

@ApiTags('promotions')
@Controller()
export class PromotionsController {
  constructor(private readonly promos: PromotionService) {}

  @Get('promotions')
  @TenantRequired()
  list(@TenantAuthParam() auth: TenantAuth, @ZQuery(promotionQuerySchema) q: z.infer<typeof promotionQuerySchema>) {
    anyOf(auth, 'promotions.manage', 'customers.read');
    return this.promos.list(auth, q);
  }

  @Get('promotions/:id')
  @TenantRequired()
  get(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    anyOf(auth, 'promotions.manage', 'customers.read');
    return this.promos.get(auth, id);
  }

  @Post('promotions')
  @RequirePermissions('promotions.manage')
  @ApiZodBody(promotionSchema)
  create(@TenantAuthParam() auth: TenantAuth, @ZBody(promotionSchema) b: z.infer<typeof promotionSchema>, @Req() req: Request) {
    return this.promos.create(auth, b, clientIp(req));
  }

  @Patch('promotions/:id')
  @RequirePermissions('promotions.manage')
  @ApiZodBody(promotionUpdateSchema)
  update(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @ZBody(promotionUpdateSchema) b: z.infer<typeof promotionUpdateSchema>, @Req() req: Request) {
    return this.promos.update(auth, id, b, clientIp(req));
  }

  @Get('vouchers')
  @RequirePermissions('promotions.manage')
  vouchers(@TenantAuthParam() auth: TenantAuth, @ZQuery(voucherQuerySchema) q: z.infer<typeof voucherQuerySchema>) {
    return this.promos.vouchers(auth, q);
  }

  /** One voucher code, or a batch of generated single-use codes. */
  @Post('vouchers')
  @RequirePermissions('promotions.manage')
  @ApiZodBody(voucherCreateSchema)
  createVouchers(@TenantAuthParam() auth: TenantAuth, @ZBody(voucherCreateSchema) b: z.infer<typeof voucherCreateSchema>, @Req() req: Request) {
    return this.promos.createVouchers(auth, b, clientIp(req));
  }

  @Patch('vouchers/:id')
  @RequirePermissions('promotions.manage')
  @ApiZodBody(voucherUpdateSchema)
  updateVoucher(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @ZBody(voucherUpdateSchema) b: z.infer<typeof voucherUpdateSchema>, @Req() req: Request) {
    return this.promos.updateVoucher(auth, id, b, clientIp(req));
  }
}

@ApiTags('reviews')
@Controller()
export class ReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Get('reviews/summary')
  @RequirePermissions('customers.read')
  summary(@TenantAuthParam() auth: TenantAuth, @ZQuery(summaryQuery) q: z.infer<typeof summaryQuery>) {
    return this.reviews.summary(auth, q);
  }

  @Get('reviews')
  @RequirePermissions('customers.read')
  list(@TenantAuthParam() auth: TenantAuth, @ZQuery(reviewQuerySchema) q: z.infer<typeof reviewQuerySchema>) {
    return this.reviews.list(auth, q);
  }

  /** Hide (with a reason, kept in the audit log) or show again a product review or visit rating. */
  @Patch('reviews/:kind/:id')
  @RequirePermissions('reviews.moderate')
  @ApiZodBody(reviewHideSchema)
  hide(
    @TenantAuthParam() auth: TenantAuth,
    @Param('kind') kind: string,
    @Param('id', ParseUUIDPipe) id: string,
    @ZBody(reviewHideSchema) b: z.infer<typeof reviewHideSchema>,
    @Req() req: Request,
  ) {
    if (kind !== 'product' && kind !== 'visit') throw badRequest('INVALID_KIND', 'Jenis ulasan tidak dikenal');
    return this.reviews.hide(auth, kind, id, b, clientIp(req));
  }
}
