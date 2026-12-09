import { Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { z } from 'zod';
import {
  availabilitySchema,
  categoryCreateSchema,
  categoryUpdateSchema,
  modifierGroupSchema,
  productCreateSchema,
  productOutletSchema,
  productUpdateSchema,
  salesSettingsSchema,
} from '@tenant-os/contracts';
import type { Tx } from '@tenant-os/db';
import { canAccessOutlet, clientIp, RequirePermissions, TenantAuthParam, TenantRequired, type TenantAuth } from '../../common/auth-context';
import { badRequest, conflict, forbidden, notFound } from '../../common/errors';
import { toNum } from '../../common/money';
import { ApiZodBody, ZBody } from '../../common/zod';
import { DbService } from '../../infra/db.service';
import { AuditService } from '../audit/audit.service';
import { GatewayService } from '../sales/gateway.service';
import { LoyaltyService } from '../customers/loyalty.service';
import { PromotionService } from '../customers/promotions.service';
import { clockAt } from '@tenant-os/domain';
import { MenuService } from './menu.service';
import { RealtimeService } from '../../infra/realtime.service';

const ctx = (a: TenantAuth) => ({ tenantId: a.tenant.id, userId: a.user.id });

@ApiTags('catalog')
@Controller()
export class CatalogController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly menu: MenuService,
    private readonly gateway: GatewayService,
    private readonly rt: RealtimeService,
    private readonly promos: PromotionService,
    private readonly loyalty: LoyaltyService,
  ) {}

  // ------------------------------------------------------------ categories
  @Get('catalog/categories')
  @TenantRequired()
  categories(@TenantAuthParam() auth: TenantAuth) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const rows = await tx.category.findMany({
        orderBy: [{ status: 'asc' }, { sortOrder: 'asc' }, { name: 'asc' }],
        include: { _count: { select: { products: { where: { status: 'active' } } } } },
      });
      return rows.map(({ _count, ...c }) => ({ ...c, productCount: _count.products }));
    });
  }

  @Post('catalog/categories')
  @RequirePermissions('catalog.manage')
  @ApiZodBody(categoryCreateSchema)
  createCategory(@TenantAuthParam() auth: TenantAuth, @ZBody(categoryCreateSchema) b: z.infer<typeof categoryCreateSchema>, @Req() req: Request) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const c = await tx.category.create({ data: { tenantId: auth.tenant.id, name: b.name, sortOrder: b.sortOrder ?? 0 } });
      await this.log(tx, auth, req, 'catalog.category_created', 'category', c.id, b);
      return c;
    });
  }

  @Patch('catalog/categories/:id')
  @RequirePermissions('catalog.manage')
  @ApiZodBody(categoryUpdateSchema)
  updateCategory(
    @TenantAuthParam() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @ZBody(categoryUpdateSchema) b: z.infer<typeof categoryUpdateSchema>,
    @Req() req: Request,
  ) {
    return this.db.tenant(ctx(auth), async (tx) => {
      if (!(await tx.category.findUnique({ where: { id } }))) throw notFound('Kategori');
      const c = await tx.category.update({ where: { id }, data: b });
      await this.log(tx, auth, req, 'catalog.category_updated', 'category', id, b);
      return c;
    });
  }

  // ------------------------------------------------------------ products
  @Get('catalog/products')
  @TenantRequired()
  products(@TenantAuthParam() auth: TenantAuth, @Query('status') status?: string, @Query('q') q?: string, @Query('categoryId') categoryId?: string) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const rows = await tx.product.findMany({
        where: {
          ...(status === 'all' ? {} : { status: status === 'archived' ? 'archived' : 'active' }),
          ...(categoryId && /^[0-9a-f-]{36}$/i.test(categoryId) ? { categoryId } : {}),
          ...(q ? { OR: [{ name: { contains: q.slice(0, 60), mode: 'insensitive' } }, { sku: { contains: q.slice(0, 32).toUpperCase() } }] } : {}),
        },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        include: {
          category: { select: { id: true, name: true } },
          groups: { orderBy: { sortOrder: 'asc' }, select: { groupId: true } },
          outlets: true,
        },
        take: 500,
      });
      return rows.map((p) => this.productOut(p));
    });
  }

  @Get('catalog/products/:id')
  @TenantRequired()
  product(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const p = await tx.product.findUnique({
        where: { id },
        include: { category: { select: { id: true, name: true } }, groups: { orderBy: { sortOrder: 'asc' }, select: { groupId: true } }, outlets: true },
      });
      if (!p) throw notFound('Menu');
      return this.productOut(p);
    });
  }

  @Post('catalog/products')
  @RequirePermissions('catalog.manage')
  @ApiZodBody(productCreateSchema)
  createProduct(@TenantAuthParam() auth: TenantAuth, @ZBody(productCreateSchema) b: z.infer<typeof productCreateSchema>, @Req() req: Request) {
    return this.db.tenant(ctx(auth), async (tx) => {
      await this.assertRefs(tx, b);
      if (await tx.product.findFirst({ where: { sku: b.sku }, select: { id: true } })) throw conflict('SKU_TAKEN', `SKU ${b.sku} sudah dipakai`);
      const { modifierGroupIds, basePrice, ...rest } = b;
      const p = await tx.product.create({ data: { ...rest, tenantId: auth.tenant.id, basePrice: BigInt(basePrice) } });
      if (modifierGroupIds?.length) await this.setGroups(tx, auth.tenant.id, p.id, modifierGroupIds);
      await this.log(tx, auth, req, 'catalog.product_created', 'product', p.id, b);
      return { id: p.id };
    });
  }

  @Patch('catalog/products/:id')
  @RequirePermissions('catalog.manage')
  @ApiZodBody(productUpdateSchema)
  updateProduct(
    @TenantAuthParam() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @ZBody(productUpdateSchema) b: z.infer<typeof productUpdateSchema>,
    @Req() req: Request,
  ) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const before = await tx.product.findUnique({ where: { id } });
      if (!before) throw notFound('Menu');
      await this.assertRefs(tx, b);
      if (b.sku && b.sku !== before.sku && (await tx.product.findFirst({ where: { sku: b.sku }, select: { id: true } })))
        throw conflict('SKU_TAKEN', `SKU ${b.sku} sudah dipakai`);
      const { modifierGroupIds, basePrice, ...rest } = b;
      await tx.product.update({ where: { id }, data: { ...rest, ...(basePrice !== undefined ? { basePrice: BigInt(basePrice) } : {}) } });
      if (modifierGroupIds) await this.setGroups(tx, auth.tenant.id, id, modifierGroupIds);
      const changes: Record<string, unknown> = { ...b };
      if (basePrice !== undefined) changes.basePrice = { from: toNum(before.basePrice), to: basePrice };
      await this.log(tx, auth, req, 'catalog.product_updated', 'product', id, changes);
      return { id };
    });
  }

  /** Per-outlet price override, sold-out flag and listing. */
  @Put('catalog/products/:id/outlets/:outletId')
  @RequirePermissions('catalog.manage')
  @ApiZodBody(productOutletSchema)
  setProductOutlet(
    @TenantAuthParam() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('outletId', ParseUUIDPipe) outletId: string,
    @ZBody(productOutletSchema) b: z.infer<typeof productOutletSchema>,
    @Req() req: Request,
  ) {
    if (!canAccessOutlet(auth, outletId)) throw forbidden('Outlet di luar akses Anda');
    return this.db.tenant(ctx(auth), async (tx) => {
      if (!(await tx.product.findUnique({ where: { id }, select: { id: true } }))) throw notFound('Menu');
      if (!(await tx.outlet.findUnique({ where: { id: outletId }, select: { id: true } }))) throw notFound('Outlet');
      const data = {
        ...(b.priceOverride !== undefined ? { priceOverride: b.priceOverride === null ? null : BigInt(b.priceOverride) } : {}),
        ...(b.isAvailable !== undefined ? { isAvailable: b.isAvailable } : {}),
        ...(b.isListed !== undefined ? { isListed: b.isListed } : {}),
      };
      const row = await tx.productOutlet.upsert({
        where: { productId_outletId: { productId: id, outletId } },
        create: { tenantId: auth.tenant.id, productId: id, outletId, ...data },
        update: data,
      });
      await this.log(tx, auth, req, 'catalog.product_outlet_updated', 'product', id, { outletId, ...b });
      return { ...row, priceOverride: row.priceOverride === null ? null : toNum(row.priceOverride) };
    });
  }

  /** Sold-out toggle from the POS or KDS. Narrower than catalog.manage on purpose. */
  @Post('catalog/availability')
  @RequirePermissions('catalog.availability')
  @ApiZodBody(availabilitySchema)
  availability(@TenantAuthParam() auth: TenantAuth, @ZBody(availabilitySchema) b: z.infer<typeof availabilitySchema>, @Req() req: Request) {
    if (!canAccessOutlet(auth, b.outletId)) throw forbidden('Outlet di luar akses Anda');
    return this.db.tenant(ctx(auth), async (tx) => {
      if (!(await tx.product.findUnique({ where: { id: b.productId }, select: { id: true } }))) throw notFound('Menu');
      await tx.productOutlet.upsert({
        where: { productId_outletId: { productId: b.productId, outletId: b.outletId } },
        create: { tenantId: auth.tenant.id, productId: b.productId, outletId: b.outletId, isAvailable: b.isAvailable },
        update: { isAvailable: b.isAvailable },
      });
      await this.log(tx, auth, req, b.isAvailable ? 'catalog.marked_available' : 'catalog.marked_sold_out', 'product', b.productId, { outletId: b.outletId });
      // other tills at the outlet refresh their menu so nobody sells what just ran out
      this.rt.emitAfter(tx, auth.tenant.id, b.outletId, ['catalog'], { productId: b.productId });
      return { ok: true };
    });
  }

  // ------------------------------------------------------------ modifier groups
  @Get('catalog/modifier-groups')
  @TenantRequired()
  groups(@TenantAuthParam() auth: TenantAuth) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const rows = await tx.modifierGroup.findMany({
        orderBy: [{ status: 'asc' }, { name: 'asc' }],
        include: { options: { where: { status: 'active' }, orderBy: { sortOrder: 'asc' } }, _count: { select: { products: true } } },
      });
      return rows.map(({ _count, options, ...g }) => ({
        ...g,
        productCount: _count.products,
        options: options.map((o) => ({ id: o.id, name: o.name, priceDelta: toNum(o.priceDelta), isDefault: o.isDefault, isAvailable: o.isAvailable })),
      }));
    });
  }

  @Post('catalog/modifier-groups')
  @RequirePermissions('catalog.manage')
  @ApiZodBody(modifierGroupSchema)
  createGroup(@TenantAuthParam() auth: TenantAuth, @ZBody(modifierGroupSchema) b: z.infer<typeof modifierGroupSchema>, @Req() req: Request) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const g = await tx.modifierGroup.create({ data: { tenantId: auth.tenant.id, name: b.name, minSelect: b.minSelect, maxSelect: b.maxSelect } });
      await tx.modifierOption.createMany({
        data: b.options.map((o, i) => ({
          tenantId: auth.tenant.id,
          groupId: g.id,
          name: o.name,
          priceDelta: BigInt(o.priceDelta),
          isDefault: o.isDefault,
          isAvailable: o.isAvailable,
          sortOrder: i,
        })),
      });
      await this.log(tx, auth, req, 'catalog.modifier_group_created', 'modifier_group', g.id, b);
      return { id: g.id };
    });
  }

  /** Replaces the group's option list: options sent with an id are updated, others archived, new ones created. */
  @Put('catalog/modifier-groups/:id')
  @RequirePermissions('catalog.manage')
  @ApiZodBody(modifierGroupSchema)
  updateGroup(
    @TenantAuthParam() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @ZBody(modifierGroupSchema) b: z.infer<typeof modifierGroupSchema>,
    @Req() req: Request,
  ) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const g = await tx.modifierGroup.findUnique({ where: { id }, include: { options: true } });
      if (!g) throw notFound('Grup pilihan');
      const known = new Set(g.options.map((o) => o.id));
      for (const o of b.options) if (o.id && !known.has(o.id)) throw badRequest('INVALID_OPTION', 'Pilihan tidak dikenal untuk grup ini');
      await tx.modifierGroup.update({ where: { id }, data: { name: b.name, minSelect: b.minSelect, maxSelect: b.maxSelect } });
      const keep = new Set(b.options.filter((o) => o.id).map((o) => o.id!));
      await tx.modifierOption.updateMany({ where: { groupId: id, id: { notIn: [...keep] } }, data: { status: 'archived' } });
      for (const [i, o] of b.options.entries()) {
        const data = { name: o.name, priceDelta: BigInt(o.priceDelta), isDefault: o.isDefault, isAvailable: o.isAvailable, sortOrder: i, status: 'active' as const };
        if (o.id) await tx.modifierOption.update({ where: { id: o.id }, data });
        else await tx.modifierOption.create({ data: { ...data, tenantId: auth.tenant.id, groupId: id } });
      }
      await this.log(tx, auth, req, 'catalog.modifier_group_updated', 'modifier_group', id, b);
      return { id };
    });
  }

  // ------------------------------------------------------------ outlet sales settings
  @Get('outlets/:id/sales-settings')
  @TenantRequired()
  salesSettings(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    if (!canAccessOutlet(auth, id)) throw notFound('Outlet');
    return this.db.tenant(ctx(auth), (tx) => this.menu.settings(tx, id));
  }

  @Put('outlets/:id/sales-settings')
  @RequirePermissions('sales.settings')
  @ApiZodBody(salesSettingsSchema)
  updateSalesSettings(
    @TenantAuthParam() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @ZBody(salesSettingsSchema) b: z.infer<typeof salesSettingsSchema>,
    @Req() req: Request,
  ) {
    if (!canAccessOutlet(auth, id)) throw notFound('Outlet');
    return this.db.tenant(ctx(auth), async (tx) => {
      if (!(await tx.outlet.findUnique({ where: { id }, select: { id: true } }))) throw notFound('Outlet');
      const before = await this.menu.settings(tx, id);
      await tx.outletSalesSettings.upsert({ where: { outletId: id }, create: { tenantId: auth.tenant.id, outletId: id, ...b }, update: b });
      const changes: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(b)) if (JSON.stringify((before as any)[k]) !== JSON.stringify(v)) changes[k] = { from: (before as any)[k], to: v };
      await this.log(tx, auth, req, 'outlet.sales_settings_updated', 'outlet', id, changes);
      return this.menu.settings(tx, id);
    });
  }

  // ------------------------------------------------------------ POS menu
  /** Everything the POS needs to sell at one outlet: effective prices, sold-out flags, groups, settings. */
  @Get('pos/menu')
  @RequirePermissions('pos.access')
  posMenu(@TenantAuthParam() auth: TenantAuth, @Query('outletId') outletId?: string) {
    const id = auth.device?.outletId ?? outletId;
    if (!id || !/^[0-9a-f-]{36}$/i.test(id)) throw badRequest('OUTLET_REQUIRED', 'Pilih outlet');
    if (!canAccessOutlet(auth, id)) throw forbidden('Outlet di luar akses Anda');
    return this.db.tenant(ctx(auth), async (tx) => {
      const m = await this.menu.forOutlet(tx, id);
      const loyalty = await this.loyalty.settings(tx);
      return {
        ...m,
        payments: { gateway: this.gateway.summary(await this.gateway.forTenant(tx)) },
        // Phase 6: the till prices promotions itself (also offline) with the same engine as the server
        promotions: await this.promos.rulesFor(tx, id, 'pos', clockAt(new Date(), m.outlet.timezone).date),
        loyalty: { enabled: loyalty.enabled, earnPer: loyalty.earnPer },
      };
    });
  }

  // ------------------------------------------------------------ helpers
  private productOut(p: any) {
    return {
      id: p.id,
      name: p.name,
      sku: p.sku,
      description: p.description,
      basePrice: toNum(p.basePrice),
      imageKey: p.imageKey,
      sortOrder: p.sortOrder,
      status: p.status,
      category: p.category,
      modifierGroupIds: p.groups.map((g: { groupId: string }) => g.groupId),
      outlets: p.outlets.map((o: any) => ({
        outletId: o.outletId,
        priceOverride: o.priceOverride === null ? null : toNum(o.priceOverride),
        isAvailable: o.isAvailable,
        isListed: o.isListed,
      })),
    };
  }

  private async assertRefs(tx: Tx, b: { categoryId?: string | null; modifierGroupIds?: string[] }) {
    if (b.categoryId && !(await tx.category.findUnique({ where: { id: b.categoryId }, select: { id: true } })))
      throw badRequest('INVALID_CATEGORY', 'Kategori tidak ditemukan');
    if (b.modifierGroupIds?.length) {
      const ids = [...new Set(b.modifierGroupIds)];
      const n = await tx.modifierGroup.count({ where: { id: { in: ids }, status: 'active' } });
      if (n !== ids.length) throw badRequest('INVALID_MODIFIER_GROUP', 'Grup pilihan tidak ditemukan');
    }
  }

  private async setGroups(tx: Tx, tenantId: string, productId: string, groupIds: string[]) {
    await tx.productModifierGroup.deleteMany({ where: { productId } });
    const ids = [...new Set(groupIds)];
    if (ids.length) await tx.productModifierGroup.createMany({ data: ids.map((groupId, i) => ({ tenantId, productId, groupId, sortOrder: i })) });
  }

  private log(tx: Tx, auth: TenantAuth, req: Request, action: string, entityType: string, entityId: string, data: unknown) {
    return this.audit.log(tx, {
      tenantId: auth.tenant.id,
      actorUserId: auth.user.id,
      deviceId: auth.device?.id,
      action,
      entityType,
      entityId,
      data: data as any,
      ip: clientIp(req),
    });
  }
}

