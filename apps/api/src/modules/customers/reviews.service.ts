import { Injectable } from '@nestjs/common';
import type { Prisma, Tx } from '@tenant-os/db';
import type { TenantAuth } from '../../common/auth-context';
import { badRequest, conflict, notFound } from '../../common/errors';
import { DbService } from '../../infra/db.service';
import { AuditService } from '../audit/audit.service';

const ctx = (a: TenantAuth) => ({ tenantId: a.tenant.id, userId: a.user.id });
/** A guest may rate a visit for this long after ordering. */
const REVIEW_DAYS = 7;

type ReviewOrder = {
  id: string;
  tenantId: string;
  outletId: string;
  customerId: string | null;
  paymentStatus: string;
  fulfillmentStatus: string;
  createdAt: Date;
  items: { id: string; position: number; productId: string; status: string }[];
};

/**
 * Ratings per menu item and per visit. Only a guest holding the order's secret tracking link can rate it, only
 * once, and only after the order was paid and made, so a rating always comes from a real purchase.
 */
@Injectable()
export class ReviewsService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  /** Average rating per product over the last year (visible reviews only), for the guest menu. */
  async ratings(tx: Tx, _outletId?: string) {
    const rows = await tx.$queryRaw<{ product_id: string; avg: number; n: bigint }[]>`
      SELECT product_id, avg(rating)::float AS avg, count(*) AS n FROM product_reviews
      WHERE hidden_at IS NULL AND created_at >= now() - interval '365 days' GROUP BY product_id`;
    return new Map(rows.filter((r) => Number(r.n) >= 1).map((r) => [r.product_id, { avg: Math.round(r.avg * 10) / 10, count: Number(r.n) }]));
  }

  private why(o: ReviewOrder): string | null {
    if (o.paymentStatus !== 'paid') return 'Ulasan dibuka setelah pesanan lunas';
    if (!['ready', 'completed'].includes(o.fulfillmentStatus)) return 'Ulasan dibuka setelah pesanan siap';
    if (Date.now() - o.createdAt.getTime() > REVIEW_DAYS * 86_400_000) return 'Batas waktu ulasan sudah lewat';
    return null;
  }

  async state(tx: Tx, o: ReviewOrder) {
    const [items, overall] = await Promise.all([
      tx.productReview.findMany({ where: { orderId: o.id }, select: { orderItemId: true, rating: true, comment: true } }),
      tx.orderFeedback.findUnique({ where: { orderId: o.id }, select: { rating: true, comment: true } }),
    ]);
    const byItem = new Map(items.map((r) => [r.orderItemId, r]));
    const submitted = items.length > 0 || !!overall;
    const reason = submitted ? 'Terima kasih, ulasan sudah terkirim' : this.why(o);
    return {
      open: !reason,
      reason,
      submitted,
      overall: overall ? { rating: overall.rating, comment: overall.comment } : null,
      items: o.items.filter((i) => byItem.has(i.id)).map((i) => ({ position: i.position, rating: byItem.get(i.id)!.rating, comment: byItem.get(i.id)!.comment })),
    };
  }

  async submit(tx: Tx, o: ReviewOrder, b: { overall?: { rating: number; comment?: string | null } | null; items: { position: number; rating: number; comment?: string | null }[] }, ip?: string) {
    await tx.$queryRaw`SELECT id FROM orders WHERE id = ${o.id}::uuid FOR UPDATE`;
    const st = await this.state(tx, o);
    if (st.submitted) throw conflict('REVIEW_EXISTS', 'Ulasan untuk pesanan ini sudah terkirim');
    if (!st.open) throw conflict('REVIEW_CLOSED', st.reason ?? 'Ulasan belum dibuka');
    const byPos = new Map(o.items.filter((i) => i.status !== 'cancelled').map((i) => [i.position, i]));
    const seen = new Set<number>();
    for (const r of b.items) {
      const it = byPos.get(r.position);
      if (!it || seen.has(r.position)) throw badRequest('ITEM_NOT_IN_ORDER', 'Menu yang dinilai tidak ada di pesanan ini');
      seen.add(r.position);
      await tx.productReview.create({
        data: { tenantId: o.tenantId, orderId: o.id, orderItemId: it.id, productId: it.productId, outletId: o.outletId, customerId: o.customerId, rating: r.rating, comment: r.comment || null },
      });
    }
    if (b.overall)
      await tx.orderFeedback.create({ data: { tenantId: o.tenantId, orderId: o.id, outletId: o.outletId, customerId: o.customerId, rating: b.overall.rating, comment: b.overall.comment || null } });
    await this.audit.log(tx, { tenantId: o.tenantId, action: 'review.submitted', entityType: 'order', entityId: o.id, data: { items: b.items.length, overall: b.overall?.rating ?? null }, ip });
  }

  // ================================================================ back office

  async summary(auth: TenantAuth, q: { days: number; outletId?: string }) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const since = new Date(Date.now() - q.days * 86_400_000);
      const outlet = q.outletId ?? null;
      const rows = await tx.$queryRaw<{ product_id: string; name: string; n: bigint; avg: number; r1: bigint; r2: bigint; r3: bigint; r4: bigint; r5: bigint; hidden: bigint }[]>`
        SELECT r.product_id, p.name, count(*) FILTER (WHERE r.hidden_at IS NULL) AS n,
          coalesce(avg(r.rating) FILTER (WHERE r.hidden_at IS NULL), 0)::float AS avg,
          count(*) FILTER (WHERE r.rating = 1 AND r.hidden_at IS NULL) AS r1, count(*) FILTER (WHERE r.rating = 2 AND r.hidden_at IS NULL) AS r2,
          count(*) FILTER (WHERE r.rating = 3 AND r.hidden_at IS NULL) AS r3, count(*) FILTER (WHERE r.rating = 4 AND r.hidden_at IS NULL) AS r4,
          count(*) FILTER (WHERE r.rating = 5 AND r.hidden_at IS NULL) AS r5, count(*) FILTER (WHERE r.hidden_at IS NOT NULL) AS hidden
        FROM product_reviews r JOIN products p ON p.id = r.product_id
        WHERE r.created_at >= ${since} AND (${outlet}::uuid IS NULL OR r.outlet_id = ${outlet}::uuid)
        GROUP BY r.product_id, p.name ORDER BY count(*) DESC, p.name`;
      const [visit] = await tx.$queryRaw<{ n: bigint; avg: number | null }[]>`
        SELECT count(*) AS n, avg(rating)::float AS avg FROM order_feedback
        WHERE hidden_at IS NULL AND created_at >= ${since} AND (${outlet}::uuid IS NULL OR outlet_id = ${outlet}::uuid)`;
      const products = rows.map((r) => ({
        productId: r.product_id,
        name: r.name,
        count: Number(r.n),
        avg: Math.round(r.avg * 10) / 10,
        hidden: Number(r.hidden),
        distribution: [r.r1, r.r2, r.r3, r.r4, r.r5].map(Number),
      }));
      const all = products.reduce((a, p) => a + p.count, 0);
      const sum = products.reduce((a, p) => a + p.avg * p.count, 0);
      return {
        days: q.days,
        items: { count: all, avg: all ? Math.round((sum / all) * 10) / 10 : null },
        visits: { count: Number(visit?.n ?? 0), avg: visit?.avg ? Math.round(visit.avg * 10) / 10 : null },
        products,
      };
    });
  }

  async list(auth: TenantAuth, q: { productId?: string; outletId?: string; rating?: number; hidden?: boolean; days: number; page: number; pageSize: number }) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const since = new Date(Date.now() - q.days * 86_400_000);
      const where: Prisma.ProductReviewWhereInput = {
        createdAt: { gte: since },
        ...(q.productId ? { productId: q.productId } : {}),
        ...(q.outletId ? { outletId: q.outletId } : {}),
        ...(q.rating ? { rating: q.rating } : {}),
        ...(q.hidden === undefined ? {} : q.hidden ? { hiddenAt: { not: null } } : { hiddenAt: null }),
      };
      const [total, rows] = await Promise.all([
        tx.productReview.count({ where }),
        tx.productReview.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      ]);
      const orderIds = [...new Set(rows.map((r) => r.orderId))];
      const [orders, products, feedback, outlets] = await Promise.all([
        tx.order.findMany({ where: { id: { in: orderIds } }, select: { id: true, number: true, customerName: true, tableLabel: true } }),
        tx.product.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.productId))] } }, select: { id: true, name: true } }),
        tx.orderFeedback.findMany({ where: { orderId: { in: orderIds } } }),
        tx.outlet.findMany({ select: { id: true, name: true } }),
      ]);
      const om = new Map(orders.map((o) => [o.id, o]));
      const pm = new Map(products.map((p) => [p.id, p.name]));
      const fm = new Map(feedback.map((f) => [f.orderId, f]));
      const outm = new Map(outlets.map((o) => [o.id, o.name]));
      return {
        total,
        page: q.page,
        pageSize: q.pageSize,
        items: rows.map((r) => {
          const o = om.get(r.orderId);
          const f = fm.get(r.orderId);
          return {
            id: r.id,
            kind: 'product' as const,
            productId: r.productId,
            product: pm.get(r.productId) ?? '—',
            outlet: outm.get(r.outletId) ?? '—',
            rating: r.rating,
            comment: r.comment,
            hidden: r.hiddenAt ? { at: r.hiddenAt, reason: r.hiddenReason } : null,
            order: o ? { id: o.id, number: o.number, name: o.customerName, table: o.tableLabel } : null,
            visit: f ? { id: f.id, rating: f.rating, comment: f.comment, hidden: !!f.hiddenAt } : null,
            createdAt: r.createdAt,
          };
        }),
      };
    });
  }

  async hide(auth: TenantAuth, kind: 'product' | 'visit', id: string, b: { hidden: boolean; reason?: string }, ip?: string) {
    if (b.hidden && !b.reason) throw badRequest('REASON_REQUIRED', 'Tulis alasan menyembunyikan ulasan');
    return this.db.tenant(ctx(auth), async (tx) => {
      const data = b.hidden ? { hiddenAt: new Date(), hiddenBy: auth.user.id, hiddenReason: b.reason! } : { hiddenAt: null, hiddenBy: null, hiddenReason: null };
      const row = kind === 'product' ? await tx.productReview.findUnique({ where: { id } }) : await tx.orderFeedback.findUnique({ where: { id } });
      if (!row) throw notFound('Ulasan');
      if (kind === 'product') await tx.productReview.update({ where: { id }, data });
      else await tx.orderFeedback.update({ where: { id }, data });
      await this.audit.log(tx, {
        tenantId: auth.tenant.id,
        actorUserId: auth.user.id,
        action: b.hidden ? 'review.hidden' : 'review.shown',
        entityType: kind === 'product' ? 'product_review' : 'order_feedback',
        entityId: id,
        data: { rating: row.rating, comment: row.comment, reason: b.reason ?? null },
        ip,
      });
      return { id, hidden: b.hidden };
    });
  }
}
