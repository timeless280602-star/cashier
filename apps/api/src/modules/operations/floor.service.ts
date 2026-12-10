import { Injectable } from '@nestjs/common';
import type { Tx } from '@tenant-os/db';
import type { TenantAuth } from '../../common/auth-context';
import { canAccessOutlet } from '../../common/auth-context';
import { badRequest, conflict, forbidden, notFound } from '../../common/errors';
import { toNum } from '../../common/money';
import { DbService } from '../../infra/db.service';
import { RealtimeService } from '../../infra/realtime.service';
import { AuditService } from '../audit/audit.service';
import { isUniqueViolation, SalesService } from '../sales/sales.service';
import { requireOutlet } from './outlet';

const ctx = (a: TenantAuth) => ({ tenantId: a.tenant.id, userId: a.user.id });
const SETTLED = ['paid', 'partially_refunded', 'refunded'];

/**
 * Tables and table sessions. Opening a table inserts a session; a partial unique index allows only
 * one open session per table, so when two devices open the same table at once exactly one wins and
 * the other gets TABLE_OCCUPIED.
 */
@Injectable()
export class FloorService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly rt: RealtimeService,
    private readonly sales: SalesService,
  ) {}

  assertOutlet(auth: TenantAuth, outletId: string) {
    if (!canAccessOutlet(auth, outletId)) throw forbidden('Outlet di luar akses Anda');
  }

  /** Areas, tables, open sessions with their bill, and today's upcoming reservations per table. */
  async floor(auth: TenantAuth, outletId: string) {
    this.assertOutlet(auth, outletId);
    return this.db.tenant(ctx(auth), async (tx) => {
      await requireOutlet(tx, outletId);
      const now = new Date();
      const [areas, sessions, soon, waiting] = await Promise.all([
        tx.diningArea.findMany({ where: { outletId }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], include: { tables: { where: { status: 'active' }, orderBy: { label: 'asc' } } } }),
        tx.tableSession.findMany({ where: { outletId, closedAt: null } }),
        tx.reservation.findMany({
          where: { outletId, status: 'booked', tableId: { not: null }, startsAt: { gte: new Date(Date.now() - 30 * 60_000), lte: new Date(Date.now() + 3 * 3_600_000) } },
          orderBy: { startsAt: 'asc' },
        }),
        // guests at the table who ordered by QR and still have to pay at the counter
        tx.order.groupBy({
          by: ['tableId'],
          where: { outletId, channel: 'self_order', paymentStatus: 'unpaid', cancelledAt: null, tableId: { not: null }, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
          _count: { _all: true },
        }),
      ]);
      const qr = new Map(waiting.map((w) => [w.tableId, w._count._all]));
      const orders = sessions.length
        ? await tx.order.findMany({
            where: { tableSessionId: { in: sessions.map((s) => s.id) }, fulfillmentStatus: { not: 'cancelled' } },
            select: { tableSessionId: true, total: true, paidTotal: true, paymentStatus: true, fulfillmentStatus: true },
          })
        : [];
      const bySession = new Map(sessions.map((s) => [s.tableId, s]));
      return areas.map((a) => ({
        id: a.id,
        name: a.name,
        sortOrder: a.sortOrder,
        tables: a.tables.map((t) => {
          const s = bySession.get(t.id);
          const os = s ? orders.filter((o) => o.tableSessionId === s.id) : [];
          const r = soon.find((x) => x.tableId === t.id);
          return {
            id: t.id,
            label: t.label,
            seats: t.seats,
            shape: t.shape,
            x: t.x,
            y: t.y,
            w: t.w,
            h: t.h,
            session: s
              ? {
                  id: s.id,
                  guestCount: s.guestCount,
                  openedAt: s.openedAt,
                  orders: os.length,
                  total: os.reduce((n, o) => n + toNum(o.total), 0),
                  due: os.reduce((n, o) => n + Math.max(0, toNum(o.total) - toNum(o.paidTotal)), 0),
                  ready: os.some((o) => o.fulfillmentStatus === 'ready'),
                }
              : null,
            reservation: r ? { id: r.id, customerName: r.customerName, partySize: r.partySize, startsAt: r.startsAt } : null,
            selfOrdersWaiting: qr.get(t.id) ?? 0,
          };
        }),
      }));
    });
  }

  async open(auth: TenantAuth, b: { tableId: string; guestCount: number; note?: string | null; reservationId?: string }) {
    try {
      return await this.db.tenant(ctx(auth), async (tx) => {
        const t = await tx.diningTable.findUnique({ where: { id: b.tableId } });
        if (!t || t.status !== 'active') throw notFound('Meja');
        this.assertOutlet(auth, t.outletId);
        const s = await tx.tableSession.create({ data: { tenantId: auth.tenant.id, outletId: t.outletId, tableId: t.id, guestCount: b.guestCount, note: b.note ?? null, openedBy: auth.user.id } });
        if (b.reservationId) {
          const r = await tx.reservation.findUnique({ where: { id: b.reservationId } });
          if (!r || r.outletId !== t.outletId || r.status !== 'booked') throw conflict('RESERVATION_NOT_BOOKED', 'Reservasi tidak aktif');
          await tx.reservation.update({ where: { id: r.id }, data: { status: 'seated', sessionId: s.id, tableId: t.id } });
        }
        await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, deviceId: auth.device?.id, action: 'table.opened', entityType: 'table', entityId: t.id, data: { label: t.label, guests: b.guestCount, sessionId: s.id } });
        this.rt.emitAfter(tx, auth.tenant.id, t.outletId, ['floor', 'reservations'], { tableId: t.id });
        return this.sessionOut(tx, s.id);
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw conflict('TABLE_OCCUPIED', 'Meja ini baru saja dibuka di perangkat lain');
      throw e;
    }
  }

  async get(auth: TenantAuth, id: string) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const s = await tx.tableSession.findUnique({ where: { id } });
      if (!s) throw notFound('Meja');
      this.assertOutlet(auth, s.outletId);
      return this.sessionOut(tx, id);
    });
  }

  /** Session with its table and every order on it (rounds), and the combined bill. */
  async sessionOut(tx: Tx, id: string) {
    const s = await tx.tableSession.findUniqueOrThrow({ where: { id }, include: { table: { select: { id: true, label: true, seats: true } } } });
    const orders = await tx.order.findMany({ where: { tableSessionId: id }, orderBy: { createdAt: 'asc' }, select: { id: true } });
    const full = await Promise.all(orders.map((o) => this.sales.reload(tx, o.id).then((x) => this.sales.orderOut(x))));
    const live = full.filter((o) => o.fulfillmentStatus !== 'cancelled');
    return {
      id: s.id,
      table: s.table,
      outletId: s.outletId,
      guestCount: s.guestCount,
      note: s.note,
      openedAt: s.openedAt,
      closedAt: s.closedAt,
      orders: full,
      bill: {
        total: live.reduce((n, o) => n + o.total, 0),
        paid: live.reduce((n, o) => n + o.paidTotal, 0),
        due: live.reduce((n, o) => n + o.due, 0),
        unpaidOrders: live.filter((o) => o.due > 0).length,
      },
    };
  }

  private async lockSession(tx: Tx, auth: TenantAuth, id: string) {
    await tx.$queryRaw`SELECT id FROM table_sessions WHERE id = ${id}::uuid FOR UPDATE`;
    const s = await tx.tableSession.findUnique({ where: { id } });
    if (!s) throw notFound('Meja');
    this.assertOutlet(auth, s.outletId);
    if (s.closedAt) throw conflict('TABLE_CLOSED', 'Meja ini sudah ditutup');
    return s;
  }

  /** Move the guests (and every order) to another free table. */
  async move(auth: TenantAuth, id: string, toTableId: string) {
    try {
      return await this.db.tenant(ctx(auth), async (tx) => {
        const s = await this.lockSession(tx, auth, id);
        const t = await tx.diningTable.findUnique({ where: { id: toTableId } });
        if (!t || t.status !== 'active' || t.outletId !== s.outletId) throw notFound('Meja tujuan');
        await tx.tableSession.update({ where: { id }, data: { tableId: t.id } });
        await tx.order.updateMany({ where: { tableSessionId: id }, data: { tableId: t.id, tableLabel: t.label } });
        await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, deviceId: auth.device?.id, action: 'table.moved', entityType: 'table_session', entityId: id, data: { from: s.tableId, to: t.id } });
        this.rt.emitAfter(tx, auth.tenant.id, s.outletId, ['floor', 'orders', 'kds'], { sessionId: id });
        return this.sessionOut(tx, id);
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw conflict('TABLE_OCCUPIED', 'Meja tujuan sedang dipakai. Gunakan gabung meja.');
      throw e;
    }
  }

  /** Join two occupied tables: this session's orders move to the other; this table becomes free. */
  async merge(auth: TenantAuth, id: string, intoSessionId: string) {
    if (id === intoSessionId) throw badRequest('SAME_TABLE', 'Pilih meja lain');
    return this.db.tenant(ctx(auth), async (tx) => {
      const [a, b] = [id, intoSessionId].sort();
      await this.lockSession(tx, auth, a!);
      await this.lockSession(tx, auth, b!);
      const src = await tx.tableSession.findUniqueOrThrow({ where: { id } });
      const dst = await tx.tableSession.findUniqueOrThrow({ where: { id: intoSessionId }, include: { table: true } });
      if (src.outletId !== dst.outletId) throw badRequest('OTHER_OUTLET', 'Meja di outlet lain');
      await tx.order.updateMany({ where: { tableSessionId: id }, data: { tableSessionId: dst.id, tableId: dst.tableId, tableLabel: dst.table.label } });
      await tx.tableSession.update({ where: { id: dst.id }, data: { guestCount: dst.guestCount + src.guestCount } });
      await tx.tableSession.update({ where: { id }, data: { closedAt: new Date(), closedBy: auth.user.id, mergedInto: dst.id } });
      await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, deviceId: auth.device?.id, action: 'table.merged', entityType: 'table_session', entityId: dst.id, data: { merged: id } });
      this.rt.emitAfter(tx, auth.tenant.id, dst.outletId, ['floor', 'orders', 'kds'], { sessionId: dst.id });
      return this.sessionOut(tx, dst.id);
    });
  }

  /** Free the table. Every order must be settled (paid or cancelled); ready orders are marked served. */
  async close(auth: TenantAuth, id: string) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const s = await this.lockSession(tx, auth, id);
      const orders = await tx.order.findMany({ where: { tableSessionId: id, fulfillmentStatus: { not: 'cancelled' } } });
      const open = orders.filter((o) => !SETTLED.includes(o.paymentStatus));
      if (open.length) throw conflict('TABLE_HAS_DUE', `Masih ada ${open.length} tagihan yang belum lunas`);
      const now = new Date();
      for (const o of orders)
        if (o.fulfillmentStatus !== 'completed') await tx.order.update({ where: { id: o.id }, data: { fulfillmentStatus: 'completed', completedAt: now } });
      await tx.tableSession.update({ where: { id }, data: { closedAt: now, closedBy: auth.user.id } });
      await tx.reservation.updateMany({ where: { sessionId: id, status: 'seated' }, data: { status: 'completed' } });
      await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, deviceId: auth.device?.id, action: 'table.closed', entityType: 'table_session', entityId: id, data: { orders: orders.length, total: orders.reduce((n, o) => n + toNum(o.total), 0) } });
      this.rt.emitAfter(tx, auth.tenant.id, s.outletId, ['floor', 'orders', 'kds', 'reservations'], { sessionId: id });
      return { id, closedAt: now };
    });
  }
}
