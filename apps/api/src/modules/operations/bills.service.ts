import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Prisma, type Tx } from '@tenant-os/db';
import { priceOrder, PricingError, type OrderType } from '@tenant-os/domain';
import type { TenantAuth } from '../../common/auth-context';
import { badRequest, conflict } from '../../common/errors';
import { toNum } from '../../common/money';
import { DbService } from '../../infra/db.service';
import { AuditService } from '../audit/audit.service';
import { SalesService } from '../sales/sales.service';
import { KitchenService } from './kitchen.service';

const ctx = (a: TenantAuth) => ({ tenantId: a.tenant.id, userId: a.user.id });
type Snapshot = { serviceRateBp: number; taxRateBp: number; taxName: string; taxIncludesService: boolean };

/**
 * Split and merge unpaid bills. Items keep their price snapshot and kitchen state; both orders are
 * re-priced with the pricing engine and the rates stored on the order, so totals stay exact.
 */
@Injectable()
export class BillsService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly sales: SalesService,
    private readonly kitchen: KitchenService,
  ) {}

  /** Recomputes every line and the order totals from the stored unit prices and discounts. */
  async reprice(tx: Tx, orderId: string) {
    const o = await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: { items: { orderBy: { position: 'asc' } } } });
    const snap = o.pricing as Snapshot;
    const settings = {
      taxEnabled: snap.taxRateBp > 0,
      taxName: snap.taxName,
      taxRateBp: snap.taxRateBp,
      taxIncludesService: snap.taxIncludesService,
      serviceEnabled: snap.serviceRateBp > 0,
      serviceRateBp: snap.serviceRateBp,
      serviceOrderTypes: [o.type as OrderType],
    };
    let priced;
    try {
      priced = priceOrder(
        {
          type: o.type as OrderType,
          discount: o.orderDiscountType ? { type: o.orderDiscountType as 'percent' | 'amount', value: toNum(o.orderDiscountValue) } : null,
          lines: o.items.map((i) => ({ unitPrice: toNum(i.unitPrice), qty: i.qty, discount: i.discountType ? { type: i.discountType as 'percent' | 'amount', value: toNum(i.discountValue) } : null })),
          // promotions, voucher and reward stay with the lines they were given to
          fixedPromo: o.items.map((i) => toNum(i.promoDiscount)),
        },
        settings,
      );
    } catch (e) {
      if (e instanceof PricingError) throw conflict(e.code, e.message);
      throw e;
    }
    for (const [idx, i] of o.items.entries()) {
      const l = priced.lines[idx]!;
      await tx.orderItem.update({
        where: { id: i.id },
        data: {
          position: idx,
          gross: BigInt(l.gross),
          itemDiscount: BigInt(l.itemDiscount),
          promoDiscount: BigInt(l.promoDiscount),
          orderDiscount: BigInt(l.orderDiscount),
          net: BigInt(l.net),
          service: BigInt(l.service),
          tax: BigInt(l.tax),
          total: BigInt(l.total),
        },
      });
    }
    await tx.order.update({
      where: { id: orderId },
      data: {
        gross: BigInt(priced.gross),
        itemDiscount: BigInt(priced.itemDiscount),
        subtotal: BigInt(priced.subtotal),
        promoDiscount: BigInt(priced.promoDiscount),
        orderDiscount: BigInt(priced.orderDiscount),
        net: BigInt(priced.net),
        service: BigInt(priced.service),
        tax: BigInt(priced.tax),
        total: BigInt(priced.total),
      },
    });
  }

  private async assertOpenUnpaid(tx: Tx, o: { id: string; paidTotal: bigint; fulfillmentStatus: string; number: number }) {
    if (o.fulfillmentStatus === 'cancelled' || o.fulfillmentStatus === 'completed') throw conflict('ORDER_CLOSED', `Pesanan #${o.number} sudah selesai atau dibatalkan`);
    if (o.paidTotal > 0n) throw conflict('ORDER_HAS_PAYMENTS', `Pesanan #${o.number} sudah dibayar sebagian. Pisah/gabung hanya untuk tagihan yang belum dibayar.`);
    if (await tx.payment.findFirst({ where: { orderId: o.id, status: 'pending' }, select: { id: true } })) throw conflict('PAYMENT_PENDING', 'Ada pembayaran yang masih menunggu');
  }

  /** Moves the chosen items (or part of a line's quantity) into a new order on the same table. */
  async split(auth: TenantAuth, orderId: string, picks: { itemId: string; qty: number }[]) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const o = await this.sales.lockOrder(tx, auth, orderId);
      await this.assertOpenUnpaid(tx, o);
      if (o.orderDiscountType === 'amount') throw conflict('SPLIT_AMOUNT_DISCOUNT', 'Hapus diskon nominal pesanan sebelum memisah tagihan');
      const items = await tx.orderItem.findMany({ where: { orderId }, orderBy: { position: 'asc' } });
      const byId = new Map(items.map((i) => [i.id, i]));
      const moving = new Map<string, number>();
      for (const p of picks) {
        const it = byId.get(p.itemId);
        if (!it) throw badRequest('ITEM_NOT_IN_ORDER', 'Item tidak ada di pesanan ini');
        const q = (moving.get(p.itemId) ?? 0) + p.qty;
        if (q > it.qty) throw badRequest('QTY_TOO_LARGE', `${it.name}: jumlah melebihi pesanan`);
        moving.set(p.itemId, q);
      }
      const left = items.reduce((n, i) => n + i.qty - (moving.get(i.id) ?? 0), 0);
      if (left === 0) throw badRequest('NOTHING_LEFT', 'Sisakan minimal satu item di tagihan asal');

      const outlet = await tx.outlet.findUniqueOrThrow({ where: { id: o.outletId } });
      const { bdate, number, code } = await this.sales.allocate(tx, auth.tenant.id, o.outletId, outlet.timezone);
      const zero = { gross: 0n, itemDiscount: 0n, subtotal: 0n, promoDiscount: 0n, orderDiscount: 0n, net: 0n, service: 0n, tax: 0n, total: 0n };
      const n = await tx.order.create({
        data: {
          tenantId: auth.tenant.id,
          outletId: o.outletId,
          deviceId: auth.device?.id ?? null,
          channel: o.channel,
          clientRef: randomUUID(),
          businessDate: new Date(`${bdate}T00:00:00Z`),
          number,
          code,
          type: o.type,
          tableLabel: o.tableLabel,
          tableId: o.tableId,
          tableSessionId: o.tableSessionId,
          customerName: o.customerName,
          sentToKitchenAt: o.sentToKitchenAt,
          fulfillmentStatus: o.fulfillmentStatus,
          orderDiscountType: o.orderDiscountType,
          orderDiscountValue: o.orderDiscountValue,
          discountApprovedBy: o.discountApprovedBy,
          pricing: o.pricing as object,
          createdBy: auth.user.id,
          ...zero,
        },
      });
      let pos = 0;
      for (const it of items) {
        const q = moving.get(it.id);
        if (!q) continue;
        if (q === it.qty) {
          await tx.orderItem.update({ where: { id: it.id }, data: { orderId: n.id, position: pos++ } });
          continue;
        }
        // part of a line: the original keeps the rest (and an amount discount), the new line gets a percent discount only
        const keep = it.qty - q;
        const g = (qty: number) => it.unitPrice * BigInt(qty);
        // the recipe snapshot and any cost already taken from stock are shared in proportion
        const part = (v: bigint | null, n: number) => (v === null ? null : (v * BigInt(n)) / BigInt(it.qty));
        await tx.orderItem.update({
          where: { id: it.id },
          data: {
            qty: keep,
            gross: g(keep),
            itemDiscount: 0n,
            promoDiscount: part(it.promoDiscount, keep)!,
            orderDiscount: 0n,
            net: g(keep),
            service: 0n,
            tax: 0n,
            total: g(keep),
            costEstimate: part(it.costEstimate, keep),
            cost: part(it.cost, keep),
          },
        });
        await tx.orderItem.create({
          data: {
            tenantId: auth.tenant.id,
            orderId: n.id,
            productId: it.productId,
            position: pos++,
            name: it.name,
            sku: it.sku,
            basePrice: it.basePrice,
            unitPrice: it.unitPrice,
            qty: q,
            modifiers: it.modifiers as object,
            note: it.note,
            discountType: it.discountType === 'percent' ? 'percent' : null,
            discountValue: it.discountType === 'percent' ? it.discountValue : null,
            gross: g(q),
            itemDiscount: 0n,
            promoDiscount: it.promoDiscount - (it.promoDiscount * BigInt(keep)) / BigInt(it.qty),
            orderDiscount: 0n,
            net: g(q),
            service: 0n,
            tax: 0n,
            total: g(q),
            stationId: it.stationId,
            status: it.status,
            startedAt: it.startedAt,
            readyAt: it.readyAt,
            recipe: it.recipe === null ? Prisma.DbNull : (it.recipe as Prisma.InputJsonValue),
            recipeVersionId: it.recipeVersionId,
            costEstimate: it.costEstimate === null ? null : it.costEstimate - (it.costEstimate * BigInt(keep)) / BigInt(it.qty),
            cost: it.cost === null ? null : it.cost - (it.cost * BigInt(keep)) / BigInt(it.qty),
            consumedAt: it.consumedAt,
          },
        });
      }
      await this.reprice(tx, o.id);
      await this.reprice(tx, n.id);
      await this.kitchen.syncFulfillment(tx, o.id);
      await this.kitchen.syncFulfillment(tx, n.id);
      await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, deviceId: auth.device?.id, action: 'order.split', entityType: 'order', entityId: o.id, data: { newOrderId: n.id, number: n.number, items: picks } });
      await this.sales.outbox(tx, auth.tenant.id, 'order.split', o.id, { newOrderId: n.id });
      this.sales.changed(tx, auth.tenant.id, o.outletId, o.id);
      return { from: this.sales.orderOut(await this.sales.reload(tx, o.id)), to: this.sales.orderOut(await this.sales.reload(tx, n.id)) };
    });
  }

  /** Moves every item of the other unpaid orders into this one (one bill for the table). */
  async merge(auth: TenantAuth, targetId: string, sourceIds: string[]) {
    const ids = [...new Set(sourceIds)].filter((x) => x !== targetId);
    if (!ids.length) throw badRequest('NOTHING_TO_MERGE', 'Pilih pesanan lain untuk digabung');
    return this.db.tenant(ctx(auth), async (tx) => {
      // lock in a stable order to avoid deadlocks between two devices merging the same bills
      const all = [targetId, ...ids].sort();
      const locked = new Map<string, Awaited<ReturnType<SalesService['lockOrder']>>>();
      for (const id of all) locked.set(id, await this.sales.lockOrder(tx, auth, id));
      const t = locked.get(targetId)!;
      for (const o of locked.values()) {
        await this.assertOpenUnpaid(tx, o);
        if (o.outletId !== t.outletId) throw badRequest('OTHER_OUTLET', 'Pesanan dari outlet lain');
      }
      let pos = await tx.orderItem.count({ where: { orderId: targetId } });
      let sentAt = t.sentToKitchenAt;
      for (const id of ids) {
        const s = locked.get(id)!;
        if (s.orderDiscountType) throw conflict('MERGE_DISCOUNT', `Pesanan #${s.number} punya diskon pesanan. Hapus diskonnya dulu.`);
        // a voucher use or points traded belong to that order: it is paid on its own
        if (await tx.orderPromotion.findFirst({ where: { orderId: id, OR: [{ voucherId: { not: null } }, { rewardId: { not: null } }] }, select: { id: true } }))
          throw conflict('MERGE_PROMO', `Pesanan #${s.number} memakai voucher atau tukar poin. Bayar terpisah.`);
        if (s.sentToKitchenAt && (!sentAt || s.sentToKitchenAt < sentAt)) sentAt = s.sentToKitchenAt;
        const its = await tx.orderItem.findMany({ where: { orderId: id }, orderBy: { position: 'asc' } });
        for (const it of its) await tx.orderItem.update({ where: { id: it.id }, data: { orderId: targetId, position: pos++ } });
        await tx.order.update({
          where: { id },
          data: { gross: 0n, itemDiscount: 0n, subtotal: 0n, promoDiscount: 0n, orderDiscount: 0n, net: 0n, service: 0n, tax: 0n, total: 0n, fulfillmentStatus: 'cancelled', cancelledAt: new Date(), cancelReason: `Digabung ke #${String(t.number).padStart(4, '0')}`, cancelledBy: auth.user.id },
        });
        await this.sales.outbox(tx, auth.tenant.id, 'order.merged', id, { into: targetId });
        // the member of a merged bill carries over when the table's bill has none yet
        if (s.customerId && !t.customerId) {
          await tx.order.update({ where: { id: targetId }, data: { customerId: s.customerId } });
          t.customerId = s.customerId;
        }
      }
      if (sentAt && sentAt !== t.sentToKitchenAt) await tx.order.update({ where: { id: targetId }, data: { sentToKitchenAt: sentAt } });
      await this.reprice(tx, targetId);
      await this.kitchen.syncFulfillment(tx, targetId);
      await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, deviceId: auth.device?.id, action: 'order.merged', entityType: 'order', entityId: targetId, data: { merged: ids } });
      this.sales.changed(tx, auth.tenant.id, t.outletId, targetId);
      return this.sales.orderOut(await this.sales.reload(tx, targetId));
    });
  }
}
