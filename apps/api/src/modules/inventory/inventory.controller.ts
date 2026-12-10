import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  adjustmentSchema,
  countCreateSchema,
  countLinesSchema,
  inventoryItemSchema,
  inventoryItemUpdateSchema,
  locationSchema,
  locationUpdateSchema,
  receiptSchema,
  recipeSaveSchema,
  reorderRuleSchema,
  STOCK_MOVE_KINDS,
  transferCancelSchema,
  transferCreateSchema,
  transferQtySchema,
  wasteSchema,
} from '@tenant-os/contracts';
import type { Request } from 'express';
import { z } from 'zod';
import {
  canAccessOutlet,
  clientIp,
  RequirePermissions,
  TenantAuthParam,
  TenantRequired,
  type TenantAuth,
} from '../../common/auth-context';
import { badRequest, forbidden } from '../../common/errors';
import { ApiZodBody, ZBody, ZQuery } from '../../common/zod';
import { DbService } from '../../infra/db.service';
import { AuditService } from '../audit/audit.service';
import { CountsService } from './counts.service';
import { InventoryService } from './inventory.service';
import { RecipeService } from './recipe.service';
import { TransfersService } from './transfers.service';

const ctx = (a: TenantAuth) => ({ tenantId: a.tenant.id, userId: a.user.id });
const uuid = z.string().uuid();
const locQuery = z.object({ locationId: uuid }).strict();
const movementQuery = z
  .object({
    locationId: uuid.optional(),
    itemId: uuid.optional(),
    kind: z.enum(STOCK_MOVE_KINDS).optional(),
    from: z.string().datetime({ offset: true }).optional(),
    to: z.string().datetime({ offset: true }).optional(),
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();
const wasteQuery = z
  .object({
    locationId: uuid,
    from: z.string().datetime({ offset: true }).optional(),
    to: z.string().datetime({ offset: true }).optional(),
  })
  .strict();
const ruleBody = z.object({ locationId: uuid, itemId: uuid }).strict();

@ApiTags('inventory')
@Controller('inventory')
export class InventoryController {
  constructor(
    private readonly db: DbService,
    private readonly inv: InventoryService,
    private readonly transfers: TransfersService,
    private readonly counts: CountsService,
  ) {}

  // ---------------------------------------------------------------- locations
  @Get('locations')
  @TenantRequired()
  @RequirePermissions('inventory.read')
  locations(
    @TenantAuthParam() auth: TenantAuth,
    @Query('all') all?: string,
    @Query('forTransfer') forTransfer?: string,
  ) {
    return this.db.tenant(ctx(auth), (tx) =>
      this.inv.locations(tx, auth, { includeArchived: all === '1', everyLocation: forTransfer === '1' }),
    );
  }

  @Post('locations')
  @TenantRequired()
  @RequirePermissions('inventory.manage')
  @ApiZodBody(locationSchema)
  createLocation(
    @TenantAuthParam() auth: TenantAuth,
    @ZBody(locationSchema) body: z.infer<typeof locationSchema>,
    @Req() req: Request,
  ) {
    return this.db.tenant(ctx(auth), (tx) => this.inv.createLocation(tx, auth, body.name, clientIp(req)));
  }

  @Patch('locations/:id')
  @TenantRequired()
  @RequirePermissions('inventory.manage')
  @ApiZodBody(locationUpdateSchema)
  updateLocation(
    @TenantAuthParam() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @ZBody(locationUpdateSchema) body: z.infer<typeof locationUpdateSchema>,
    @Req() req: Request,
  ) {
    return this.db.tenant(ctx(auth), (tx) => this.inv.updateLocation(tx, auth, id, body, clientIp(req)));
  }

  // ---------------------------------------------------------------- items
  @Get('items')
  @TenantRequired()
  @RequirePermissions('inventory.read')
  items(@TenantAuthParam() auth: TenantAuth, @Query('status') status?: string, @Query('q') q?: string) {
    return this.db.tenant(ctx(auth), (tx) => this.inv.listItems(tx, { status, q: q?.trim().slice(0, 60) }));
  }

  @Post('items')
  @TenantRequired()
  @RequirePermissions('inventory.manage')
  @ApiZodBody(inventoryItemSchema)
  createItem(
    @TenantAuthParam() auth: TenantAuth,
    @ZBody(inventoryItemSchema) body: z.infer<typeof inventoryItemSchema>,
    @Req() req: Request,
  ) {
    return this.db.tenant(ctx(auth), (tx) => this.inv.createItem(tx, auth, body, clientIp(req)));
  }

  @Patch('items/:id')
  @TenantRequired()
  @RequirePermissions('inventory.manage')
  @ApiZodBody(inventoryItemUpdateSchema)
  updateItem(
    @TenantAuthParam() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @ZBody(inventoryItemUpdateSchema) body: z.infer<typeof inventoryItemUpdateSchema>,
    @Req() req: Request,
  ) {
    return this.db.tenant(ctx(auth), (tx) => this.inv.updateItem(tx, auth, id, body, clientIp(req)));
  }

  @Get('items/:id/stock')
  @TenantRequired()
  @RequirePermissions('inventory.read')
  itemStock(
    @TenantAuthParam() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @ZQuery(locQuery) q: z.infer<typeof locQuery>,
  ) {
    return this.db.tenant(ctx(auth), (tx) => this.inv.itemStock(tx, auth, id, q.locationId));
  }

  // ---------------------------------------------------------------- stock, ledger, rules
  @Get('stock')
  @TenantRequired()
  @RequirePermissions('inventory.read')
  stock(@TenantAuthParam() auth: TenantAuth, @ZQuery(locQuery) q: z.infer<typeof locQuery>) {
    return this.db.tenant(ctx(auth), (tx) => this.inv.stock(tx, auth, q.locationId));
  }

  @Get('movements')
  @TenantRequired()
  @RequirePermissions('inventory.read')
  movements(@TenantAuthParam() auth: TenantAuth, @ZQuery(movementQuery) q: z.infer<typeof movementQuery>) {
    return this.db.tenant(ctx(auth), (tx) => this.inv.movements(tx, auth, q));
  }

  @Put('reorder-rules')
  @TenantRequired()
  @RequirePermissions('inventory.manage')
  @ApiZodBody(reorderRuleSchema)
  setRule(
    @TenantAuthParam() auth: TenantAuth,
    @ZBody(reorderRuleSchema) body: z.infer<typeof reorderRuleSchema>,
    @Req() req: Request,
  ) {
    return this.db.tenant(ctx(auth), (tx) => this.inv.setRule(tx, auth, body, clientIp(req)));
  }

  @Delete('reorder-rules')
  @TenantRequired()
  @RequirePermissions('inventory.manage')
  removeRule(
    @TenantAuthParam() auth: TenantAuth,
    @ZQuery(ruleBody) q: z.infer<typeof ruleBody>,
    @Req() req: Request,
  ) {
    return this.db.tenant(ctx(auth), (tx) =>
      this.inv.setRule(tx, auth, { ...q, remove: true }, clientIp(req)),
    );
  }

  // ---------------------------------------------------------------- receipts, waste, corrections
  @Post('receipts')
  @TenantRequired()
  @RequirePermissions('inventory.receive')
  @ApiZodBody(receiptSchema)
  receive(
    @TenantAuthParam() auth: TenantAuth,
    @ZBody(receiptSchema) body: z.infer<typeof receiptSchema>,
    @Req() req: Request,
  ) {
    return this.db.tenant(ctx(auth), (tx) => this.inv.receive(tx, auth, body, clientIp(req)));
  }

  @Get('receipts')
  @TenantRequired()
  @RequirePermissions('inventory.read')
  receipts(@TenantAuthParam() auth: TenantAuth, @ZQuery(locQuery) q: z.infer<typeof locQuery>) {
    return this.db.tenant(ctx(auth), (tx) => this.inv.receipts(tx, auth, q.locationId));
  }

  @Post('waste')
  @TenantRequired()
  @RequirePermissions('inventory.adjust')
  @ApiZodBody(wasteSchema)
  waste(
    @TenantAuthParam() auth: TenantAuth,
    @ZBody(wasteSchema) body: z.infer<typeof wasteSchema>,
    @Req() req: Request,
  ) {
    return this.db.tenant(ctx(auth), (tx) => this.inv.waste(tx, auth, body, clientIp(req)));
  }

  @Get('waste')
  @TenantRequired()
  @RequirePermissions('inventory.read')
  wasteList(@TenantAuthParam() auth: TenantAuth, @ZQuery(wasteQuery) q: z.infer<typeof wasteQuery>) {
    return this.db.tenant(ctx(auth), (tx) => this.inv.wasteList(tx, auth, q));
  }

  @Post('adjustments')
  @TenantRequired()
  @RequirePermissions('inventory.adjust')
  @ApiZodBody(adjustmentSchema)
  adjust(
    @TenantAuthParam() auth: TenantAuth,
    @ZBody(adjustmentSchema) body: z.infer<typeof adjustmentSchema>,
    @Req() req: Request,
  ) {
    return this.db.tenant(ctx(auth), (tx) => this.inv.adjust(tx, auth, body, clientIp(req)));
  }

  // ---------------------------------------------------------------- transfers
  @Get('transfers')
  @TenantRequired()
  @RequirePermissions('inventory.read')
  listTransfers(
    @TenantAuthParam() auth: TenantAuth,
    @Query('status') status?: string,
    @Query('locationId') locationId?: string,
  ) {
    if (locationId && !uuid.safeParse(locationId).success)
      throw badRequest('VALIDATION', 'Lokasi tidak valid');
    return this.db.tenant(ctx(auth), (tx) => this.transfers.list(tx, auth, { status, locationId }));
  }

  @Get('transfers/:id')
  @TenantRequired()
  @RequirePermissions('inventory.read')
  getTransfer(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tenant(ctx(auth), (tx) => this.transfers.get(tx, auth, id));
  }

  @Post('transfers')
  @TenantRequired()
  @RequirePermissions('inventory.transfer')
  @ApiZodBody(transferCreateSchema)
  createTransfer(
    @TenantAuthParam() auth: TenantAuth,
    @ZBody(transferCreateSchema) body: z.infer<typeof transferCreateSchema>,
    @Req() req: Request,
  ) {
    return this.db.tenant(ctx(auth), (tx) => this.transfers.create(tx, auth, body, clientIp(req)));
  }

  @Post('transfers/:id/approve')
  @HttpCode(200)
  @TenantRequired()
  @RequirePermissions('inventory.approve')
  approveTransfer(
    @TenantAuthParam() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    return this.db.tenant(ctx(auth), (tx) => this.transfers.approve(tx, auth, id, clientIp(req)));
  }

  @Post('transfers/:id/send')
  @HttpCode(200)
  @TenantRequired()
  @RequirePermissions('inventory.transfer')
  @ApiZodBody(transferQtySchema)
  sendTransfer(
    @TenantAuthParam() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @ZBody(transferQtySchema) body: z.infer<typeof transferQtySchema>,
    @Req() req: Request,
  ) {
    return this.db.tenant(ctx(auth), (tx) => this.transfers.send(tx, auth, id, body, clientIp(req)));
  }

  @Post('transfers/:id/receive')
  @HttpCode(200)
  @TenantRequired()
  @RequirePermissions('inventory.transfer')
  @ApiZodBody(transferQtySchema)
  receiveTransfer(
    @TenantAuthParam() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @ZBody(transferQtySchema) body: z.infer<typeof transferQtySchema>,
    @Req() req: Request,
  ) {
    return this.db.tenant(ctx(auth), (tx) => this.transfers.receive(tx, auth, id, body, clientIp(req)));
  }

  @Post('transfers/:id/cancel')
  @HttpCode(200)
  @TenantRequired()
  @RequirePermissions('inventory.transfer')
  @ApiZodBody(transferCancelSchema)
  cancelTransfer(
    @TenantAuthParam() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @ZBody(transferCancelSchema) body: z.infer<typeof transferCancelSchema>,
    @Req() req: Request,
  ) {
    return this.db.tenant(ctx(auth), (tx) => this.transfers.cancel(tx, auth, id, body.reason, clientIp(req)));
  }

  // ---------------------------------------------------------------- stock counts
  @Get('counts')
  @TenantRequired()
  @RequirePermissions('inventory.read')
  listCounts(@TenantAuthParam() auth: TenantAuth, @Query('locationId') locationId?: string) {
    if (locationId && !uuid.safeParse(locationId).success)
      throw badRequest('VALIDATION', 'Lokasi tidak valid');
    return this.db.tenant(ctx(auth), (tx) => this.counts.list(tx, auth, locationId));
  }

  @Get('counts/:id')
  @TenantRequired()
  @RequirePermissions('inventory.read')
  getCount(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tenant(ctx(auth), (tx) => this.counts.get(tx, auth, id));
  }

  @Post('counts')
  @TenantRequired()
  @RequirePermissions('inventory.count')
  @ApiZodBody(countCreateSchema)
  createCount(
    @TenantAuthParam() auth: TenantAuth,
    @ZBody(countCreateSchema) body: z.infer<typeof countCreateSchema>,
    @Req() req: Request,
  ) {
    return this.db.tenant(ctx(auth), (tx) => this.counts.create(tx, auth, body, clientIp(req)));
  }

  @Put('counts/:id/lines')
  @TenantRequired()
  @RequirePermissions('inventory.count')
  @ApiZodBody(countLinesSchema)
  enterCount(
    @TenantAuthParam() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @ZBody(countLinesSchema) body: z.infer<typeof countLinesSchema>,
  ) {
    return this.db.tenant(ctx(auth), (tx) => this.counts.enter(tx, auth, id, body.lines));
  }

  @Post('counts/:id/post')
  @HttpCode(200)
  @TenantRequired()
  @RequirePermissions('inventory.approve')
  postCount(
    @TenantAuthParam() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    return this.db.tenant(ctx(auth), (tx) => this.counts.post(tx, auth, id, clientIp(req)));
  }

  @Post('counts/:id/cancel')
  @HttpCode(200)
  @TenantRequired()
  @RequirePermissions('inventory.count')
  cancelCount(
    @TenantAuthParam() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    return this.db.tenant(ctx(auth), (tx) => this.counts.cancel(tx, auth, id, clientIp(req)));
  }
}

// ================================================================ recipes & cost of goods

const outletQuery = z.object({ outletId: uuid.optional() }).strict();

@ApiTags('recipes')
@Controller('recipes')
export class RecipesController {
  constructor(
    private readonly db: DbService,
    private readonly recipes: RecipeService,
    private readonly audit: AuditService,
  ) {}

  /** The outlet whose stock prices the recipes: the one asked for, else the member's first outlet. */
  private outlet(auth: TenantAuth, outletId?: string) {
    const id = outletId ?? auth.device?.outletId ?? auth.tenant.outletIds[0];
    if (!id) throw badRequest('OUTLET_REQUIRED', 'Pilih outlet');
    if (!canAccessOutlet(auth, id)) throw forbidden('Outlet di luar akses Anda');
    return id;
  }

  private async firstOutlet(auth: TenantAuth, outletId?: string) {
    if (outletId || auth.device || !auth.tenant.allOutlets) return this.outlet(auth, outletId);
    const o = await this.db.tenant(ctx(auth), (tx) =>
      tx.outlet.findFirst({
        where: { status: 'active' },
        orderBy: { createdAt: 'asc' },
        select: { id: true },
      }),
    );
    if (!o) throw badRequest('OUTLET_REQUIRED', 'Belum ada outlet');
    return o.id;
  }

  @Get()
  @TenantRequired()
  @RequirePermissions('recipes.manage')
  async list(@TenantAuthParam() auth: TenantAuth, @ZQuery(outletQuery) q: z.infer<typeof outletQuery>) {
    const outletId = await this.firstOutlet(auth, q.outletId);
    return this.db.tenant(ctx(auth), (tx) => this.recipes.list(tx, auth.tenant.id, outletId));
  }

  @Get('options')
  @TenantRequired()
  @RequirePermissions('recipes.manage')
  async options(@TenantAuthParam() auth: TenantAuth, @ZQuery(outletQuery) q: z.infer<typeof outletQuery>) {
    const outletId = await this.firstOutlet(auth, q.outletId);
    return this.db.tenant(ctx(auth), (tx) => this.recipes.options(tx, auth.tenant.id, outletId));
  }

  @Get('products/:id')
  @TenantRequired()
  @RequirePermissions('recipes.manage')
  async detail(
    @TenantAuthParam() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @ZQuery(outletQuery) q: z.infer<typeof outletQuery>,
  ) {
    const outletId = await this.firstOutlet(auth, q.outletId);
    return this.db.tenant(ctx(auth), (tx) => this.recipes.detail(tx, auth.tenant.id, id, outletId));
  }

  @Put('products/:id')
  @TenantRequired()
  @RequirePermissions('recipes.manage')
  @ApiZodBody(recipeSaveSchema)
  saveProduct(
    @TenantAuthParam() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @ZBody(recipeSaveSchema) body: z.infer<typeof recipeSaveSchema>,
    @Req() req: Request,
  ) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const v = await this.recipes.save(tx, {
        tenantId: auth.tenant.id,
        userId: auth.user.id,
        productId: id,
        body,
      });
      await this.audit.log(tx, {
        tenantId: auth.tenant.id,
        actorUserId: auth.user.id,
        action: 'recipe.saved',
        entityType: 'product',
        entityId: id,
        data: { version: v.version, effectiveFrom: v.effectiveFrom.toISOString(), lines: body.lines.length },
        ip: clientIp(req),
      });
      return { id: v.id, version: v.version, effectiveFrom: v.effectiveFrom };
    });
  }

  @Put('options/:id')
  @TenantRequired()
  @RequirePermissions('recipes.manage')
  @ApiZodBody(recipeSaveSchema)
  saveOption(
    @TenantAuthParam() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @ZBody(recipeSaveSchema) body: z.infer<typeof recipeSaveSchema>,
    @Req() req: Request,
  ) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const v = await this.recipes.save(tx, {
        tenantId: auth.tenant.id,
        userId: auth.user.id,
        optionId: id,
        body,
      });
      await this.audit.log(tx, {
        tenantId: auth.tenant.id,
        actorUserId: auth.user.id,
        action: 'recipe.saved',
        entityType: 'modifier_option',
        entityId: id,
        data: { version: v.version, effectiveFrom: v.effectiveFrom.toISOString(), lines: body.lines.length },
        ip: clientIp(req),
      });
      return { id: v.id, version: v.version, effectiveFrom: v.effectiveFrom };
    });
  }
}
