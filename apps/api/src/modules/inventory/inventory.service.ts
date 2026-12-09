import { Injectable } from '@nestjs/common';
import type { InventoryItemInput, ReceiptInput, WasteInput } from '@tenant-os/contracts';
import { Prisma, type Tx } from '@tenant-os/db';
import { daysOfCover, enteredToMilli, priceChange, restockSuggestion, stockValue, type BaseUnit } from '@tenant-os/domain';
import { canAccessOutlet, type TenantAuth } from '../../common/auth-context';
import { badRequest, conflict, forbidden, notFound } from '../../common/errors';
import { AuditService } from '../audit/audit.service';
import { PayablesService } from '../finance/payables.service';
import { StockLedger, dec3, dec4, milli, num, ymd, type ItemInfo } from './ledger.service';

export const isUniqueViolation = (e: unknown) =>
  e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
const r3 = (m: number) => Math.round(m) / 1000;

export interface LocationRow {
  id: string;
  name: string;
  kind: 'outlet' | 'warehouse';
  outletId: string | null;
  status: string;
}

/** Labels for the ledger's sources, shown in movement lists. */
export const KIND_LABEL: Record<string, string> = {
  opening: 'Saldo awal',
  receipt: 'Penerimaan',
  sale: 'Penjualan',
  waste: 'Waste',
  transfer_out: 'Transfer keluar',
  transfer_in: 'Transfer masuk',
  count: 'Selisih opname',
  adjustment: 'Koreksi',
  purchase_return: 'Retur pembelian',
};

@Injectable()
export class InventoryService {
  constructor(
    private readonly ledger: StockLedger,
    private readonly audit: AuditService,
    private readonly payables: PayablesService,
  ) {}

  // ================================================================ locations

  /** Locations this member may work with: their outlets' stock, and warehouses for all-outlet members. */
  async locations(
    tx: Tx,
    auth: TenantAuth,
    opts: { includeArchived?: boolean; everyLocation?: boolean } = {},
  ): Promise<(LocationRow & { accessible: boolean })[]> {
    const rows = await tx.$queryRaw<
      {
        id: string;
        name: string;
        kind: 'outlet' | 'warehouse';
        outlet_id: string | null;
        status: string;
        outlet_name: string | null;
        outlet_status: string | null;
      }[]
    >`
      SELECT l.id, l.name, l.kind, l.outlet_id, l.status, o.name AS outlet_name, o.status AS outlet_status
      FROM stock_locations l LEFT JOIN outlets o ON o.id = l.outlet_id
      ORDER BY l.kind DESC, COALESCE(o.name, l.name)`;
    // a transfer request may name any location of the business as its other end (e.g. the central warehouse)
    return rows
      .map((r) => ({
        id: r.id,
        name: r.outlet_name ?? r.name,
        kind: r.kind,
        outletId: r.outlet_id,
        status: r.kind === 'outlet' ? (r.outlet_status === 'active' ? 'active' : 'archived') : r.status,
        accessible: this.canUse(auth, { kind: r.kind, outletId: r.outlet_id }),
      }))
      .filter((r) => opts.everyLocation || r.accessible)
      .filter((r) => opts.includeArchived || r.status === 'active');
  }

  canUse(auth: TenantAuth, l: { kind: string; outletId: string | null }) {
    if (l.kind === 'outlet') return canAccessOutlet(auth, l.outletId!);
    return !auth.device && auth.tenant.allOutlets;
  }

  async location(tx: Tx, auth: TenantAuth, id: string) {
    const l = await tx.stockLocation.findUnique({ where: { id } });
    if (!l) throw notFound('Lokasi stok');
    if (!this.canUse(auth, l)) throw forbidden('Lokasi stok di luar akses Anda');
    if (l.status !== 'active') throw conflict('LOCATION_ARCHIVED', 'Lokasi stok sudah diarsipkan');
    return l;
  }

  // ================================================================ items

  itemOut(i: {
    id: string;
    name: string;
    sku: string;
    kind: string;
    baseUnit: string;
    standardCost: Prisma.Decimal;
    trackBatches: boolean;
    note: string | null;
    status: string;
    units?: { name: string; factor: Prisma.Decimal }[];
  }) {
    return {
      id: i.id,
      name: i.name,
      sku: i.sku,
      kind: i.kind,
      baseUnit: i.baseUnit as BaseUnit,
      standardCost: num(i.standardCost),
      trackBatches: i.trackBatches,
      note: i.note,
      status: i.status,
      units: (i.units ?? []).map((u) => ({ name: u.name, factor: num(u.factor) })),
    };
  }

  async createItem(tx: Tx, auth: TenantAuth, body: InventoryItemInput, ip?: string) {
    try {
      const it = await tx.inventoryItem.create({
        data: {
          tenantId: auth.tenant.id,
          name: body.name,
          sku: body.sku,
          kind: body.kind,
          baseUnit: body.baseUnit,
          standardCost: dec4(body.standardCost),
          trackBatches: body.trackBatches,
          note: body.note ?? null,
          units: {
            create: body.units.map((u) => ({ name: u.name, factor: dec3(Math.round(u.factor * 1000)) })),
          },
        },
        include: { units: true },
      });
      await this.audit.log(tx, {
        tenantId: auth.tenant.id,
        actorUserId: auth.user.id,
        action: 'inventory.item_created',
        entityType: 'inventory_item',
        entityId: it.id,
        data: { name: it.name, sku: it.sku, baseUnit: it.baseUnit },
        ip,
      });
      return this.itemOut(it);
    } catch (e) {
      if (isUniqueViolation(e)) throw conflict('SKU_TAKEN', `Kode ${body.sku} sudah dipakai bahan lain`);
      throw e;
    }
  }

  async updateItem(
    tx: Tx,
    auth: TenantAuth,
    id: string,
    body: {
      name?: string;
      sku?: string;
      kind?: string;
      standardCost?: number;
      trackBatches?: boolean;
      note?: string | null;
      status?: 'active' | 'archived';
      units?: { name: string; factor: number }[];
    },
    ip?: string,
  ) {
    const cur = await tx.inventoryItem.findUnique({ where: { id }, include: { units: true } });
    if (!cur) throw notFound('Bahan');
    try {
      await tx.inventoryItem.update({
        where: { id },
        data: {
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.sku !== undefined ? { sku: body.sku } : {}),
          ...(body.kind !== undefined ? { kind: body.kind as 'ingredient' } : {}),
          ...(body.standardCost !== undefined ? { standardCost: dec4(body.standardCost) } : {}),
          ...(body.trackBatches !== undefined ? { trackBatches: body.trackBatches } : {}),
          ...(body.note !== undefined ? { note: body.note } : {}),
          ...(body.status !== undefined ? { status: body.status } : {}),
        },
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw conflict('SKU_TAKEN', `Kode ${body.sku} sudah dipakai bahan lain`);
      throw e;
    }
    if (body.units) {
      // units only describe how quantities are typed in; stored quantities are always in the base unit
      await tx.inventoryItemUnit.deleteMany({ where: { itemId: id } });
      if (body.units.length)
        await tx.inventoryItemUnit.createMany({
          data: body.units.map((u) => ({
            tenantId: auth.tenant.id,
            itemId: id,
            name: u.name,
            factor: dec3(Math.round(u.factor * 1000)),
          })),
        });
    }
    const changed: Record<string, unknown> = {};
    for (const k of ['name', 'sku', 'kind', 'trackBatches', 'note', 'status'] as const)
      if (body[k] !== undefined && body[k] !== cur[k]) changed[k] = { from: cur[k], to: body[k] };
    if (body.standardCost !== undefined && body.standardCost !== num(cur.standardCost))
      changed.standardCost = { from: num(cur.standardCost), to: body.standardCost };
    if (body.units) changed.units = body.units;
    await this.audit.log(tx, {
      tenantId: auth.tenant.id,
      actorUserId: auth.user.id,
      action: 'inventory.item_updated',
      entityType: 'inventory_item',
      entityId: id,
      data: changed as Prisma.InputJsonObject,
      ip,
    });
    return this.itemOut(
      await tx.inventoryItem.findUniqueOrThrow({ where: { id }, include: { units: true } }),
    );
  }

  async listItems(tx: Tx, f: { status?: string; q?: string }) {
    const rows = await tx.inventoryItem.findMany({
      where: {
        ...(f.status === 'all' ? {} : { status: f.status === 'archived' ? 'archived' : 'active' }),
        ...(f.q
          ? {
              OR: [
                { name: { contains: f.q, mode: 'insensitive' } },
                { sku: { contains: f.q, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      orderBy: { name: 'asc' },
      include: { units: { orderBy: { factor: 'asc' } } },
    });
    // how many current recipes use each item: archiving one in use would leave those menus without stock tracking
    const used = await tx.$queryRaw<{ item_id: string; n: number }[]>`
      SELECT l.item_id, COUNT(DISTINCT COALESCE(v.product_id, v.option_id))::int AS n FROM recipe_lines l JOIN recipe_versions v ON v.id = l.version_id GROUP BY l.item_id`;
    const usedBy = new Map(used.map((u) => [u.item_id, u.n]));
    return rows.map((r) => ({ ...this.itemOut(r), usedInRecipes: usedBy.get(r.id) ?? 0 }));
  }

  async createLocation(tx: Tx, auth: TenantAuth, name: string, ip?: string) {
    if (!auth.tenant.allOutlets)
      throw forbidden('Gudang pusat hanya bisa dibuat oleh pengguna dengan akses semua outlet');
    const l = await tx.stockLocation.create({ data: { tenantId: auth.tenant.id, name, kind: 'warehouse' } });
    await this.audit.log(tx, {
      tenantId: auth.tenant.id,
      actorUserId: auth.user.id,
      action: 'inventory.location_created',
      entityType: 'stock_location',
      entityId: l.id,
      data: { name },
      ip,
    });
    return { id: l.id, name: l.name, kind: l.kind, outletId: null, status: l.status };
  }

  async updateLocation(
    tx: Tx,
    auth: TenantAuth,
    id: string,
    body: { name?: string; status?: 'active' | 'archived' },
    ip?: string,
  ) {
    const l = await tx.stockLocation.findUnique({ where: { id } });
    if (!l || !this.canUse(auth, l)) throw notFound('Lokasi stok');
    if (l.kind === 'outlet')
      throw badRequest('OUTLET_LOCATION', 'Lokasi stok outlet mengikuti nama dan status outletnya');
    if (body.status === 'archived') {
      const left = await tx.stockBalance.count({ where: { locationId: id, qty: { not: 0 } } });
      if (left)
        throw conflict(
          'LOCATION_NOT_EMPTY',
          'Gudang masih berisi stok. Transfer atau koreksi dulu sampai kosong.',
        );
    }
    const u = await tx.stockLocation.update({ where: { id }, data: body });
    await this.audit.log(tx, {
      tenantId: auth.tenant.id,
      actorUserId: auth.user.id,
      action: 'inventory.location_updated',
      entityType: 'stock_location',
      entityId: id,
      data: body,
      ip,
    });
    return { id: u.id, name: u.name, kind: u.kind, outletId: null, status: u.status };
  }

  async setRule(
    tx: Tx,
    auth: TenantAuth,
    body:
      | { locationId: string; itemId: string; reorderPoint: number; parLevel: number }
      | { locationId: string; itemId: string; remove: true },
    ip?: string,
  ) {
    await this.location(tx, auth, body.locationId);
    if ('remove' in body) {
      await tx.reorderRule.deleteMany({ where: { locationId: body.locationId, itemId: body.itemId } });
    } else {
      await this.loadItems(tx, [body.itemId]);
      const data = {
        reorderPoint: dec3(Math.round(body.reorderPoint * 1000)),
        parLevel: dec3(Math.round(body.parLevel * 1000)),
      };
      await tx.reorderRule.upsert({
        where: { locationId_itemId: { locationId: body.locationId, itemId: body.itemId } },
        create: { tenantId: auth.tenant.id, locationId: body.locationId, itemId: body.itemId, ...data },
        update: data,
      });
    }
    await this.audit.log(tx, {
      tenantId: auth.tenant.id,
      actorUserId: auth.user.id,
      action: 'inventory.reorder_rule',
      entityType: 'inventory_item',
      entityId: body.itemId,
      data: body as unknown as Prisma.InputJsonObject,
      ip,
    });
    return { ok: true };
  }

  // ================================================================ stock overview

  /**
   * Stock of every active item at a location: on hand, still reserved by open orders that have not
   * taken their ingredients yet, value, restock suggestion, days of cover and lots about to expire.
   */
  async stock(tx: Tx, auth: TenantAuth, locationId: string) {
    const loc = await this.location(tx, auth, locationId);
    const rows = await tx.$queryRaw<
      {
        id: string;
        name: string;
        sku: string;
        kind: string;
        base_unit: BaseUnit;
        standard_cost: Prisma.Decimal;
        track_batches: boolean;
        qty: Prisma.Decimal | null;
        avg_cost: Prisma.Decimal | null;
        updated_at: Date | null;
        reorder_point: Prisma.Decimal | null;
        par_level: Prisma.Decimal | null;
      }[]
    >`
      SELECT i.id, i.name, i.sku, i.kind, i.base_unit, i.standard_cost, i.track_batches, b.qty, b.avg_cost, b.updated_at, r.reorder_point, r.par_level
      FROM inventory_items i
      LEFT JOIN stock_balances b ON b.item_id = i.id AND b.location_id = ${locationId}::uuid
      LEFT JOIN reorder_rules r ON r.item_id = i.id AND r.location_id = ${locationId}::uuid
      WHERE i.status = 'active'
      ORDER BY i.name`;
    const reserved = loc.outletId ? await this.reserved(tx, loc.outletId) : new Map<string, number>();
    const usage = await tx.$queryRaw<{ item_id: string; used: Prisma.Decimal; first_at: Date }[]>`
      SELECT item_id, -SUM(qty) AS used, MIN(created_at) AS first_at FROM stock_movements
      WHERE location_id = ${locationId}::uuid AND kind = 'sale' AND created_at > now() - interval '14 days'
      GROUP BY item_id`;
    const usageBy = new Map(usage.map((u) => [u.item_id, { used: milli(u.used), firstAt: u.first_at }]));
    const exp = await tx.$queryRaw<{ item_id: string; next_expiry: Date; expiring: Prisma.Decimal }[]>`
      SELECT item_id, MIN(expires_on) AS next_expiry, COALESCE(SUM(qty_remaining) FILTER (WHERE expires_on <= current_date + 3), 0) AS expiring
      FROM stock_batches WHERE location_id = ${locationId}::uuid AND qty_remaining > 0 AND expires_on IS NOT NULL
      GROUP BY item_id`;
    const expBy = new Map(
      exp.map((e) => [e.item_id, { next: ymd(e.next_expiry), expiring: milli(e.expiring) }]),
    );
    const now = Date.now();
    let totalValue = 0;
    const counts = { low: 0, negative: 0, expiring: 0 };
    const items = rows.map((r) => {
      const qty = milli(r.qty);
      const avg = num(r.avg_cost);
      const unitCost = avg > 0 ? avg : num(r.standard_cost);
      const res = reserved.get(r.id) ?? 0;
      const available = qty - res;
      const rp = r.reorder_point === null ? null : milli(r.reorder_point);
      const par = r.par_level === null ? null : milli(r.par_level);
      const suggestion = rp !== null && par !== null ? restockSuggestion(available, rp, par) : null;
      const u = usageBy.get(r.id);
      const days = u ? Math.min(14, Math.max(1, Math.ceil((now - u.firstAt.getTime()) / 86_400_000))) : 0;
      const daily = u ? Math.round(u.used / days) : 0;
      const e = expBy.get(r.id);
      const value = qty > 0 ? stockValue(qty, unitCost) : 0;
      totalValue += value;
      const flags = { negative: qty < 0, low: suggestion !== null, expiring: (e?.expiring ?? 0) > 0 };
      if (flags.low) counts.low++;
      if (flags.negative) counts.negative++;
      if (flags.expiring) counts.expiring++;
      return {
        id: r.id,
        name: r.name,
        sku: r.sku,
        kind: r.kind,
        unit: r.base_unit,
        trackBatches: r.track_batches,
        qty: r3(qty),
        reserved: r3(res),
        available: r3(available),
        avgCost: unitCost,
        costIsStandard: !(avg > 0),
        value,
        reorderPoint: rp === null ? null : r3(rp),
        parLevel: par === null ? null : r3(par),
        suggestion: suggestion === null ? null : r3(suggestion),
        dailyUsage: r3(daily),
        daysCover: daysOfCover(available, daily),
        nextExpiry: e?.next ?? null,
        expiringQty: r3(e?.expiring ?? 0),
        flags,
        updatedAt: r.updated_at,
      };
    });
    return {
      location: { id: loc.id, kind: loc.kind, outletId: loc.outletId },
      items,
      totals: { value: totalValue, items: items.length, ...counts },
    };
  }

  /** Ingredients promised to open orders that have not left stock yet (released when an order is cancelled). */
  async reserved(tx: Tx, outletId: string) {
    const rows = await tx.$queryRaw<{ item_id: string; qty: Prisma.Decimal }[]>`
      SELECT r->>'itemId' AS item_id, SUM((r->>'qty')::numeric * oi.qty) AS qty
      FROM orders o
      JOIN order_items oi ON oi.order_id = o.id
      CROSS JOIN LATERAL jsonb_array_elements(oi.recipe) r
      WHERE o.outlet_id = ${outletId}::uuid AND o.created_at > now() - interval '2 days'
        AND o.cancelled_at IS NULL AND o.fulfillment_status <> 'completed'
        AND oi.consumed_at IS NULL AND oi.recipe IS NOT NULL AND oi.status <> 'cancelled'
      GROUP BY 1`;
    return new Map(rows.map((r) => [r.item_id, milli(r.qty)]));
  }

  /** One item at one location: balance, open lots, rule, the last movements, and its stock elsewhere. */
  async itemStock(tx: Tx, auth: TenantAuth, itemId: string, locationId: string) {
    await this.location(tx, auth, locationId);
    const item = await tx.inventoryItem.findUnique({ where: { id: itemId }, include: { units: true } });
    if (!item) throw notFound('Bahan');
    const bal = await tx.stockBalance.findUnique({ where: { locationId_itemId: { locationId, itemId } } });
    const rule = await tx.reorderRule.findUnique({ where: { locationId_itemId: { locationId, itemId } } });
    const batches = await tx.stockBatch.findMany({
      where: { locationId, itemId, qtyRemaining: { gt: 0 } },
      orderBy: [{ expiresOn: { sort: 'asc', nulls: 'last' } }, { receivedAt: 'asc' }],
    });
    const movements = await this.movements(tx, auth, { locationId, itemId, page: 1, pageSize: 30 });
    const locs = await this.locations(tx, auth);
    const elsewhere = await tx.stockBalance.findMany({
      where: { itemId, locationId: { in: locs.map((l) => l.id) } },
    });
    return {
      item: this.itemOut(item),
      balance: {
        qty: r3(milli(bal?.qty)),
        avgCost: num(bal?.avgCost) > 0 ? num(bal?.avgCost) : num(item.standardCost),
        costIsStandard: !(num(bal?.avgCost) > 0),
      },
      rule: rule ? { reorderPoint: num(rule.reorderPoint), parLevel: num(rule.parLevel) } : null,
      batches: batches.map((b) => ({
        id: b.id,
        code: b.code,
        expiresOn: b.expiresOn ? ymd(b.expiresOn) : null,
        qtyReceived: num(b.qtyReceived),
        qtyRemaining: num(b.qtyRemaining),
        unitCost: num(b.unitCost),
        receivedAt: b.receivedAt,
      })),
      movements: movements.items,
      locations: locs.map((l) => ({
        id: l.id,
        name: l.name,
        kind: l.kind,
        qty: r3(milli(elsewhere.find((e) => e.locationId === l.id)?.qty)),
      })),
    };
  }

  // ================================================================ ledger view

  async movements(
    tx: Tx,
    auth: TenantAuth,
    f: {
      locationId?: string;
      itemId?: string;
      kind?: string;
      from?: string;
      to?: string;
      page: number;
      pageSize: number;
    },
  ) {
    const locs = await this.locations(tx, auth, { includeArchived: true });
    const allowed = f.locationId
      ? locs.some((l) => l.id === f.locationId)
        ? [f.locationId]
        : []
      : locs.map((l) => l.id);
    if (f.locationId && !allowed.length) throw forbidden('Lokasi stok di luar akses Anda');
    const where: Prisma.StockMovementWhereInput = {
      locationId: { in: allowed },
      ...(f.itemId ? { itemId: f.itemId } : {}),
      ...(f.kind ? { kind: f.kind as Prisma.StockMovementWhereInput['kind'] } : {}),
      ...(f.from || f.to
        ? {
            createdAt: {
              ...(f.from ? { gte: new Date(f.from) } : {}),
              ...(f.to ? { lt: new Date(f.to) } : {}),
            },
          }
        : {}),
    };
    const [total, rows] = await Promise.all([
      tx.stockMovement.count({ where }),
      tx.stockMovement.findMany({
        where,
        orderBy: { id: 'desc' },
        skip: (f.page - 1) * f.pageSize,
        take: f.pageSize,
      }),
    ]);
    const items = await this.ledger.items(
      tx,
      rows.map((r) => r.itemId),
    );
    const users = await this.userNames(
      tx,
      rows.map((r) => r.createdBy).filter((x): x is string => !!x),
    );
    const sources = await this.sourceLabels(tx, rows);
    const locName = new Map(locs.map((l) => [l.id, l.name]));
    return {
      total,
      page: f.page,
      pageSize: f.pageSize,
      items: rows.map((r) => ({
        id: Number(r.id),
        createdAt: r.createdAt,
        location: { id: r.locationId, name: locName.get(r.locationId) ?? '—' },
        item: {
          id: r.itemId,
          name: items.get(r.itemId)?.name ?? '—',
          unit: items.get(r.itemId)?.baseUnit ?? '',
        },
        kind: r.kind,
        kindLabel: KIND_LABEL[r.kind] ?? r.kind,
        qty: num(r.qty),
        unitCost: num(r.unitCost),
        value: Number(r.value),
        qtyAfter: num(r.qtyAfter),
        negative: r.negative,
        note: r.note,
        batches: r.batches,
        source: {
          type: r.sourceType,
          id: r.sourceId,
          label: sources.get(`${r.sourceType}:${r.sourceId}`) ?? null,
        },
        createdBy: r.createdBy ? (users.get(r.createdBy) ?? null) : null,
      })),
    };
  }

  private async sourceLabels(tx: Tx, rows: { sourceType: string; sourceId: string }[]) {
    const out = new Map<string, string>();
    const ids = (t: string) => [...new Set(rows.filter((r) => r.sourceType === t).map((r) => r.sourceId))];
    const oi = ids('order_item');
    if (oi.length) {
      const its = await tx.orderItem.findMany({
        where: { id: { in: oi } },
        select: { id: true, name: true, qty: true, orderId: true },
      });
      const ords = await tx.order.findMany({
        where: { id: { in: [...new Set(its.map((i) => i.orderId))] } },
        select: { id: true, number: true },
      });
      for (const i of its)
        out.set(
          `order_item:${i.id}`,
          `#${String(ords.find((o) => o.id === i.orderId)?.number ?? 0).padStart(4, '0')} · ${i.qty}× ${i.name}`,
        );
    }
    const rc = ids('receipt');
    if (rc.length)
      for (const g of await tx.goodsReceipt.findMany({
        where: { id: { in: rc } },
        select: { id: true, kind: true, supplierName: true, reference: true },
      }))
        out.set(
          `receipt:${g.id}`,
          [g.kind === 'opening' ? 'Saldo awal' : 'Terima', g.supplierName, g.reference]
            .filter(Boolean)
            .join(' · '),
        );
    const tr = ids('transfer');
    if (tr.length)
      for (const t of await tx.stockTransfer.findMany({
        where: { id: { in: tr } },
        select: { id: true, number: true },
      }))
        out.set(`transfer:${t.id}`, `TRF-${String(t.number).padStart(4, '0')}`);
    const ct = ids('count');
    if (ct.length)
      for (const c of await tx.stockCount.findMany({
        where: { id: { in: ct } },
        select: { id: true, number: true },
      }))
        out.set(`count:${c.id}`, `Opname #${c.number}`);
    const ws = ids('waste');
    if (ws.length)
      for (const w of await tx.wasteRecord.findMany({
        where: { id: { in: ws } },
        select: { id: true, reason: true },
      }))
        out.set(`waste:${w.id}`, WASTE_LABEL[w.reason] ?? w.reason);
    return out;
  }

  async userNames(tx: Tx, ids: string[]) {
    const uniq = [...new Set(ids)];
    if (!uniq.length) return new Map<string, string>();
    const rows = await tx.$queryRaw<
      { id: string; name: string }[]
    >`SELECT id, name FROM users WHERE id = ANY(${uniq}::uuid[])`;
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  // ================================================================ receipts (no purchase order yet) and opening stock

  async receive(tx: Tx, auth: TenantAuth, body: ReceiptInput, ip?: string) {
    const prior = await tx.goodsReceipt.findUnique({
      where: { tenantId_clientRef: { tenantId: auth.tenant.id, clientRef: body.clientRef } },
    });
    if (prior) return { id: prior.id, total: Number(prior.total), replayed: true, priceChanges: [] };
    await this.location(tx, auth, body.locationId);
    const items = await this.loadItems(
      tx,
      body.lines.map((l) => l.itemId),
    );
    const lines: ResolvedReceiptLine[] = body.lines.map((l, position) => {
      const it = items.get(l.itemId)!;
      const q = enteredToMilli(l.qty, l.unit, it.baseUnit, it.units);
      if (q === null || q <= 0)
        throw badRequest('UNKNOWN_UNIT', `${it.name}: satuan "${l.unit}" tidak dikenal`, {
          lineIndex: position,
        });
      return {
        it,
        position,
        qMilli: q,
        unitName: l.unit || it.baseUnit,
        unitQty: l.qty,
        unitPrice: l.unitPrice,
        value: Math.round(l.qty * l.unitPrice),
        batchCode: l.batchCode ?? null,
        expiresOn: l.expiresOn ?? null,
      };
    });
    const supplier = body.supplierId
      ? await tx.supplier.findUnique({ where: { id: body.supplierId }, select: { id: true, name: true } })
      : null;
    if (body.supplierId && !supplier) throw badRequest('UNKNOWN_SUPPLIER', 'Pemasok tidak ditemukan');
    return this.recordReceipt(
      tx,
      auth,
      {
        clientRef: body.clientRef,
        locationId: body.locationId,
        kind: body.kind,
        supplierId: supplier?.id ?? null,
        supplierName: supplier?.name ?? body.supplierName ?? null,
        reference: body.reference ?? null,
        note: body.note ?? null,
        payment: body.kind === 'opening' ? 'cash' : body.payment,
        payAccountId: body.payAccountId ?? null,
        dueOn: body.dueOn ?? null,
        purchaseOrderId: null,
      },
      lines,
      ip,
    );
  }

  /**
   * Writes a goods receipt and moves its stock in one transaction; used by plain receipts and by receipts
   * against a purchase order. A credit purchase (payment = payable) opens a supplier bill. Returns the
   * cost changes worth telling the owner about (per base unit, against the supplier's last price or the
   * current average).
   */
  async recordReceipt(
    tx: Tx,
    auth: TenantAuth,
    h: {
      clientRef: string;
      locationId: string;
      kind: 'receipt' | 'opening';
      supplierId: string | null;
      supplierName: string | null;
      reference: string | null;
      note: string | null;
      payment: 'cash' | 'bank' | 'payable';
      payAccountId: string | null;
      dueOn: string | null;
      purchaseOrderId: string | null;
    },
    lines: ResolvedReceiptLine[],
    ip?: string,
  ) {
    if (h.payment === 'payable' && !h.supplierId)
      throw badRequest('SUPPLIER_REQUIRED', 'Pilih pemasok untuk pembelian tempo (hutang)');
    const payAccountId =
      h.payment === 'payable' || h.kind === 'opening' ? null : await this.payables.cashAccountFor(tx, h.payment, h.payAccountId);
    const total = lines.reduce((a, x) => a + x.value, 0);

    // costs before this delivery, for the price-change warning
    const before = await tx.stockBalance.findMany({
      where: { locationId: h.locationId, itemId: { in: lines.map((x) => x.it.id) } },
      select: { itemId: true, avgCost: true },
    });
    const lastPrices = h.supplierId
      ? await tx.supplierItem.findMany({ where: { supplierId: h.supplierId, itemId: { in: lines.map((x) => x.it.id) } } })
      : [];

    const doc = await tx.goodsReceipt.create({
      data: {
        tenantId: auth.tenant.id,
        locationId: h.locationId,
        clientRef: h.clientRef,
        kind: h.kind,
        supplierName: h.supplierName,
        supplierId: h.supplierId,
        purchaseOrderId: h.purchaseOrderId,
        payment: h.payment,
        payAccountId,
        dueOn: h.dueOn ? new Date(`${h.dueOn}T00:00:00Z`) : null,
        reference: h.reference,
        note: h.note,
        total: BigInt(total),
        createdBy: auth.user.id,
        lines: {
          create: lines.map((x) => ({
            position: x.position,
            itemId: x.it.id,
            unitName: x.unitName,
            unitQty: new Prisma.Decimal(x.unitQty.toFixed(3)),
            qty: dec3(x.qMilli),
            unitCost: dec4(x.value / (x.qMilli / 1000)),
            value: BigInt(x.value),
            batchCode: x.batchCode,
            expiresOn: x.expiresOn ? new Date(`${x.expiresOn}T00:00:00Z`) : null,
            poLineId: x.poLineId ?? null,
          })),
        },
      },
    });
    for (const x of [...lines].sort(byItem))
      await this.ledger.move(tx, {
        tenantId: auth.tenant.id,
        locationId: h.locationId,
        item: x.it,
        kind: h.kind,
        qtyMilli: x.qMilli,
        unitCost: x.value / (x.qMilli / 1000),
        source: { type: 'receipt', id: doc.id, line: x.position },
        batch: { code: x.batchCode, expiresOn: x.expiresOn },
        createdBy: auth.user.id,
      });

    const priceChanges: { itemId: string; name: string; unit: string; previous: number; current: number; pct: number }[] = [];
    if (h.kind === 'receipt')
      for (const x of lines) {
        const current = Math.round((x.value / (x.qMilli / 1000)) * 100) / 100;
        const sp = lastPrices.find((p) => p.itemId === x.it.id);
        const previous =
          sp?.lastPrice != null ? Number(sp.lastPrice) / num(sp.unitFactor) : num(before.find((b) => b.itemId === x.it.id)?.avgCost);
        const ch = priceChange(previous, current);
        if (ch) priceChanges.push({ itemId: x.it.id, name: x.it.name, unit: x.it.baseUnit, previous: Math.round(previous * 100) / 100, current, pct: ch.pct });
      }
    if (h.supplierId && h.kind === 'receipt')
      for (const x of lines) {
        const factor = x.qMilli / 1000 / x.unitQty;
        await tx.supplierItem.upsert({
          where: { supplierId_itemId: { supplierId: h.supplierId, itemId: x.it.id } },
          create: {
            tenantId: auth.tenant.id,
            supplierId: h.supplierId,
            itemId: x.it.id,
            unitName: x.unitName,
            unitFactor: new Prisma.Decimal(factor.toFixed(3)),
            lastPrice: BigInt(x.unitPrice),
            lastPriceAt: new Date(),
          },
          update: {
            unitName: x.unitName,
            unitFactor: new Prisma.Decimal(factor.toFixed(3)),
            lastPrice: BigInt(x.unitPrice),
            lastPriceAt: new Date(),
          },
        });
      }
    const bill =
      h.payment === 'payable' && total > 0
        ? await this.payables.createBill(tx, auth, {
            supplierId: h.supplierId!,
            sourceType: 'receipt',
            sourceId: doc.id,
            reference: h.reference,
            total,
            dueOn: h.dueOn,
          })
        : null;

    await this.audit.log(tx, {
      tenantId: auth.tenant.id,
      actorUserId: auth.user.id,
      action: h.kind === 'opening' ? 'inventory.opening' : 'inventory.received',
      entityType: 'goods_receipt',
      entityId: doc.id,
      data: {
        locationId: h.locationId,
        lines: lines.length,
        total,
        supplier: h.supplierName,
        payment: h.payment,
        purchaseOrderId: h.purchaseOrderId,
        ...(priceChanges.some((c) => c.pct >= 5) ? { priceIncreases: priceChanges.filter((c) => c.pct >= 5) } : {}),
      },
      ip,
    });
    await tx.outboxEvent.create({
      data: {
        tenantId: auth.tenant.id,
        type: h.kind === 'opening' ? 'stock.opening' : 'stock.received',
        aggregateId: doc.id,
        payload: { locationId: h.locationId, total, payment: h.payment, purchaseOrderId: h.purchaseOrderId },
      },
    });
    return { id: doc.id, total, priceChanges, bill: bill ? { id: bill.id, number: bill.number, dueOn: bill.dueOn } : null };
  }

  async receipts(tx: Tx, auth: TenantAuth, locationId: string) {
    await this.location(tx, auth, locationId);
    const rows = await tx.goodsReceipt.findMany({
      where: { locationId },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: { lines: { orderBy: { position: 'asc' } } },
    });
    const items = await this.ledger.items(
      tx,
      rows.flatMap((r) => r.lines.map((l) => l.itemId)),
    );
    const users = await this.userNames(
      tx,
      rows.map((r) => r.createdBy),
    );
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      supplierName: r.supplierName,
      reference: r.reference,
      note: r.note,
      total: Number(r.total),
      createdAt: r.createdAt,
      createdBy: users.get(r.createdBy) ?? null,
      lines: r.lines.map((l) => ({
        item: items.get(l.itemId)?.name ?? '—',
        unit: items.get(l.itemId)?.baseUnit ?? '',
        unitName: l.unitName,
        unitQty: num(l.unitQty),
        qty: num(l.qty),
        unitCost: num(l.unitCost),
        value: Number(l.value),
        batchCode: l.batchCode,
        expiresOn: l.expiresOn ? ymd(l.expiresOn) : null,
      })),
    }));
  }

  // ================================================================ waste and corrections

  async waste(tx: Tx, auth: TenantAuth, body: WasteInput, ip?: string) {
    if (await tx.wasteRecord.findFirst({ where: { clientRef: body.clientRef }, select: { id: true } }))
      return { replayed: true };
    await this.location(tx, auth, body.locationId);
    const items = await this.loadItems(
      tx,
      body.lines.map((l) => l.itemId),
    );
    let total = 0;
    const lines = body.lines.map((l, i) => {
      const it = items.get(l.itemId)!;
      const q = enteredToMilli(l.qty, l.unit, it.baseUnit, it.units);
      if (q === null || q <= 0)
        throw badRequest('UNKNOWN_UNIT', `${it.name}: satuan "${l.unit}" tidak dikenal`, { lineIndex: i });
      return { l, it, q };
    });
    for (const x of lines.sort(byItem)) {
      const rec = await tx.wasteRecord.create({
        data: {
          tenantId: auth.tenant.id,
          locationId: body.locationId,
          itemId: x.it.id,
          qty: dec3(x.q),
          value: 0n,
          reason: x.l.reason,
          note: x.l.note ?? null,
          sourceType: 'manual',
          clientRef: body.clientRef,
          createdBy: auth.user.id,
        },
      });
      const mv = await this.ledger.move(tx, {
        tenantId: auth.tenant.id,
        locationId: body.locationId,
        item: x.it,
        kind: 'waste',
        qtyMilli: -x.q,
        source: { type: 'waste', id: rec.id },
        batchId: x.l.batchId ?? null,
        note: x.l.note ?? null,
        createdBy: auth.user.id,
      });
      await tx.wasteRecord.update({ where: { id: rec.id }, data: { value: BigInt(-mv.value) } });
      total += -mv.value;
    }
    await this.audit.log(tx, {
      tenantId: auth.tenant.id,
      actorUserId: auth.user.id,
      action: 'inventory.waste',
      entityType: 'stock_location',
      entityId: body.locationId,
      data: { lines: lines.length, value: total },
      ip,
    });
    await tx.outboxEvent.create({
      data: {
        tenantId: auth.tenant.id,
        type: 'stock.wasted',
        aggregateId: body.locationId,
        payload: { value: total, clientRef: body.clientRef },
      },
    });
    return { value: total };
  }

  async adjust(
    tx: Tx,
    auth: TenantAuth,
    body: { clientRef: string; locationId: string; itemId: string; delta: number; note: string },
    ip?: string,
  ) {
    const prior = await tx.stockMovement.findFirst({
      where: { sourceType: 'adjustment', sourceId: body.clientRef },
    });
    if (prior) return { replayed: true, qtyAfter: num(prior.qtyAfter) };
    await this.location(tx, auth, body.locationId);
    const it = (await this.loadItems(tx, [body.itemId])).get(body.itemId)!;
    const mv = await this.ledger.move(tx, {
      tenantId: auth.tenant.id,
      locationId: body.locationId,
      item: it,
      kind: 'adjustment',
      qtyMilli: Math.round(body.delta * 1000),
      source: { type: 'adjustment', id: body.clientRef },
      note: body.note,
      createdBy: auth.user.id,
    });
    await this.audit.log(tx, {
      tenantId: auth.tenant.id,
      actorUserId: auth.user.id,
      action: 'inventory.adjusted',
      entityType: 'inventory_item',
      entityId: body.itemId,
      data: { locationId: body.locationId, delta: body.delta, value: mv.value, note: body.note },
      ip,
    });
    await tx.outboxEvent.create({
      data: {
        tenantId: auth.tenant.id,
        type: 'stock.adjusted',
        aggregateId: body.itemId,
        payload: { locationId: body.locationId, value: mv.value },
      },
    });
    return { qtyAfter: mv.qtyAfterMilli / 1000, value: mv.value };
  }

  async wasteList(tx: Tx, auth: TenantAuth, f: { locationId: string; from?: string; to?: string }) {
    await this.location(tx, auth, f.locationId);
    const where: Prisma.WasteRecordWhereInput = {
      locationId: f.locationId,
      ...(f.from || f.to
        ? {
            createdAt: {
              ...(f.from ? { gte: new Date(f.from) } : {}),
              ...(f.to ? { lt: new Date(f.to) } : {}),
            },
          }
        : {}),
    };
    const rows = await tx.wasteRecord.findMany({ where, orderBy: { createdAt: 'desc' }, take: 200 });
    const items = await this.ledger.items(
      tx,
      rows.map((r) => r.itemId),
    );
    const users = await this.userNames(
      tx,
      rows.map((r) => r.createdBy).filter((x): x is string => !!x),
    );
    const orders = await tx.order.findMany({
      where: {
        id: { in: rows.filter((r) => r.sourceType === 'order' && r.sourceId).map((r) => r.sourceId!) },
      },
      select: { id: true, number: true },
    });
    const byReason = new Map<string, number>();
    for (const r of rows) byReason.set(r.reason, (byReason.get(r.reason) ?? 0) + Number(r.value));
    return {
      total: rows.reduce((a, r) => a + Number(r.value), 0),
      byReason: [...byReason.entries()]
        .map(([reason, value]) => ({ reason, label: WASTE_LABEL[reason] ?? reason, value }))
        .sort((a, b) => b.value - a.value),
      items: rows.map((r) => ({
        id: r.id,
        createdAt: r.createdAt,
        item: {
          id: r.itemId,
          name: items.get(r.itemId)?.name ?? '—',
          unit: items.get(r.itemId)?.baseUnit ?? '',
        },
        qty: num(r.qty),
        value: Number(r.value),
        reason: r.reason,
        reasonLabel: WASTE_LABEL[r.reason] ?? r.reason,
        note: r.note,
        source:
          r.sourceType === 'order'
            ? `Pesanan #${String(orders.find((o) => o.id === r.sourceId)?.number ?? 0).padStart(4, '0')}`
            : r.sourceType === 'transfer'
              ? 'Transfer'
              : null,
        createdBy: r.createdBy ? (users.get(r.createdBy) ?? null) : null,
      })),
    };
  }

  /** Items with their units, refusing archived or unknown ones. */
  async loadItems(tx: Tx, ids: string[]) {
    const rows = await tx.inventoryItem.findMany({
      where: { id: { in: [...new Set(ids)] } },
      include: { units: true },
    });
    const out = new Map<
      string,
      ItemInfo & { name: string; baseUnit: BaseUnit; units: { name: string; factor: number }[] }
    >();
    for (const r of rows)
      out.set(r.id, {
        id: r.id,
        name: r.name,
        baseUnit: r.baseUnit as BaseUnit,
        standardCost: num(r.standardCost),
        trackBatches: r.trackBatches,
        units: r.units.map((u) => ({ name: u.name, factor: num(u.factor) })),
      });
    for (const id of ids) {
      const r = rows.find((x) => x.id === id);
      if (!r) throw badRequest('UNKNOWN_ITEM', 'Bahan tidak ditemukan');
      if (r.status !== 'active') throw badRequest('ITEM_ARCHIVED', `${r.name} sudah diarsipkan`);
    }
    return out;
  }
}

export interface ResolvedReceiptLine {
  it: ItemInfo & { name: string; baseUnit: BaseUnit };
  position: number;
  qMilli: number;
  unitName: string;
  unitQty: number;
  /** per entered unit */
  unitPrice: number;
  value: number;
  batchCode: string | null;
  expiresOn: string | null;
  poLineId?: string | null;
}

export const WASTE_LABEL: Record<string, string> = {
  expired: 'Kedaluwarsa',
  damaged: 'Rusak',
  spilled: 'Tumpah',
  prep_error: 'Salah buat',
  returned: 'Pesanan direfund',
  voided: 'Pesanan batal setelah dibuat',
  transfer_loss: 'Hilang saat transfer',
  other: 'Lainnya',
};

const byItem = <T extends { it: { id: string } }>(a: T, b: T) =>
  a.it.id < b.it.id ? -1 : a.it.id > b.it.id ? 1 : 0;
