import { Injectable } from '@nestjs/common';
import type { Prisma, Tx } from '@tenant-os/db';
import { canMoveItem, deriveFulfillment, routeStation, type ItemStatus } from '@tenant-os/domain';
import type { TenantAuth } from '../../common/auth-context';
import { conflict, forbidden, notFound } from '../../common/errors';
import { DbService } from '../../infra/db.service';
import { RealtimeService } from '../../infra/realtime.service';
import { AuditService } from '../audit/audit.service';
import { StockLedger } from '../inventory/ledger.service';
import { requireOutlet } from './outlet';

const KDS_WINDOW_MS = 12 * 3_600_000;

const ctx = (a: TenantAuth) => ({ tenantId: a.tenant.id, userId: a.user.id });

/**
 * Kitchen display: routes items to stations when an order reaches the kitchen, lets stations bump
 * items, and keeps the order's fulfillment status derived from its items (Ready = every live item ready).
 */
@Injectable()
export class KitchenService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly rt: RealtimeService,
    private readonly ledger: StockLedger,
  ) {}

  /** Outlets that take stock when food is made: the items that just left the queue take their ingredients. */
  private async consumeStarted(tx: Tx, auth: TenantAuth, o: { id: string; pricing: unknown }, itemIds: string[]) {
    if (!itemIds.length || (o.pricing as { stockTrigger?: string } | null)?.stockTrigger !== 'on_prepare') return;
    await this.ledger.consumeOrder(tx, { tenantId: auth.tenant.id, orderId: o.id, itemIds, userId: auth.user.id });
  }

  /** Assigns each item of an order to a station (category route → default station → none). */
  async route(tx: Tx, orderId: string) {
    const o = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { outletId: true, items: { select: { id: true, productId: true } } } });
    const stations = await tx.station.findMany({ where: { outletId: o.outletId, status: 'active' }, include: { routes: true } });
    const routes = new Map<string, string>();
    for (const s of stations) for (const r of s.routes) routes.set(r.categoryId, s.id);
    const def = stations.find((s) => s.isDefault)?.id ?? null;
    const cats = new Map(
      (await tx.product.findMany({ where: { id: { in: [...new Set(o.items.map((i) => i.productId))] } }, select: { id: true, categoryId: true } })).map((p) => [p.id, p.categoryId]),
    );
    const byStation = new Map<string | null, string[]>();
    for (const i of o.items) {
      const st = routeStation({ categoryId: cats.get(i.productId) ?? null }, routes, def);
      byStation.set(st, [...(byStation.get(st) ?? []), i.id]);
    }
    for (const [stationId, ids] of byStation) await tx.orderItem.updateMany({ where: { id: { in: ids } }, data: { stationId } });
  }

  /** Recomputes the order's fulfillment from its items (never touches completed/cancelled orders). */
  async syncFulfillment(tx: Tx, orderId: string) {
    const o = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { fulfillmentStatus: true, items: { select: { status: true } } } });
    if (o.fulfillmentStatus === 'completed' || o.fulfillmentStatus === 'cancelled') return o.fulfillmentStatus;
    const next = deriveFulfillment(o.items.map((i) => i.status as ItemStatus));
    if (next !== o.fulfillmentStatus) await tx.order.update({ where: { id: orderId }, data: { fulfillmentStatus: next } });
    return next;
  }

  private assertStationScope(auth: TenantAuth, stationId: string | null) {
    // a KDS screen bound to a station may only bump that station's items
    if (auth.device?.type === 'kds' && auth.device.stationId && stationId !== auth.device.stationId) throw forbidden('Item ini milik stasiun lain');
  }

  async bumpItem(auth: TenantAuth, itemId: string, to: 'preparing' | 'ready') {
    const out = await this.db.tenant(ctx(auth), async (tx) => {
      const found = await tx.orderItem.findUnique({ where: { id: itemId }, select: { orderId: true } });
      if (!found) throw notFound('Item');
      const o = await this.lockOrder(tx, auth, found.orderId);
      const item = await tx.orderItem.findUniqueOrThrow({ where: { id: itemId } });
      this.assertStationScope(auth, item.stationId);
      if (item.status === to) return { orderId: o.id, outletId: o.outletId, fulfillment: o.fulfillmentStatus };
      if (!canMoveItem(item.status as ItemStatus, to)) throw conflict('INVALID_TRANSITION', 'Item tidak bisa dipindah ke tahap itu');
      const now = new Date();
      await tx.orderItem.update({
        where: { id: itemId },
        data: { status: to, startedAt: item.startedAt ?? now, readyAt: to === 'ready' ? now : null },
      });
      await this.consumeStarted(tx, auth, o, [itemId]);
      const fulfillment = await this.syncFulfillment(tx, o.id);
      await this.afterChange(tx, auth, o, fulfillment, { itemId, to });
      return { orderId: o.id, outletId: o.outletId, fulfillment };
    });
    this.rt.emit(auth.tenant.id, out.outletId, 'kds', { orderId: out.orderId });
    this.rt.emit(auth.tenant.id, out.outletId, 'orders', { orderId: out.orderId });
    return out;
  }

  /** Bump every item of a ticket at one station (or the whole order when stationId is omitted). */
  async bumpTicket(auth: TenantAuth, orderId: string, to: 'preparing' | 'ready', stationId: string | null | undefined) {
    const out = await this.db.tenant(ctx(auth), async (tx) => {
      const o = await this.lockOrder(tx, auth, orderId);
      const scope = auth.device?.type === 'kds' && auth.device.stationId ? auth.device.stationId : stationId;
      const where: Prisma.OrderItemWhereInput = { orderId, status: { not: 'cancelled' }, ...(scope !== undefined ? { stationId: scope } : {}) };
      const items = await tx.orderItem.findMany({ where });
      if (!items.length) throw notFound('Tiket');
      const now = new Date();
      const moved: string[] = [];
      for (const i of items) {
        if (i.status === to || !canMoveItem(i.status as ItemStatus, to)) continue;
        await tx.orderItem.update({ where: { id: i.id }, data: { status: to, startedAt: i.startedAt ?? now, readyAt: to === 'ready' ? now : null } });
        moved.push(i.id);
      }
      await this.consumeStarted(tx, auth, o, moved);
      const fulfillment = await this.syncFulfillment(tx, orderId);
      await this.afterChange(tx, auth, o, fulfillment, { stationId: scope ?? null, to });
      return { orderId, outletId: o.outletId, fulfillment };
    });
    this.rt.emit(auth.tenant.id, out.outletId, 'kds', { orderId });
    this.rt.emit(auth.tenant.id, out.outletId, 'orders', { orderId });
    return out;
  }

  /**
   * Open tickets of an outlet, optionally for one station, oldest first; plus the last few ready ones
   * for recall. Tickets older than 12 hours are left out: nobody is cooking them any more, and an
   * order nobody marked completed must not clog every screen the next day.
   */
  async tickets(auth: TenantAuth, outletId: string, stationId: string | null | undefined) {
    return this.db.tenant(ctx(auth), async (tx) => {
      await requireOutlet(tx, outletId);
      const itemWhere: Prisma.OrderItemWhereInput = stationId ? { stationId } : {};
      const orders = await tx.order.findMany({
        where: { outletId, sentToKitchenAt: { gte: new Date(Date.now() - KDS_WINDOW_MS) }, fulfillmentStatus: { in: ['pending', 'preparing', 'ready'] }, items: { some: { ...itemWhere, status: { not: 'cancelled' } } } },
        orderBy: { sentToKitchenAt: 'asc' },
        take: 120,
        include: { items: { where: itemWhere, orderBy: { position: 'asc' } } },
      });
      const stations = await tx.station.findMany({ where: { outletId, status: 'active' }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], select: { id: true, name: true, kind: true, isDefault: true } });
      const tickets = orders.map((o) => ({
        orderId: o.id,
        number: o.number,
        code: o.code,
        type: o.type,
        tableLabel: o.tableLabel,
        customerName: o.customerName,
        note: o.note,
        sentAt: o.sentToKitchenAt,
        fulfillmentStatus: o.fulfillmentStatus,
        paymentStatus: o.paymentStatus,
        items: o.items
          .filter((i) => i.status !== 'cancelled')
          .map((i) => ({ id: i.id, name: i.name, qty: i.qty, modifiers: i.modifiers, note: i.note, status: i.status, stationId: i.stationId, startedAt: i.startedAt, readyAt: i.readyAt })),
      }));
      // a station's ticket is "done" when its own items are ready; keep those apart for recall
      const done = (t: (typeof tickets)[number]) => t.items.every((i) => i.status === 'ready');
      return {
        stations,
        active: tickets.filter((t) => !done(t)),
        recall: tickets.filter(done).sort((a, b) => +new Date(b.sentAt!) - +new Date(a.sentAt!)).slice(0, 12),
      };
    });
  }

  private async lockOrder(tx: Tx, auth: TenantAuth, id: string) {
    await tx.$queryRaw`SELECT id FROM orders WHERE id = ${id}::uuid FOR UPDATE`;
    const o = await tx.order.findUnique({ where: { id } });
    const inScope = o && (auth.device ? auth.device.outletId === o.outletId : auth.tenant.allOutlets || auth.tenant.outletIds.includes(o.outletId));
    if (!o || !inScope) throw notFound('Pesanan');
    if (!o.sentToKitchenAt) throw conflict('NOT_SENT_TO_KITCHEN', 'Pesanan belum masuk antrean dapur');
    if (o.fulfillmentStatus === 'completed' || o.fulfillmentStatus === 'cancelled') throw conflict('ORDER_CLOSED', 'Pesanan sudah selesai atau dibatalkan');
    return o;
  }

  private async afterChange(tx: Tx, auth: TenantAuth, o: { id: string; fulfillmentStatus: string }, fulfillment: string, data: Prisma.InputJsonObject) {
    await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, deviceId: auth.device?.id, action: 'kds.bump', entityType: 'order', entityId: o.id, data });
    if (fulfillment !== o.fulfillmentStatus)
      await tx.outboxEvent.create({ data: { tenantId: auth.tenant.id, type: 'order.fulfillment_changed', aggregateId: o.id, payload: { from: o.fulfillmentStatus, to: fulfillment } } });
  }
}
