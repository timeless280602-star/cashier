import { Injectable } from '@nestjs/common';
import { type Tx } from '@tenant-os/db';
import { stockValue } from '@tenant-os/domain';
import type { TenantAuth } from '../../common/auth-context';
import { badRequest, conflict, notFound } from '../../common/errors';
import { AuditService } from '../audit/audit.service';
import { InventoryService, isUniqueViolation } from './inventory.service';
import { StockLedger, dec3, dec4, milli, num } from './ledger.service';

/**
 * Stock take. When a line is counted, the system quantity at that moment is kept next to it, so the
 * café can keep selling while staff count: the variance is counted − system-at-count-time, and sales
 * after that are already in the ledger. Posting turns variances into `count` movements.
 */
@Injectable()
export class CountsService {
  constructor(
    private readonly inv: InventoryService,
    private readonly ledger: StockLedger,
    private readonly audit: AuditService,
  ) {}

  async list(tx: Tx, auth: TenantAuth, locationId?: string) {
    const locs = await this.inv.locations(tx, auth, { includeArchived: true });
    const ids = locationId ? locs.filter((l) => l.id === locationId).map((l) => l.id) : locs.map((l) => l.id);
    const rows = await tx.stockCount.findMany({
      where: { locationId: { in: ids } },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: { lines: { select: { countedQty: true } } },
    });
    const users = await this.inv.userNames(
      tx,
      rows.flatMap((r) => [r.createdBy, r.postedBy].filter((x): x is string => !!x)),
    );
    return rows.map((c) => ({
      id: c.id,
      number: c.number,
      status: c.status,
      location: { id: c.locationId, name: locs.find((l) => l.id === c.locationId)?.name ?? '—' },
      note: c.note,
      lines: c.lines.length,
      counted: c.lines.filter((l) => l.countedQty !== null).length,
      varianceValue: c.varianceValue === null ? null : Number(c.varianceValue),
      createdBy: users.get(c.createdBy) ?? null,
      createdAt: c.createdAt,
      postedBy: c.postedBy ? (users.get(c.postedBy) ?? null) : null,
      postedAt: c.postedAt,
    }));
  }

  async get(tx: Tx, auth: TenantAuth, id: string) {
    const c = await tx.stockCount.findUnique({ where: { id }, include: { lines: true } });
    if (!c) throw notFound('Opname');
    const locs = await this.inv.locations(tx, auth, { includeArchived: true });
    const loc = locs.find((l) => l.id === c.locationId);
    if (!loc) throw notFound('Opname');
    const items = await tx.inventoryItem.findMany({
      where: { id: { in: c.lines.map((l) => l.itemId) } },
      include: { units: true },
    });
    const bal = await tx.stockBalance.findMany({
      where: { locationId: c.locationId, itemId: { in: c.lines.map((l) => l.itemId) } },
    });
    const users = await this.inv.userNames(
      tx,
      [c.createdBy, c.postedBy, ...c.lines.map((l) => l.countedBy)].filter((x): x is string => !!x),
    );
    const lines = c.lines
      .map((l) => {
        const it = items.find((i) => i.id === l.itemId)!;
        const b = bal.find((x) => x.itemId === l.itemId);
        const cost =
          l.unitCost !== null
            ? num(l.unitCost)
            : num(b?.avgCost) > 0
              ? num(b?.avgCost)
              : num(it.standardCost);
        const variance =
          l.countedQty !== null && l.expectedQty !== null ? milli(l.countedQty) - milli(l.expectedQty) : null;
        return {
          itemId: l.itemId,
          name: it.name,
          sku: it.sku,
          kind: it.kind,
          unit: it.baseUnit,
          units: it.units.map((u) => ({ name: u.name, factor: num(u.factor) })),
          systemQty: c.status === 'open' ? num(b?.qty) : null,
          expectedQty: l.expectedQty === null ? null : num(l.expectedQty),
          countedQty: l.countedQty === null ? null : num(l.countedQty),
          variance: variance === null ? null : variance / 1000,
          varianceValue: variance === null ? null : stockValue(variance, cost),
          unitCost: cost,
          countedBy: l.countedBy ? (users.get(l.countedBy) ?? null) : null,
          countedAt: l.countedAt,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'id'));
    return {
      id: c.id,
      number: c.number,
      status: c.status,
      location: { id: loc.id, name: loc.name },
      note: c.note,
      createdBy: users.get(c.createdBy) ?? null,
      createdAt: c.createdAt,
      postedBy: c.postedBy ? (users.get(c.postedBy) ?? null) : null,
      postedAt: c.postedAt,
      varianceValue:
        c.varianceValue === null
          ? lines.reduce((a, l) => a + (l.varianceValue ?? 0), 0)
          : Number(c.varianceValue),
      lines,
    };
  }

  async create(
    tx: Tx,
    auth: TenantAuth,
    body: { locationId: string; note?: string | null; itemIds?: string[] },
    ip?: string,
  ) {
    await this.inv.location(tx, auth, body.locationId);
    const items = body.itemIds
      ? await this.inv.loadItems(tx, body.itemIds).then((m) => [...m.keys()])
      : (await tx.inventoryItem.findMany({ where: { status: 'active' }, select: { id: true } })).map(
          (i) => i.id,
        );
    if (!items.length) throw badRequest('NO_ITEMS', 'Belum ada bahan untuk dihitung');
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'count-no:' + auth.tenant.id}))`;
    const [{ next }] = await tx.$queryRaw<
      { next: number }[]
    >`SELECT COALESCE(MAX(number), 0)::int + 1 AS next FROM stock_counts`;
    try {
      const c = await tx.stockCount.create({
        data: {
          tenantId: auth.tenant.id,
          number: next!,
          locationId: body.locationId,
          note: body.note ?? null,
          createdBy: auth.user.id,
          lines: { create: items.map((itemId) => ({ itemId })) },
        },
      });
      await this.audit.log(tx, {
        tenantId: auth.tenant.id,
        actorUserId: auth.user.id,
        action: 'inventory.count_started',
        entityType: 'stock_count',
        entityId: c.id,
        data: { number: c.number, locationId: body.locationId, items: items.length },
        ip,
      });
      return this.get(tx, auth, c.id);
    } catch (e) {
      if (isUniqueViolation(e))
        throw conflict('COUNT_OPEN', 'Masih ada opname yang belum selesai di lokasi ini');
      throw e;
    }
  }

  private async lockOpen(tx: Tx, auth: TenantAuth, id: string) {
    await tx.$queryRaw`SELECT id FROM stock_counts WHERE id = ${id}::uuid FOR UPDATE`;
    const c = await tx.stockCount.findUnique({ where: { id }, include: { lines: true } });
    if (!c) throw notFound('Opname');
    await this.inv.location(tx, auth, c.locationId);
    return c;
  }

  /** Records counted quantities; the system quantity is captured now, per line. */
  async enter(tx: Tx, auth: TenantAuth, id: string, lines: { itemId: string; countedQty: number | null }[]) {
    const c = await this.lockOpen(tx, auth, id);
    if (c.status !== 'open') throw conflict('COUNT_CLOSED', 'Opname ini sudah ditutup');
    const bal = await tx.stockBalance.findMany({
      where: { locationId: c.locationId, itemId: { in: lines.map((l) => l.itemId) } },
    });
    const now = new Date();
    for (const l of lines) {
      const line = c.lines.find((x) => x.itemId === l.itemId);
      if (!line) throw badRequest('NOT_IN_COUNT', 'Bahan ini tidak ada di daftar opname');
      await tx.stockCountLine.update({
        where: { id: line.id },
        data:
          l.countedQty === null
            ? { countedQty: null, expectedQty: null, countedBy: null, countedAt: null }
            : {
                countedQty: dec3(Math.round(l.countedQty * 1000)),
                expectedQty: dec3(milli(bal.find((b) => b.itemId === l.itemId)?.qty)),
                countedBy: auth.user.id,
                countedAt: now,
              },
      });
    }
    return this.get(tx, auth, id);
  }

  async post(tx: Tx, auth: TenantAuth, id: string, ip?: string) {
    const c = await this.lockOpen(tx, auth, id);
    if (c.status === 'posted') return this.get(tx, auth, id);
    if (c.status !== 'open') throw conflict('COUNT_CLOSED', 'Opname ini sudah dibatalkan');
    const counted = c.lines.filter((l) => l.countedQty !== null && l.expectedQty !== null);
    if (!counted.length) throw badRequest('NOTHING_COUNTED', 'Isi minimal satu hasil hitung');
    const items = await this.ledger.items(
      tx,
      counted.map((l) => l.itemId),
    );
    let total = 0;
    for (const l of [...counted].sort((a, b) => (a.itemId < b.itemId ? -1 : 1))) {
      const variance = milli(l.countedQty) - milli(l.expectedQty);
      const it = items.get(l.itemId)!;
      if (variance === 0) {
        const b = await tx.stockBalance.findUnique({
          where: { locationId_itemId: { locationId: c.locationId, itemId: l.itemId } },
        });
        await tx.stockCountLine.update({
          where: { id: l.id },
          data: { unitCost: dec4(num(b?.avgCost) > 0 ? num(b?.avgCost) : it.standardCost) },
        });
        continue;
      }
      const mv = await this.ledger.move(tx, {
        tenantId: auth.tenant.id,
        locationId: c.locationId,
        item: it,
        kind: 'count',
        qtyMilli: variance,
        source: { type: 'count', id: c.id },
        note: `Opname #${c.number}`,
        createdBy: auth.user.id,
      });
      await tx.stockCountLine.update({ where: { id: l.id }, data: { unitCost: dec4(mv.unitCost) } });
      total += mv.value;
    }
    await tx.stockCount.update({
      where: { id },
      data: { status: 'posted', postedBy: auth.user.id, postedAt: new Date(), varianceValue: BigInt(total) },
    });
    await this.audit.log(tx, {
      tenantId: auth.tenant.id,
      actorUserId: auth.user.id,
      action: 'inventory.count_posted',
      entityType: 'stock_count',
      entityId: id,
      data: { number: c.number, lines: counted.length, varianceValue: total },
      ip,
    });
    await tx.outboxEvent.create({
      data: {
        tenantId: auth.tenant.id,
        type: 'stock.counted',
        aggregateId: id,
        payload: { locationId: c.locationId, varianceValue: total },
      },
    });
    return this.get(tx, auth, id);
  }

  async cancel(tx: Tx, auth: TenantAuth, id: string, ip?: string) {
    const c = await this.lockOpen(tx, auth, id);
    if (c.status === 'cancelled') return this.get(tx, auth, id);
    if (c.status !== 'open')
      throw conflict('COUNT_CLOSED', 'Opname yang sudah diposting tidak bisa dibatalkan');
    await tx.stockCount.update({ where: { id }, data: { status: 'cancelled' } });
    await this.audit.log(tx, {
      tenantId: auth.tenant.id,
      actorUserId: auth.user.id,
      action: 'inventory.count_cancelled',
      entityType: 'stock_count',
      entityId: id,
      ip,
    });
    return this.get(tx, auth, id);
  }
}
