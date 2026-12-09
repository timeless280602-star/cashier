import { HttpStatus, Injectable } from '@nestjs/common';
import { offlineSaleSchema, type OfflineFlag, type OfflineSaleInput, type OfflineSyncResult } from '@tenant-os/contracts';
import { Prisma, type Tx } from '@tenant-os/db';
import { priceOrder, PricingError, resolveSelection, type AppliedPromo, type PricingResult, type SelectedModifier } from '@tenant-os/domain';
import type { TenantAuth } from '../../common/auth-context';
import { AppError, badRequest, conflict, notFound } from '../../common/errors';
import { toNum } from '../../common/money';
import { DbService } from '../../infra/db.service';
import { AuditService } from '../audit/audit.service';
import { MenuService } from '../catalog/menu.service';
import { StockLedger } from '../inventory/ledger.service';
import { KitchenService } from '../operations/kitchen.service';
import { PromotionService } from '../customers/promotions.service';
import { isUniqueViolation, SalesService, type ItemSource } from './sales.service';

/** An offline sale that reaches the server this long after it happened no longer goes to the kitchen screen. */
export const LATE_SYNC_MS = 10 * 60_000;
/** Device clocks may run this far ahead before the sale is re-timed to the moment of sync. */
const CLOCK_SKEW_MS = 5 * 60_000;

type Device = { id: string; tenantId: string; outletId: string; name: string; outlet: { timezone: string } };

/**
 * Phase 8: cash sales the till made while offline, delivered later from its queue.
 *
 * Exactly once: the cart id (clientRef) and the payment's idempotency key are unique in the database, and the order
 * and its payment are written in one transaction, so a batch sent three times (or by two tabs at once) records each
 * sale once. The customer already paid and has a receipt, so what the server would refuse live (a price changed, the
 * item sold out, the tax rate moved, a discount without permission) is recorded as sold and flagged for review.
 * Only payloads that cannot be a real sale are refused: unknown products or staff, totals that do not add up.
 */
@Injectable()
export class OfflineSyncService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly menu: MenuService,
    private readonly sales: SalesService,
    private readonly ledger: StockLedger,
    private readonly promos: PromotionService,
    private readonly kitchen: KitchenService,
  ) {}

  async sync(device: Device, raw: Record<string, unknown>[], meta: { ip?: string }): Promise<OfflineSyncResult[]> {
    const out: OfflineSyncResult[] = new Array(raw.length);
    const valid: { i: number; s: OfflineSaleInput }[] = [];
    raw.forEach((r, i) => {
      const parsed = offlineSaleSchema.safeParse(r);
      if (parsed.success) return valid.push({ i, s: parsed.data });
      const ref = typeof r.clientRef === 'string' ? r.clientRef.slice(0, 64) : `#${i}`;
      const issue = parsed.error.issues[0];
      out[i] = { clientRef: ref, status: 'rejected', error: { code: 'VALIDATION', message: `Data transaksi tidak valid (${issue?.path.join('.') || '-'}: ${issue?.message ?? ''})` } };
    });
    const done = new Map<string, OfflineSyncResult>();
    // oldest first, so order numbers follow the order the sales happened in
    for (const { i, s } of valid.sort((a, b) => Date.parse(a.s.occurredAt) - Date.parse(b.s.occurredAt))) {
      let r = done.get(s.clientRef);
      if (!r) {
        try {
          r = await this.one(device, s, meta);
        } catch (e) {
          r = this.failure(s.clientRef, e);
        }
        done.set(s.clientRef, r);
      }
      out[i] = r;
    }
    return out;
  }

  private failure(clientRef: string, e: unknown): OfflineSyncResult {
    if (e instanceof AppError && e.getStatus() < 500) {
      const body = e.getResponse() as { error: { code: string; message: string } };
      return { clientRef, status: 'rejected', error: { code: body.error.code, message: body.error.message } };
    }
    // serialization failures, deadlocks, a restarting database: the device tries again later
    return { clientRef, status: 'retry', error: { code: 'TRY_AGAIN', message: 'Server sibuk. Dicoba lagi otomatis.' } };
  }

  private async one(device: Device, s: OfflineSaleInput, meta: { ip?: string }): Promise<OfflineSyncResult> {
    const m = await this.db.system.membership.findUnique({
      where: { id: s.operatorMembershipId },
      include: { role: true, outlets: { select: { outletId: true } }, user: { select: { id: true, name: true, email: true, status: true } } },
    });
    if (!m || m.tenantId !== device.tenantId) throw badRequest('OPERATOR_UNKNOWN', 'Kasir tidak dikenal di bisnis ini');
    const operatorActive =
      m.status === 'active' && m.user.status === 'active' && m.role.permissions.includes('pos.access') && (m.allOutlets || m.outlets.some((o) => o.outletId === device.outletId));
    const auth: TenantAuth = {
      sessionId: 'offline-sync',
      user: { id: m.userId, email: m.user.email, name: m.user.name, isPlatformAdmin: false, mfaEnabled: false },
      mfaPending: false,
      tenant: { id: device.tenantId, membershipId: m.id, roleId: m.roleId, roleKey: m.role.key, permissions: m.role.permissions, allOutlets: m.allOutlets, outletIds: m.outlets.map((o) => o.outletId) },
      device: { id: device.id, outletId: device.outletId, type: 'pos', stationId: null },
    };
    const ctx = { tenantId: device.tenantId, userId: m.userId };
    try {
      return await this.db.tenant(ctx, (tx) => this.record(tx, auth, device, s, operatorActive, meta));
    } catch (e) {
      // the same sale arrived twice at once (two tabs, a retry racing the first request): the loser reports the winner
      if (isUniqueViolation(e)) {
        const again = await this.db.tenant(ctx, (tx) => this.existing(tx, device, s));
        if (again) return again;
      }
      throw e;
    }
  }

  /** The sale (or its payment) is already recorded: report it, or settle an order made online before the line dropped. */
  private async existing(tx: Tx, device: Device, s: OfflineSaleInput): Promise<OfflineSyncResult | null> {
    const o = await tx.order.findUnique({ where: { tenantId_clientRef: { tenantId: device.tenantId, clientRef: s.clientRef } } });
    const p = await tx.payment.findUnique({ where: { tenantId_idempotencyKey: { tenantId: device.tenantId, idempotencyKey: s.payment.idempotencyKey } } });
    if (p && (!o || p.orderId !== o.id)) throw conflict('IDEMPOTENCY_KEY_REUSED', 'Kunci pembayaran sudah dipakai untuk pesanan lain');
    if (!o) return null;
    if (o.outletId !== device.outletId) throw conflict('CLIENT_REF_REUSED', 'Referensi pesanan sudah dipakai di outlet lain');
    if (!p) return null;
    // paid online, but the till never got the answer and printed an offline receipt: make that receipt findable
    if (!o.offlineRef)
      await tx.order.update({
        where: { id: o.id },
        data: { offlineRef: s.localRef, syncedAt: new Date(), syncInfo: { occurredAt: s.occurredAt, device: device.name, recordedOnline: true } },
      });
    return { clientRef: s.clientRef, status: 'exists', orderId: o.id, number: o.number, code: o.code, flags: o.syncFlags as OfflineFlag[] };
  }

  private async record(tx: Tx, auth: TenantAuth, device: Device, s: OfflineSaleInput, operatorActive: boolean, meta: { ip?: string }): Promise<OfflineSyncResult> {
    const seen = await this.existing(tx, device, s);
    if (seen) return seen;

    const outletId = device.outletId;
    const tz = device.outlet.timezone;
    const settings = await this.menu.settings(tx, outletId);
    const flags = new Set<OfflineFlag>();
    const now = new Date();
    let at = new Date(s.occurredAt);
    if (at.getTime() > now.getTime() + CLOCK_SKEW_MS) {
      flags.add('clock_skew');
      at = now;
    }
    if (now.getTime() - at.getTime() > settings.offlineMaxHours * 3_600_000) flags.add('stale');
    if (!settings.offlineCashEnabled) flags.add('offline_disabled');
    if (!operatorActive) flags.add('operator_inactive');
    const keys = ['taxEnabled', 'taxName', 'taxRateBp', 'taxIncludesService', 'serviceEnabled', 'serviceRateBp'] as const;
    if (keys.some((k) => settings[k] !== s.settings[k]) || [...settings.serviceOrderTypes].sort().join() !== [...s.settings.serviceOrderTypes].sort().join()) flags.add('settings_changed');
    if ((s.discount || s.lines.some((l) => l.discount)) && !auth.tenant.permissions.includes('sales.discount')) flags.add('discount_unapproved');

    // an order created online before the connection dropped, paid in cash while offline
    const early = await tx.order.findUnique({ where: { tenantId_clientRef: { tenantId: device.tenantId, clientRef: s.clientRef } } });
    if (early) return this.settle(tx, auth, device, early, s, at, [...flags], meta);

    // what was sold: the device's prices; the menu of today only says whether anything changed
    const ids = [...new Set(s.lines.map((l) => l.productId))];
    const sellable = new Map((await this.menu.products(tx, outletId, ids)).map((p) => [p.id, p]));
    const catalog = new Map((await tx.product.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, sku: true, categoryId: true } })).map((p) => [p.id, p]));
    const lines: (ItemSource & { categoryId: string | null })[] = s.lines.map((l, i) => {
      const c = catalog.get(l.productId);
      if (!c) throw badRequest('PRODUCT_UNKNOWN', `Menu baris ${i + 1} tidak ada di katalog bisnis ini`, { lineIndex: i });
      const live = sellable.get(l.productId);
      if (!live || !live.isAvailable) flags.add('unavailable');
      if (live) {
        const sel = resolveSelection(live.price, live.groups, l.optionIds);
        if (sel.problems.length || sel.unitPrice !== l.unitPrice) flags.add('price_changed');
      } else flags.add('price_changed');
      const groupName = new Map(live?.groups.flatMap((g) => g.options.map((o) => [o.id, g.name] as const)) ?? []);
      const modifiers: SelectedModifier[] = l.modifiers.map((x) => ({ groupId: x.groupId ?? '', groupName: groupName.get(x.optionId) ?? '', optionId: x.optionId, name: x.name, priceDelta: x.priceDelta }));
      const base = l.unitPrice - modifiers.reduce((a, x) => a + x.priceDelta, 0);
      return { p: { id: c.id, name: l.name, sku: c.sku, price: Math.max(0, base) }, l, sel: { unitPrice: l.unitPrice, modifiers }, categoryId: c.categoryId };
    });

    // the device's arithmetic must hold with its own prices, promotions and settings; otherwise this is not a real receipt
    let priced: PricingResult;
    try {
      priced = priceOrder(
        { type: s.type, discount: s.discount ?? null, lines: s.lines.map((l) => ({ unitPrice: l.unitPrice, qty: l.qty, discount: l.discount ?? null })), fixedPromo: s.lines.map((l) => l.promoDiscount) },
        s.settings,
      );
    } catch (e) {
      if (e instanceof PricingError) throw badRequest(e.code, e.message, { lineIndex: e.lineIndex });
      throw e;
    }
    if (priced.total !== s.expectedTotal)
      throw new AppError(HttpStatus.CONFLICT, 'TOTAL_MISMATCH', 'Rincian transaksi offline tidak menghasilkan total di struk', { serverTotal: priced.total, posTotal: s.expectedTotal });

    // which promotions the device applied; compared with what the promotion rules gave at that moment
    const promoLines = s.lines.map((l) => l.promoDiscount);
    const known = new Map(
      (await tx.promotion.findMany({ where: { id: { in: s.promotions.map((p) => p.promotionId) } }, select: { id: true, kind: true } })).map((p) => [p.id, p.kind]),
    );
    const consistent =
      s.promotions.every((p) => known.has(p.promotionId) && p.lines.length === s.lines.length && p.lines.reduce((a, b) => a + b, 0) === p.amount) &&
      s.promotions.reduce((a, p) => a + p.amount, 0) === promoLines.reduce((a, b) => a + b, 0);
    if (!consistent) flags.add('promo_changed');
    else {
      const ctx = this.promos.context({ outletId, timezone: tz, channel: 'pos', type: s.type, member: null, at });
      const rules = await this.promos.activeRules(tx, ctx.clock.date);
      try {
        const live = priceOrder(
          {
            type: s.type,
            discount: s.discount ?? null,
            lines: s.lines.map((l) => ({ unitPrice: l.unitPrice, qty: l.qty, discount: l.discount ?? null })),
            promo: { rules, ctx, lines: lines.map((x) => ({ productId: x.p.id, categoryId: x.categoryId })), reward: null },
          },
          s.settings,
        );
        if (live.promoDiscount !== priced.promoDiscount) flags.add('promo_changed');
      } catch {
        flags.add('promo_changed');
      }
    }
    // a receipt whose promotions do not add up keeps its amounts on the lines but no promotion records
    const promotions: AppliedPromo[] = consistent
      ? s.promotions.filter((p) => p.amount > 0).map((p) => ({ promotionId: p.promotionId, name: p.name, kind: known.get(p.promotionId)!, amount: p.amount, lines: p.lines, voucher: false }))
      : [];

    const { bdate, number, code } = await this.sales.allocate(tx, auth.tenant.id, outletId, tz, at);
    const late = now.getTime() - at.getTime() > LATE_SYNC_MS;
    const snapshot = this.sales.pricingSnapshot(priced, settings);
    const sorted = [...flags].sort() as OfflineFlag[];
    const order = await tx.order.create({
      data: {
        tenantId: auth.tenant.id,
        outletId,
        deviceId: device.id,
        channel: 'pos',
        clientRef: s.clientRef,
        businessDate: new Date(`${bdate}T00:00:00Z`),
        number,
        code,
        type: s.type,
        tableLabel: s.type === 'dine_in' ? (s.tableLabel ?? null) : null,
        customerName: s.customerName || null,
        note: s.note ?? null,
        // made and handed over while offline: it does not appear on the kitchen screen long after the fact
        sentToKitchenAt: late ? at : settings.kitchenTrigger === 'on_create' ? now : null,
        gross: BigInt(priced.gross),
        itemDiscount: BigInt(priced.itemDiscount),
        subtotal: BigInt(priced.subtotal),
        promoDiscount: BigInt(priced.promoDiscount),
        orderDiscountType: s.discount?.type ?? null,
        orderDiscountValue: s.discount ? BigInt(s.discount.value) : null,
        orderDiscount: BigInt(priced.orderDiscount),
        net: BigInt(priced.net),
        service: BigInt(priced.service),
        tax: BigInt(priced.tax),
        total: BigInt(priced.total),
        pricing: snapshot,
        createdBy: auth.user.id,
        createdAt: at,
        offlineRef: s.localRef,
        syncedAt: now,
        syncFlags: sorted,
        syncInfo: {
          occurredAt: s.occurredAt,
          device: device.name,
          operator: auth.user.name,
          lateSync: late,
          ...(sorted.includes('settings_changed') ? { deviceSettings: s.settings } : {}),
          ...(sorted.includes('clock_skew') ? { deviceClock: s.occurredAt } : {}),
        } as Prisma.InputJsonValue,
        items: { create: await this.sales.orderItems(tx, auth.tenant.id, outletId, s.type, { lines, priced }) },
      },
    });
    if (promotions.length) await this.sales.savePromotions(tx, { tenantId: auth.tenant.id, orderId: order.id, customerId: null, userId: auth.user.id }, { ...priced, promotions, reward: null }, null, null);
    if (order.sentToKitchenAt && !late) await this.kitchen.route(tx, order.id);
    await this.pay(tx, auth, order, s, at, late);
    await this.audit.log(tx, {
      tenantId: auth.tenant.id,
      actorUserId: auth.user.id,
      deviceId: device.id,
      action: 'order.offline_synced',
      entityType: 'order',
      entityId: order.id,
      data: { number, localRef: s.localRef, occurredAt: s.occurredAt, total: priced.total, flags: sorted },
      ip: meta.ip,
    });
    await this.sales.outbox(tx, auth.tenant.id, 'order.created', order.id, { outletId, total: priced.total, offline: true });
    return { clientRef: s.clientRef, status: 'created', orderId: order.id, number, code, flags: sorted };
  }

  /** The cash payment, timed when it was taken, then everything a paid order sets off (kitchen, stock, journal). */
  private async pay(
    tx: Tx,
    auth: TenantAuth,
    order: { id: string; tenantId: string; outletId: string; total: bigint; paidTotal: bigint; sentToKitchenAt: Date | null; pricing: unknown },
    s: OfflineSaleInput,
    at: Date,
    late: boolean,
  ) {
    const due = toNum(order.total) - toNum(order.paidTotal);
    if (s.payment.tendered < due) throw badRequest('TENDER_SHORT', 'Uang diterima kurang dari tagihan');
    await tx.payment.create({
      data: {
        tenantId: auth.tenant.id,
        orderId: order.id,
        idempotencyKey: s.payment.idempotencyKey,
        method: 'cash',
        status: 'succeeded',
        amount: BigInt(due),
        tendered: BigInt(s.payment.tendered),
        change: BigInt(s.payment.tendered - due),
        receivedBy: auth.user.id,
        deviceId: auth.device!.id,
        paidAt: at,
        createdAt: at,
      },
    });
    await this.sales.applyPayment(tx, order, due, auth.user.id);
    if (late) {
      // handed over long ago: complete it, and take stock now for outlets that take it when the kitchen starts
      await tx.orderItem.updateMany({ where: { orderId: order.id, status: { in: ['pending', 'preparing'] } }, data: { status: 'ready', readyAt: at } });
      await tx.order.update({ where: { id: order.id }, data: { fulfillmentStatus: 'completed', completedAt: at } });
      if ((order.pricing as { stockTrigger?: string } | null)?.stockTrigger === 'on_prepare') await this.ledger.consumeOrder(tx, { tenantId: order.tenantId, orderId: order.id, userId: auth.user.id });
    }
  }

  /** The order was created online; the cash was taken while offline. */
  private async settle(
    tx: Tx,
    auth: TenantAuth,
    device: Device,
    o: { id: string; tenantId: string; outletId: string; number: number; code: string; total: bigint; paidTotal: bigint; paymentStatus: string; fulfillmentStatus: string; sentToKitchenAt: Date | null; pricing: unknown },
    s: OfflineSaleInput,
    at: Date,
    flags: OfflineFlag[],
    meta: { ip?: string },
  ): Promise<OfflineSyncResult> {
    await tx.$queryRaw`SELECT id FROM orders WHERE id = ${o.id}::uuid FOR UPDATE`;
    if (o.outletId !== device.outletId) throw conflict('CLIENT_REF_REUSED', 'Referensi pesanan sudah dipakai di outlet lain');
    if (o.fulfillmentStatus === 'cancelled') throw conflict('ORDER_CANCELLED', 'Pesanan sudah dibatalkan sebelum uangnya disinkron. Kembalikan uang atau catat ulang.');
    if (o.paymentStatus !== 'unpaid' && o.paymentStatus !== 'partially_paid')
      throw conflict('ALREADY_PAID', 'Pesanan ini sudah lunas dengan pembayaran lain. Uang tunai offline perlu dikembalikan.');
    const due = toNum(o.total) - toNum(o.paidTotal);
    if (s.expectedTotal !== toNum(o.total))
      throw new AppError(HttpStatus.CONFLICT, 'TOTAL_MISMATCH', 'Total di struk offline berbeda dengan pesanan', { serverTotal: toNum(o.total), posTotal: s.expectedTotal });
    const late = Date.now() - at.getTime() > LATE_SYNC_MS;
    const sorted = [...flags].sort() as OfflineFlag[];
    await tx.order.update({
      where: { id: o.id },
      data: { offlineRef: s.localRef, syncedAt: new Date(), syncFlags: sorted, syncInfo: { occurredAt: s.occurredAt, device: device.name, operator: auth.user.name, lateSync: late, settledOnly: true } },
    });
    await this.pay(tx, auth, o, s, at, late && !o.sentToKitchenAt);
    await this.audit.log(tx, {
      tenantId: auth.tenant.id,
      actorUserId: auth.user.id,
      deviceId: device.id,
      action: 'order.offline_synced',
      entityType: 'order',
      entityId: o.id,
      data: { number: o.number, localRef: s.localRef, occurredAt: s.occurredAt, total: due, flags: sorted, paidOnly: true },
      ip: meta.ip,
    });
    return { clientRef: s.clientRef, status: 'created', orderId: o.id, number: o.number, code: o.code, flags: sorted };
  }

  /** A manager has looked at a flagged offline sale. */
  async review(auth: TenantAuth, orderId: string, note: string | null | undefined) {
    return this.db.tenant({ tenantId: auth.tenant.id, userId: auth.user.id }, async (tx) => {
      const o = await tx.order.findUnique({ where: { id: orderId }, select: { id: true, outletId: true, syncFlags: true, syncedAt: true, syncReviewedAt: true, syncInfo: true } });
      const scope = auth.tenant.allOutlets ? null : auth.tenant.outletIds;
      if (!o || (scope && !scope.includes(o.outletId))) throw notFound('Pesanan');
      if (!o.syncedAt) throw conflict('NOT_OFFLINE', 'Pesanan ini bukan transaksi offline');
      if (o.syncReviewedAt) return { reviewedAt: o.syncReviewedAt };
      const at = new Date();
      await tx.order.update({
        where: { id: orderId },
        data: { syncReviewedAt: at, syncReviewedBy: auth.user.id, syncInfo: { ...((o.syncInfo as object | null) ?? {}), reviewNote: note ?? null } },
      });
      await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, action: 'order.offline_reviewed', entityType: 'order', entityId: orderId, data: { flags: o.syncFlags, note: note ?? null } });
      return { reviewedAt: at };
    });
  }

  /** Per outlet: how many flagged offline sales nobody has reviewed yet. */
  async reviewQueue(auth: TenantAuth) {
    return this.db.tenant({ tenantId: auth.tenant.id, userId: auth.user.id }, async (tx) => {
      const scope = auth.tenant.allOutlets ? null : auth.tenant.outletIds;
      const rows = await tx.order.groupBy({
        by: ['outletId'],
        where: { syncReviewedAt: null, NOT: { syncFlags: { isEmpty: true } }, ...(scope ? { outletId: { in: scope } } : {}) },
        _count: { _all: true },
      });
      return { total: rows.reduce((a, r) => a + r._count._all, 0), outlets: rows.map((r) => ({ outletId: r.outletId, count: r._count._all })) };
    });
  }
}

