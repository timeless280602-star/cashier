import { Injectable } from '@nestjs/common';
import { Prisma, type Tx } from '@tenant-os/db';
import { fefo, stockValue, toMilli } from '@tenant-os/domain';

/** numeric(18,3) ⇄ integer milli-units. */
export const dec3 = (milli: number) => new Prisma.Decimal((milli / 1000).toFixed(3));
export const dec4 = (n: number) => new Prisma.Decimal(n.toFixed(4));
export const milli = (d: Prisma.Decimal | string | number | null | undefined) =>
  d === null || d === undefined ? 0 : Math.round(Number(d.toString()) * 1000);
export const num = (d: Prisma.Decimal | string | number | null | undefined) =>
  d === null || d === undefined ? 0 : Number(d.toString());
const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

export type MoveKind =
  | 'opening'
  | 'receipt'
  | 'sale'
  | 'waste'
  | 'transfer_out'
  | 'transfer_in'
  | 'count'
  | 'adjustment'
  | 'purchase_return';
const INFLOW_SETS_COST: MoveKind[] = ['opening', 'receipt', 'transfer_in'];

export interface ItemInfo {
  id: string;
  standardCost: number;
  trackBatches: boolean;
}

export interface MoveInput {
  tenantId: string;
  locationId: string;
  item: ItemInfo;
  kind: MoveKind;
  /** signed milli base units */
  qtyMilli: number;
  /** inflows that bring their own cost (receipt, opening, transfer in): cost per base unit */
  unitCost?: number;
  source: { type: string; id: string; line?: number };
  /** inflow: the lot being received; omitted for a tracked item = an unnamed lot */
  batch?: { code?: string | null; expiresOn?: string | null } | null;
  /** inflow from a transfer: recreate the source lots at the destination */
  batchSplit?: { code: string; expiresOn: string | null; qtyMilli: number }[];
  /** outflow: take from this lot first (e.g. throwing away an expired lot) */
  batchId?: string | null;
  note?: string | null;
  createdBy?: string | null;
}

export interface MoveResult {
  qtyAfterMilli: number;
  unitCost: number;
  value: number;
  negative: boolean;
  batches: { batchId: string; code: string; expiresOn: string | null; qtyMilli: number }[];
}

/**
 * The only code that changes stock. Each call takes the balance row lock (INSERT .. ON CONFLICT DO UPDATE),
 * so concurrent sales of the same ingredient queue on one row and the ledger stays exact. Callers that
 * move several items in one transaction sort them by item id first so two transactions never wait on
 * each other in opposite order.
 */
@Injectable()
export class StockLedger {
  async items(tx: Tx, ids: string[]): Promise<Map<string, ItemInfo & { name: string; baseUnit: string }>> {
    if (!ids.length) return new Map();
    const rows = await tx.inventoryItem.findMany({
      where: { id: { in: [...new Set(ids)] } },
      select: { id: true, name: true, baseUnit: true, standardCost: true, trackBatches: true },
    });
    return new Map(
      rows.map((r) => [
        r.id,
        {
          id: r.id,
          name: r.name,
          baseUnit: r.baseUnit,
          standardCost: num(r.standardCost),
          trackBatches: r.trackBatches,
        },
      ]),
    );
  }

  /** The stock location of an outlet (created with the outlet; recreated here if an old outlet lacks one). */
  async outletLocation(tx: Tx, tenantId: string, outletId: string): Promise<string> {
    const found = await tx.stockLocation.findUnique({ where: { outletId }, select: { id: true } });
    if (found) return found.id;
    const o = await tx.outlet.findUniqueOrThrow({ where: { id: outletId }, select: { name: true } });
    const [row] = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO stock_locations (tenant_id, outlet_id, name, kind, updated_at) VALUES (${tenantId}::uuid, ${outletId}::uuid, ${o.name}, 'outlet', now())
      ON CONFLICT (outlet_id) DO UPDATE SET updated_at = stock_locations.updated_at RETURNING id`;
    return row!.id;
  }

  async move(tx: Tx, m: MoveInput): Promise<MoveResult> {
    if (m.qtyMilli === 0) throw new Error('zero stock movement');
    const q = dec3(m.qtyMilli);
    const setsCost = m.qtyMilli > 0 && INFLOW_SETS_COST.includes(m.kind);
    const inCost = setsCost ? round4(m.unitCost ?? 0) : 0;

    const [bal] = setsCost
      ? await tx.$queryRaw<{ qty: Prisma.Decimal; avg_cost: Prisma.Decimal }[]>`
          INSERT INTO stock_balances (tenant_id, location_id, item_id, qty, avg_cost, updated_at)
          VALUES (${m.tenantId}::uuid, ${m.locationId}::uuid, ${m.item.id}::uuid, ${q}, ${dec4(inCost)}, now())
          ON CONFLICT (location_id, item_id) DO UPDATE SET
            avg_cost = CASE WHEN GREATEST(stock_balances.qty, 0) + EXCLUDED.qty > 0
              THEN (GREATEST(stock_balances.qty, 0) * stock_balances.avg_cost + EXCLUDED.qty * EXCLUDED.avg_cost) / (GREATEST(stock_balances.qty, 0) + EXCLUDED.qty)
              ELSE EXCLUDED.avg_cost END,
            qty = stock_balances.qty + EXCLUDED.qty,
            updated_at = now()
          RETURNING qty, avg_cost`
      : await tx.$queryRaw<{ qty: Prisma.Decimal; avg_cost: Prisma.Decimal }[]>`
          INSERT INTO stock_balances (tenant_id, location_id, item_id, qty, avg_cost, updated_at)
          VALUES (${m.tenantId}::uuid, ${m.locationId}::uuid, ${m.item.id}::uuid, ${q}, 0, now())
          ON CONFLICT (location_id, item_id) DO UPDATE SET qty = stock_balances.qty + EXCLUDED.qty, updated_at = now()
          RETURNING qty, avg_cost`;
    const after = milli(bal!.qty);
    const avg = num(bal!.avg_cost);
    // inflows carry their own cost; everything else moves at the average (or the planning cost before any receipt)
    const unitCost = setsCost ? inCost : avg > 0 ? avg : m.item.standardCost;
    const value = stockValue(m.qtyMilli, unitCost);

    const batches =
      m.item.trackBatches || m.batch?.code || m.batch?.expiresOn || m.batchSplit?.length
        ? await this.moveBatches(tx, m, unitCost)
        : [];

    await tx.stockMovement.create({
      data: {
        tenantId: m.tenantId,
        locationId: m.locationId,
        itemId: m.item.id,
        kind: m.kind,
        qty: q,
        unitCost: dec4(unitCost),
        value: BigInt(value),
        qtyAfter: dec3(after),
        sourceType: m.source.type,
        sourceId: m.source.id,
        sourceLine: m.source.line ?? 0,
        batches: batches.length
          ? (batches.map((b) => ({
              batchId: b.batchId,
              code: b.code,
              expiresOn: b.expiresOn,
              qty: b.qtyMilli / 1000,
            })) as Prisma.InputJsonValue)
          : Prisma.DbNull,
        note: m.note ?? null,
        negative: m.qtyMilli < 0 && after < 0,
        createdBy: m.createdBy ?? null,
      },
    });
    return { qtyAfterMilli: after, unitCost, value, negative: m.qtyMilli < 0 && after < 0, batches };
  }

  /** Lot bookkeeping. Runs after the balance upsert, so the balance row lock already serialises it. */
  private async moveBatches(tx: Tx, m: MoveInput, unitCost: number): Promise<MoveResult['batches']> {
    if (m.qtyMilli > 0) {
      const parts = m.batchSplit?.length
        ? m.batchSplit
        : [
            {
              code: m.batch?.code || autoCode(m.kind),
              expiresOn: m.batch?.expiresOn ?? null,
              qtyMilli: m.qtyMilli,
            },
          ];
      const out: MoveResult['batches'] = [];
      for (const p of parts) {
        if (p.qtyMilli <= 0) continue;
        const b = await tx.stockBatch.create({
          data: {
            tenantId: m.tenantId,
            locationId: m.locationId,
            itemId: m.item.id,
            code: p.code,
            expiresOn: p.expiresOn ? new Date(`${p.expiresOn}T00:00:00Z`) : null,
            qtyReceived: dec3(p.qtyMilli),
            qtyRemaining: dec3(p.qtyMilli),
            unitCost: dec4(unitCost),
            sourceType: m.source.type,
            sourceId: m.source.id,
          },
        });
        out.push({ batchId: b.id, code: b.code, expiresOn: p.expiresOn, qtyMilli: p.qtyMilli });
      }
      return out;
    }
    const open = await tx.stockBatch.findMany({
      where: { locationId: m.locationId, itemId: m.item.id, qtyRemaining: { gt: 0 } },
      select: { id: true, code: true, expiresOn: true, qtyRemaining: true, receivedAt: true },
    });
    const defs = open.map((b) => ({
      id: b.id,
      remainingMilli: milli(b.qtyRemaining),
      expiresOn: b.expiresOn ? ymd(b.expiresOn) : null,
      receivedAt: b.receivedAt.toISOString(),
    }));
    let need = -m.qtyMilli;
    const picks: { batchId: string; qtyMilli: number }[] = [];
    const first = m.batchId ? defs.find((d) => d.id === m.batchId) : undefined;
    if (first) {
      const take = Math.min(first.remainingMilli, need);
      if (take > 0) picks.push({ batchId: first.id, qtyMilli: take });
      need -= take;
    }
    if (need > 0)
      picks.push(
        ...fefo(
          defs.filter((d) => d.id !== first?.id),
          need,
        ).picks,
      );
    const out: MoveResult['batches'] = [];
    for (const p of picks) {
      await tx.$executeRaw`UPDATE stock_batches SET qty_remaining = qty_remaining - ${dec3(p.qtyMilli)} WHERE id = ${p.batchId}::uuid`;
      const b = open.find((x) => x.id === p.batchId)!;
      out.push({
        batchId: b.id,
        code: b.code,
        expiresOn: b.expiresOn ? ymd(b.expiresOn) : null,
        qtyMilli: p.qtyMilli,
      });
    }
    return out;
  }

  // ================================================================ sales

  /**
   * Takes the ingredients of an order's items out of the outlet's stock, at most once per item, from the
   * recipe copied onto the item when it was ordered. `itemIds` limits it to items that just started.
   * Returns the cost of goods taken.
   */
  async consumeOrder(
    tx: Tx,
    input: { tenantId: string; orderId: string; itemIds?: string[]; userId?: string | null },
  ): Promise<number> {
    const items = await tx.orderItem.findMany({
      where: {
        orderId: input.orderId,
        consumedAt: null,
        status: { not: 'cancelled' },
        recipe: { not: Prisma.AnyNull },
        ...(input.itemIds ? { id: { in: input.itemIds } } : {}),
      },
      select: { id: true, qty: true, recipe: true },
    });
    if (!items.length) return 0;
    const order = await tx.order.findUniqueOrThrow({
      where: { id: input.orderId },
      select: { outletId: true, number: true },
    });
    const locationId = await this.outletLocation(tx, input.tenantId, order.outletId);

    const moves: { orderItemId: string; itemId: string; qtyMilli: number }[] = [];
    for (const i of items) {
      for (const r of (i.recipe as { itemId: string; qty: number }[] | null) ?? []) {
        const q = toMilli(r.qty) * i.qty;
        if (q > 0) moves.push({ orderItemId: i.id, itemId: r.itemId, qtyMilli: q });
      }
    }
    moves.sort((a, b) =>
      a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : a.orderItemId < b.orderItemId ? -1 : 1,
    );
    const info = await this.items(
      tx,
      moves.map((x) => x.itemId),
    );
    const costByItem = new Map<string, number>();
    for (const mv of moves) {
      const it = info.get(mv.itemId);
      if (!it) continue; // the ingredient row is gone: nothing to take
      const r = await this.move(tx, {
        tenantId: input.tenantId,
        locationId,
        item: it,
        kind: 'sale',
        qtyMilli: -mv.qtyMilli,
        source: { type: 'order_item', id: mv.orderItemId },
        note: `#${String(order.number).padStart(4, '0')}`,
        createdBy: input.userId ?? null,
      });
      costByItem.set(mv.orderItemId, (costByItem.get(mv.orderItemId) ?? 0) - r.value);
    }
    const now = new Date();
    let total = 0;
    for (const i of items) {
      const c = costByItem.get(i.id) ?? 0;
      total += c;
      await tx.orderItem.update({ where: { id: i.id }, data: { consumedAt: now, cost: BigInt(c) } });
    }
    await tx.outboxEvent.create({
      data: {
        tenantId: input.tenantId,
        type: 'stock.consumed',
        aggregateId: input.orderId,
        payload: { locationId, cost: total, items: items.length },
      },
    });
    return total;
  }

  /**
   * Ingredients of an order that was already made do not come back when it is refunded or cancelled:
   * they are written off as waste (records only; the stock left with the sale). `share` is the part
   * of the order this covers, e.g. a partial refund.
   */
  async wasteFromOrder(
    tx: Tx,
    input: {
      tenantId: string;
      orderId: string;
      reason: 'returned' | 'voided';
      share: { num: number; den: number };
      userId?: string | null;
      note?: string;
    },
  ) {
    if (input.share.num <= 0 || input.share.den <= 0) return 0;
    const itemIds = (
      await tx.orderItem.findMany({
        where: { orderId: input.orderId, consumedAt: { not: null } },
        select: { id: true },
      })
    ).map((i) => i.id);
    if (!itemIds.length) return 0;
    const moves = await tx.stockMovement.findMany({
      where: { sourceType: 'order_item', sourceId: { in: itemIds }, kind: 'sale' },
      orderBy: { id: 'asc' },
    });
    const f = Math.min(input.share.num / input.share.den, 1);
    let total = 0;
    for (const mv of moves) {
      const q = Math.round(-milli(mv.qty) * f);
      const v = Math.round(-Number(mv.value) * f);
      if (q <= 0) continue;
      total += v;
      await tx.wasteRecord.create({
        data: {
          tenantId: input.tenantId,
          locationId: mv.locationId,
          itemId: mv.itemId,
          qty: dec3(q),
          value: BigInt(Math.max(v, 0)),
          reason: input.reason,
          note: input.note ?? null,
          sourceType: 'order',
          sourceId: input.orderId,
          createdBy: input.userId ?? null,
        },
      });
    }
    return total;
  }
}

export const ymd = (d: Date) => d.toISOString().slice(0, 10);
const autoCode = (kind: MoveKind) => {
  const d = new Date();
  const p = kind === 'count' ? 'OPN' : kind === 'adjustment' ? 'KRK' : kind === 'opening' ? 'AWL' : 'TRM';
  return `${p}-${d.getUTCFullYear().toString().slice(2)}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
};
