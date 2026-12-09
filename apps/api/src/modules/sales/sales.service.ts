import { randomInt } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import type { OrderCreateInput } from '@tenant-os/contracts';
import { Prisma, type Tx } from '@tenant-os/db';
import {
  canAdvanceFulfillment,
  clockAt,
  derivePaymentStatus,
  maskPhone,
  priceOrder,
  PricingError,
  problemMessage,
  resolveSelection,
  settleCash,
  type FulfillmentStatus,
  type PricedLine,
  type PromoChannel,
  type RewardApply,
  type SelectedModifier,
} from '@tenant-os/domain';
import type { TenantAuth } from '../../common/auth-context';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../common/errors';
import { toNum } from '../../common/money';
import { DbService } from '../../infra/db.service';
import { RealtimeService } from '../../infra/realtime.service';
import { AuditService } from '../audit/audit.service';
import { KitchenService } from '../operations/kitchen.service';
import { MenuService } from '../catalog/menu.service';
import { StockLedger } from '../inventory/ledger.service';
import { RecipeService } from '../inventory/recipe.service';
import { LoyaltyService } from '../customers/loyalty.service';
import { PromotionService, type VoucherHit } from '../customers/promotions.service';
import { ApprovalService, type Approver } from './approval.service';
import { GatewayService } from './gateway.service';
import type { WebhookEvent } from './payment-provider';

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I/L
const ORDER_INCLUDE = {
  items: { orderBy: { position: 'asc' as const } },
  payments: { orderBy: { createdAt: 'asc' as const } },
  refunds: { orderBy: { createdAt: 'asc' as const } },
  outlet: { select: { id: true, name: true, code: true, address: true, phone: true } },
  promotions: { orderBy: { createdAt: 'asc' as const } },
  customer: { select: { id: true, name: true, phone: true, pointsBalance: true, status: true, tier: { select: { name: true, color: true } } } },
};
type OrderFull = Prisma.OrderGetPayload<{ include: typeof ORDER_INCLUDE }>;

const ctx = (a: TenantAuth) => ({ tenantId: a.tenant.id, userId: a.user.id });
export const isUniqueViolation = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

export function businessDate(timezone: string, at = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

export interface CartInput {
  type: OrderCreateInput['type'];
  discount?: OrderCreateInput['discount'];
  lines: { productId: string; qty: number; optionIds: string[]; note?: string | null; discount?: OrderCreateInput['lines'][number]['discount'] }[];
}

/** Phase 6: who is buying and what they bring, for the promotion engine. */
export interface PromoInput {
  channel: PromoChannel;
  timezone: string;
  member: { tierId: string | null } | null;
  voucher: VoucherHit | null;
  reward: { id: string; name: string; kind: 'amount' | 'free_item'; value: bigint; productId: string | null } | null;
}
type Priced = Awaited<ReturnType<SalesService['priceCart']>>;

/** What an order line is written from: the product, what the till sent, and the options chosen. */
export interface ItemSource {
  p: { id: string; name: string; sku: string; price: number };
  l: { productId: string; qty: number; note?: string | null; discount?: OrderCreateInput['lines'][number]['discount'] | null };
  sel: { unitPrice: number; modifiers: SelectedModifier[] };
}
type ItemInput = { lines: ItemSource[]; priced: { lines: PricedLine[] } };

export interface ActorMeta {
  ip?: string;
}

@Injectable()
export class SalesService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly menu: MenuService,
    private readonly approval: ApprovalService,
    private readonly gateway: GatewayService,
    private readonly kitchen: KitchenService,
    private readonly rt: RealtimeService,
    private readonly recipes: RecipeService,
    private readonly ledger: StockLedger,
    private readonly promos: PromotionService,
    private readonly loyalty: LoyaltyService,
  ) {}

  /** Every order change refreshes the POS order lists, the KDS and the floor plan of its outlet. */
  changed(tx: Tx, tenantId: string, outletId: string, orderId: string) {
    this.rt.emitAfter(tx, tenantId, outletId, ['orders', 'kds', 'floor'], { orderId });
  }

  // ================================================================ orders

  async createOrder(auth: TenantAuth, input: OrderCreateInput, meta: ActorMeta) {
    const outletId = auth.device?.outletId ?? input.outletId;
    if (!outletId) throw badRequest('OUTLET_REQUIRED', 'Pilih outlet');
    if (auth.device && input.outletId && input.outletId !== auth.device.outletId) throw forbidden('Perangkat ini terkunci ke outlet lain');
    const scope = auth.device ? [auth.device.outletId] : auth.tenant.allOutlets ? null : auth.tenant.outletIds;
    if (scope && !scope.includes(outletId)) throw forbidden('Outlet di luar akses Anda');

    try {
      return await this.db.tenant(ctx(auth), async (tx) => {
        const existing = await tx.order.findUnique({ where: { tenantId_clientRef: { tenantId: auth.tenant.id, clientRef: input.clientRef } }, include: ORDER_INCLUDE });
        if (existing) return this.replayOrder(existing, outletId);

        const outlet = await tx.outlet.findUnique({ where: { id: outletId } });
        if (!outlet || outlet.status !== 'active') throw badRequest('INVALID_OUTLET', 'Outlet tidak aktif');
        let table: { id: string; label: string; sessionId: string } | null = null;
        if (input.tableSessionId) {
          if (input.type !== 'dine_in') throw badRequest('TABLE_NEEDS_DINE_IN', 'Pesanan meja harus dine-in');
          const ses = await tx.tableSession.findUnique({ where: { id: input.tableSessionId }, include: { table: { select: { id: true, label: true } } } });
          if (!ses || ses.outletId !== outletId) throw notFound('Meja');
          if (ses.closedAt) throw conflict('TABLE_CLOSED', 'Meja ini sudah ditutup');
          table = { id: ses.table.id, label: ses.table.label, sessionId: ses.id };
        }
        // Phase 6: member, voucher and reward
        const customer = input.customerId ? await this.loyalty.forOrder(tx, input.customerId) : null;
        const today = clockAt(new Date(), outlet.timezone).date;
        const voucher = input.voucherCode ? await this.promos.checkVoucher(tx, input.voucherCode, { customerId: customer?.id, today }) : null;
        const reward = input.rewardId && customer ? await this.loyalty.reward(tx, input.rewardId, customer) : null;
        const { settings, lines, priced } = await this.priceCart(tx, outletId, input, {
          channel: 'pos',
          timezone: outlet.timezone,
          member: customer ? { tierId: customer.tierId } : null,
          voucher,
          reward,
        });
        const hasDiscount = !!input.discount || input.lines.some((l) => l.discount);
        const discountApprovedBy = hasDiscount ? await this.approval.require(tx, auth, 'sales.discount', outletId, input.approver) : null;
        this.assertTotal(priced.total, input.expectedTotal);

        const { bdate, number: last_no, code } = await this.allocate(tx, auth.tenant.id, outletId, outlet.timezone);
        const now = new Date();

        const order = await tx.order.create({
          data: {
            tenantId: auth.tenant.id,
            outletId,
            deviceId: auth.device?.id ?? null,
            channel: 'pos',
            clientRef: input.clientRef,
            businessDate: new Date(`${bdate}T00:00:00Z`),
            number: last_no!,
            code,
            type: input.type,
            tableLabel: table ? table.label : input.type === 'dine_in' ? (input.tableLabel ?? null) : null,
            tableId: table?.id ?? null,
            tableSessionId: table?.sessionId ?? null,
            customerName: input.customerName || customer?.name || null,
            customerId: customer?.id ?? null,
            note: input.note ?? null,
            sentToKitchenAt: settings.kitchenTrigger === 'on_create' ? now : null,
            gross: BigInt(priced.gross),
            itemDiscount: BigInt(priced.itemDiscount),
            subtotal: BigInt(priced.subtotal),
            promoDiscount: BigInt(priced.promoDiscount),
            orderDiscountType: input.discount?.type ?? null,
            orderDiscountValue: input.discount ? BigInt(input.discount.value) : null,
            orderDiscount: BigInt(priced.orderDiscount),
            net: BigInt(priced.net),
            service: BigInt(priced.service),
            tax: BigInt(priced.tax),
            total: BigInt(priced.total),
            pricing: this.pricingSnapshot(priced, settings),
            discountApprovedBy,
            createdBy: auth.user.id,
            items: { create: await this.orderItems(tx, auth.tenant.id, outletId, input.type, { lines, priced }) },
          },
          include: ORDER_INCLUDE,
        });
        await this.savePromotions(tx, { tenantId: auth.tenant.id, orderId: order.id, customerId: customer?.id ?? null, userId: auth.user.id }, priced, voucher, reward);
        await this.audit.log(tx, {
          tenantId: auth.tenant.id,
          actorUserId: auth.user.id,
          deviceId: auth.device?.id,
          action: 'order.created',
          entityType: 'order',
          entityId: order.id,
          data: {
            number: order.number,
            code,
            total: priced.total,
            ...(discountApprovedBy ? { discount: { item: priced.itemDiscount, order: priced.orderDiscount, approvedBy: discountApprovedBy } } : {}),
            ...(priced.promoDiscount ? { promo: priced.promoDiscount, voucher: voucher?.code ?? null, reward: reward?.id ?? null } : {}),
            ...(customer ? { customerId: customer.id } : {}),
          },
          ip: meta.ip,
        });
        await this.outbox(tx, auth.tenant.id, 'order.created', order.id, { outletId, total: priced.total });
        this.changed(tx, auth.tenant.id, outletId, order.id);
        if (order.sentToKitchenAt) await this.kitchen.route(tx, order.id);
        return this.full(tx, order.id);
      });
    } catch (e) {
      // Two identical submits raced: the loser returns the winner's order.
      if (isUniqueViolation(e)) {
        const o = await this.db.tenant(ctx(auth), (tx) =>
          tx.order.findUnique({ where: { tenantId_clientRef: { tenantId: auth.tenant.id, clientRef: input.clientRef } }, include: ORDER_INCLUDE }),
        );
        if (o) return this.replayOrder(o, outletId);
      }
      throw e;
    }
  }

  private replayOrder(o: OrderFull, outletId: string) {
    if (o.outletId !== outletId) throw conflict('CLIENT_REF_REUSED', 'Referensi pesanan sudah dipakai di outlet lain');
    return { ...this.orderOut(o), replayed: true };
  }

  /** Next order number of the outlet's business day and a fresh unguessable code. */
  async allocate(tx: Tx, tenantId: string, outletId: string, timezone: string, at?: Date) {
    const bdate = businessDate(timezone, at);
    const [{ last_no }] = await tx.$queryRaw<{ last_no: number }[]>`
      INSERT INTO order_counters (tenant_id, outlet_id, business_date, last_no)
      VALUES (${tenantId}::uuid, ${outletId}::uuid, ${bdate}::date, 1)
      ON CONFLICT (outlet_id, business_date) DO UPDATE SET last_no = order_counters.last_no + 1
      RETURNING last_no`;
    return { bdate, number: last_no!, code: await this.newCode(tx, outletId) };
  }

  private async newCode(tx: Tx, outletId: string): Promise<string> {
    for (let attempt = 0; attempt < 8; attempt++) {
      let c = '';
      for (let i = 0; i < 6; i++) c += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
      if (!(await tx.order.findFirst({ where: { outletId, code: c }, select: { id: true } }))) return c;
    }
    throw new Error('could not allocate an order code');
  }

  async getOrder(auth: TenantAuth, id: string) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const o = await this.loadScoped(tx, auth, id);
      const out = await this.withLoyalty(tx, this.orderOut(o));
      // cost of goods is for people who see stock value, never for the till
      if (auth.device || !auth.tenant.permissions.includes('inventory.read')) return out;
      const estimate = o.items.reduce((a, i) => a + (i.status === 'cancelled' ? 0 : toNum(i.costEstimate)), 0);
      const taken = o.items.filter((i) => i.consumedAt);
      return {
        ...out,
        cogs: {
          estimate,
          actual: taken.length ? taken.reduce((a, i) => a + toNum(i.cost), 0) : null,
          lines: o.items.map((i) => ({ id: i.id, costEstimate: i.costEstimate === null ? null : toNum(i.costEstimate), cost: i.cost === null ? null : toNum(i.cost), consumedAt: i.consumedAt, recipe: i.recipe })),
        },
      };
    });
  }

  async listOrders(
    auth: TenantAuth,
    q: { page: number; pageSize: number; outletId?: string; q?: string; paymentStatus?: string; fulfillmentStatus?: string; from?: string; to?: string; offline?: 'synced' | 'flagged' },
    opts: { todayOnly?: boolean } = {},
  ) {
    const scope = auth.device ? [auth.device.outletId] : auth.tenant.allOutlets ? null : auth.tenant.outletIds;
    if (q.outletId && scope && !scope.includes(q.outletId)) throw forbidden('Outlet di luar akses Anda');
    return this.db.tenant(ctx(auth), async (tx) => {
      const outletFilter = q.outletId ? { outletId: q.outletId } : scope ? { outletId: { in: scope } } : {};
      let dateFilter = {};
      if (opts.todayOnly) {
        const outlet = auth.device ? await tx.outlet.findUnique({ where: { id: auth.device.outletId } }) : null;
        const d = businessDate(outlet?.timezone ?? 'Asia/Jakarta');
        dateFilter = { businessDate: new Date(`${d}T00:00:00Z`) };
      } else if (q.from || q.to) {
        dateFilter = { businessDate: { ...(q.from ? { gte: new Date(`${q.from}T00:00:00Z`) } : {}), ...(q.to ? { lte: new Date(`${q.to}T00:00:00Z`) } : {}) } };
      }
      const term = q.q?.trim().replace(/^#/, '');
      const search = term
        ? /^\d{1,6}$/.test(term)
          ? { OR: [{ number: Number(term) }, { code: term.toUpperCase() }] }
          : {
              OR: [
                { code: term.toUpperCase() },
                // the number on an offline receipt (K7QF-0012)
                ...(/^[A-Za-z0-9]{2,8}-\d{1,8}$/.test(term) ? [{ offlineRef: term.toUpperCase() }] : []),
                { customerName: { contains: term, mode: 'insensitive' as const } },
              ],
            }
        : {};
      const offline =
        q.offline === 'flagged'
          ? { syncReviewedAt: null, NOT: { syncFlags: { isEmpty: true } } }
          : q.offline === 'synced'
            ? { syncedAt: { not: null } }
            : {};
      const where = {
        ...outletFilter,
        ...dateFilter,
        ...search,
        ...(q.paymentStatus ? { paymentStatus: q.paymentStatus as any } : {}),
        ...(q.fulfillmentStatus ? { fulfillmentStatus: q.fulfillmentStatus as any } : {}),
        ...offline,
      };
      const [total, rows] = await Promise.all([
        tx.order.count({ where }),
        tx.order.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip: (q.page - 1) * q.pageSize,
          take: q.pageSize,
          include: { outlet: { select: { id: true, name: true, code: true } }, items: { orderBy: { position: 'asc' }, select: { name: true, qty: true } } },
        }),
      ]);
      return {
        total,
        page: q.page,
        pageSize: q.pageSize,
        items: rows.map((o) => ({
          id: o.id,
          number: o.number,
          code: o.code,
          channel: o.channel,
          outlet: o.outlet,
          type: o.type,
          tableLabel: o.tableLabel,
          customerName: o.customerName,
          paymentStatus: o.paymentStatus,
          fulfillmentStatus: o.fulfillmentStatus,
          sentToKitchenAt: o.sentToKitchenAt,
          total: toNum(o.total),
          paidTotal: toNum(o.paidTotal),
          refundedTotal: toNum(o.refundedTotal),
          itemSummary: o.items.map((i) => `${i.qty}× ${i.name}`).join(', '),
          createdAt: o.createdAt,
          offlineRef: o.offlineRef,
          syncFlags: o.syncFlags,
          syncReviewed: !!o.syncReviewedAt,
        })),
      };
    });
  }

  async voidOrder(auth: TenantAuth, id: string, reason: string, approver: Approver | undefined, meta: ActorMeta) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const o = await this.lockOrder(tx, auth, id);
      if (o.fulfillmentStatus === 'cancelled') return this.orderOut(await this.reload(tx, id));
      if (o.paidTotal > 0n) throw conflict('ORDER_HAS_PAYMENTS', 'Pesanan sudah dibayar. Gunakan refund, bukan batal.');
      const approvedBy = await this.approval.require(tx, auth, 'sales.void', o.outletId, approver);
      await tx.payment.updateMany({ where: { orderId: id, status: 'pending' }, data: { status: 'expired' } });
      await tx.order.update({ where: { id }, data: { fulfillmentStatus: 'cancelled', cancelledAt: new Date(), cancelReason: reason, cancelledBy: approvedBy } });
      await tx.orderItem.updateMany({ where: { orderId: id }, data: { status: 'cancelled' } });
      // the voucher use and the points traded come back
      await this.promos.release(tx, id);
      await this.loyalty.onCancelled(tx, id, auth.user.id);
      // items already made keep their stock movement; the cost is written off as waste
      const wasted = await this.ledger.wasteFromOrder(tx, { tenantId: auth.tenant.id, orderId: id, reason: 'voided', share: { num: 1, den: 1 }, userId: auth.user.id, note: reason });
      this.changed(tx, auth.tenant.id, o.outletId, id);
      await this.audit.log(tx, {
        tenantId: auth.tenant.id,
        actorUserId: auth.user.id,
        deviceId: auth.device?.id,
        action: 'order.voided',
        entityType: 'order',
        entityId: id,
        data: { reason, approvedBy, total: toNum(o.total), ...(wasted ? { wastedCost: wasted } : {}) },
        ip: meta.ip,
      });
      await this.outbox(tx, auth.tenant.id, 'order.cancelled', id, { reason });
      return this.orderOut(await this.reload(tx, id));
    });
  }

  async advanceFulfillment(auth: TenantAuth, id: string, to: FulfillmentStatus, meta: ActorMeta) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const o = await this.lockOrder(tx, auth, id);
      if (o.fulfillmentStatus === to) return this.orderOut(await this.reload(tx, id));
      if (!canAdvanceFulfillment(o.fulfillmentStatus, to)) throw conflict('INVALID_TRANSITION', 'Status pesanan tidak bisa diubah ke tahap itu');
      if (!o.sentToKitchenAt) throw conflict('NOT_SENT_TO_KITCHEN', 'Pesanan masuk antrean dapur setelah lunas');
      // the order-level button (POS without a KDS) moves every live item along with it
      const now = new Date();
      if (to === 'preparing') await tx.orderItem.updateMany({ where: { orderId: id, status: 'pending' }, data: { status: 'preparing', startedAt: now } });
      if (to === 'ready') {
        await tx.orderItem.updateMany({ where: { orderId: id, status: 'pending' }, data: { startedAt: now } });
        await tx.orderItem.updateMany({ where: { orderId: id, status: { in: ['pending', 'preparing'] } }, data: { status: 'ready', readyAt: now } });
      }
      await tx.order.update({ where: { id }, data: { fulfillmentStatus: to, ...(to === 'completed' ? { completedAt: now } : {}) } });
      // outlets that take stock when food is made: the order-level button made every live item
      if ((o.pricing as { stockTrigger?: string } | null)?.stockTrigger === 'on_prepare') await this.ledger.consumeOrder(tx, { tenantId: auth.tenant.id, orderId: id, userId: auth.user.id });
      await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, deviceId: auth.device?.id, action: `order.${to}`, entityType: 'order', entityId: id, ip: meta.ip });
      this.changed(tx, auth.tenant.id, o.outletId, id);
      await this.outbox(tx, auth.tenant.id, 'order.fulfillment_changed', id, { from: o.fulfillmentStatus, to });
      return this.orderOut(await this.reload(tx, id));
    });
  }

  // ================================================================ payments

  /**
   * Cash or gateway payment. The Idempotency-Key makes a retried request (double tap, timeout,
   * offline replay) return the first result instead of taking money twice.
   */
  async pay(auth: TenantAuth, orderId: string, key: string, body: { method: 'cash' | 'qris' | 'card' | 'ewallet' | 'va'; amount?: number }, meta: ActorMeta) {
    const replay = async () => {
      const p = await this.db.tenant(ctx(auth), (tx) => tx.payment.findUnique({ where: { tenantId_idempotencyKey: { tenantId: auth.tenant.id, idempotencyKey: key } } }));
      if (!p) return null;
      if (p.orderId !== orderId) throw conflict('IDEMPOTENCY_KEY_REUSED', 'Kunci idempoten sudah dipakai untuk pesanan lain');
      return this.getOrder(auth, orderId).then((order) => ({ payment: this.paymentOut(p), order, replayed: true }));
    };
    const first = await replay();
    if (first) return first;

    try {
      if (body.method === 'cash') return await this.payCash(auth, orderId, key, body.amount!, meta);
      return await this.payGateway(auth, orderId, key, body.method, body.amount, meta);
    } catch (e) {
      if (isUniqueViolation(e)) {
        const again = await replay();
        if (again) return again;
      }
      throw e;
    }
  }

  private async payCash(auth: TenantAuth, orderId: string, key: string, tendered: number, meta: ActorMeta) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const o = await this.lockOrder(tx, auth, orderId);
      // a concurrent request with the same key may have committed while we waited for the lock
      const dup = await tx.payment.findUnique({ where: { tenantId_idempotencyKey: { tenantId: auth.tenant.id, idempotencyKey: key } } });
      if (dup) {
        if (dup.orderId !== orderId) throw conflict('IDEMPOTENCY_KEY_REUSED', 'Kunci idempoten sudah dipakai untuk pesanan lain');
        return { payment: this.paymentOut(dup), order: await this.full(tx, orderId), replayed: true };
      }
      this.assertPayable(o);
      if (await tx.payment.findFirst({ where: { orderId, status: 'pending' }, select: { id: true } }))
        throw conflict('PAYMENT_PENDING', 'Ada pembayaran QRIS/kartu yang masih menunggu. Batalkan dulu sebelum menerima tunai.');
      const due = toNum(o.total) - toNum(o.paidTotal);
      const { applied, change } = settleCash(due, tendered);
      const p = await tx.payment.create({
        data: {
          tenantId: auth.tenant.id,
          orderId,
          idempotencyKey: key,
          method: 'cash',
          status: 'succeeded',
          amount: BigInt(applied),
          tendered: BigInt(tendered),
          change: BigInt(change),
          receivedBy: auth.user.id,
          deviceId: auth.device?.id ?? null,
          paidAt: new Date(),
        },
      });
      await this.applyPayment(tx, o, applied, auth.user.id);
      await this.audit.log(tx, {
        tenantId: auth.tenant.id,
        actorUserId: auth.user.id,
        deviceId: auth.device?.id,
        action: 'payment.cash_received',
        entityType: 'order',
        entityId: orderId,
        data: { paymentId: p.id, amount: applied, tendered, change },
        ip: meta.ip,
      });
      return { payment: this.paymentOut(p), order: await this.full(tx, orderId) };
    });
  }

  private async payGateway(auth: TenantAuth, orderId: string, key: string, method: 'qris' | 'card' | 'ewallet' | 'va', amount: number | undefined, meta: ActorMeta) {
    // 1) reserve a pending payment row (short transaction)
    let provider!: NonNullable<Awaited<ReturnType<GatewayService['forTenant']>>>['provider'];
    const pending = await this.db.tenant(ctx(auth), async (tx) => {
      const g = await this.gateway.forTenant(tx);
      if (!g || !g.provider.methods.includes(method))
        throw conflict('GATEWAY_NOT_CONFIGURED', 'Payment gateway belum diatur untuk bisnis ini. Saat ini hanya tunai yang bisa diterima.');
      provider = g.provider;
      const o = await this.lockOrder(tx, auth, orderId);
      this.assertPayable(o);
      if (await tx.payment.findFirst({ where: { orderId, status: 'pending' }, select: { id: true } }))
        throw conflict('PAYMENT_PENDING', 'Masih ada pembayaran yang menunggu konfirmasi');
      const due = toNum(o.total) - toNum(o.paidTotal);
      const charge = amount ?? due;
      if (charge > due) throw badRequest('AMOUNT_EXCEEDS_DUE', 'Nominal melebihi sisa tagihan');
      const p = await tx.payment.create({
        data: { tenantId: auth.tenant.id, orderId, idempotencyKey: key, method, provider: provider.code, status: 'pending', amount: BigInt(charge), receivedBy: auth.user.id, deviceId: auth.device?.id ?? null },
      });
      return { p, code: o.code };
    });
    // 2) ask the provider outside any DB transaction
    let c;
    try {
      c = await provider.createCharge({ paymentId: pending.p.id, orderCode: pending.code, amount: toNum(pending.p.amount), method });
    } catch (e) {
      await this.db.tenant(ctx(auth), (tx) => tx.payment.update({ where: { id: pending.p.id }, data: { status: 'failed' } }));
      throw new AppError(HttpStatus.BAD_GATEWAY, 'GATEWAY_ERROR', 'Gateway pembayaran tidak merespons. Coba lagi atau terima tunai.');
    }
    // 3) store the provider reference
    return this.db.tenant(ctx(auth), async (tx) => {
      const p = await tx.payment.update({
        where: { id: pending.p.id },
        data: { providerRef: c.providerRef, providerData: { display: c.display, expiresAt: c.expiresAt } },
      });
      await this.audit.log(tx, {
        tenantId: auth.tenant.id,
        actorUserId: auth.user.id,
        deviceId: auth.device?.id,
        action: 'payment.gateway_requested',
        entityType: 'order',
        entityId: orderId,
        data: { paymentId: p.id, method, amount: toNum(p.amount), provider: provider.code },
        ip: meta.ip,
      });
      return { payment: this.paymentOut(p), order: this.orderOut(await this.reload(tx, orderId)) };
    });
  }

  /**
   * A guest pays a self-order from their phone (QRIS / e-wallet through the business's gateway). Opening the
   * page again shows the payment already waiting instead of creating another one. The webhook settles it.
   */
  async guestCharge(tenantId: string, orderId: string, method: 'qris' | 'ewallet', ip?: string) {
    let provider!: NonNullable<Awaited<ReturnType<GatewayService['forTenant']>>>['provider'];
    const pending = await this.db.tenant({ tenantId }, async (tx) => {
      const g = await this.gateway.forTenant(tx);
      if (!g || !g.provider.methods.includes(method)) throw conflict('GATEWAY_NOT_CONFIGURED', 'Pembayaran online belum tersedia. Silakan bayar di kasir.');
      provider = g.provider;
      await tx.$queryRaw`SELECT id FROM orders WHERE id = ${orderId}::uuid FOR UPDATE`;
      const o = await tx.order.findUniqueOrThrow({ where: { id: orderId } });
      this.assertPayable(o);
      const waiting = await tx.payment.findFirst({ where: { orderId, status: 'pending' } });
      if (waiting) return { waiting };
      const p = await tx.payment.create({
        data: {
          tenantId,
          orderId,
          idempotencyKey: `guest:${orderId}:${Date.now()}`,
          method,
          provider: provider.code,
          status: 'pending',
          amount: BigInt(toNum(o.total) - toNum(o.paidTotal)),
          receivedBy: null,
        },
      });
      return { p, code: o.code };
    });
    if ('waiting' in pending && pending.waiting) return this.paymentOut(pending.waiting);
    const { p, code } = pending as { p: Prisma.PaymentGetPayload<object>; code: string };
    let c;
    try {
      c = await provider.createCharge({ paymentId: p.id, orderCode: code, amount: toNum(p.amount), method });
    } catch {
      await this.db.tenant({ tenantId }, (tx) => tx.payment.update({ where: { id: p.id }, data: { status: 'failed' } }));
      throw new AppError(HttpStatus.BAD_GATEWAY, 'GATEWAY_ERROR', 'Pembayaran online sedang gangguan. Silakan bayar di kasir.');
    }
    return this.db.tenant({ tenantId }, async (tx) => {
      const upd = await tx.payment.update({ where: { id: p.id }, data: { providerRef: c.providerRef, providerData: { display: c.display, expiresAt: c.expiresAt } } });
      await this.audit.log(tx, { tenantId, action: 'payment.guest_requested', entityType: 'order', entityId: orderId, data: { paymentId: p.id, method, amount: toNum(p.amount), provider: provider.code }, ip });
      const o = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { outletId: true } });
      this.changed(tx, tenantId, o.outletId, orderId);
      return this.paymentOut(upd);
    });
  }

  async getPayment(auth: TenantAuth, id: string) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const p = await tx.payment.findUnique({ where: { id } });
      if (!p) throw notFound('Pembayaran');
      await this.loadScoped(tx, auth, p.orderId); // outlet scope check
      return this.paymentOut(p);
    });
  }

  /** Stop waiting for a gateway payment at the till. A late "paid" webhook for it is flagged for review, not applied. */
  async cancelPendingPayment(auth: TenantAuth, id: string, meta: ActorMeta) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const p = await tx.payment.findUnique({ where: { id } });
      if (!p) throw notFound('Pembayaran');
      await this.lockOrder(tx, auth, p.orderId);
      const cur = await tx.payment.findUniqueOrThrow({ where: { id } });
      if (cur.status !== 'pending') return this.paymentOut(cur);
      const upd = await tx.payment.update({ where: { id }, data: { status: 'expired' } });
      await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, deviceId: auth.device?.id, action: 'payment.cancelled', entityType: 'order', entityId: p.orderId, data: { paymentId: id }, ip: meta.ip });
      const ord = await tx.order.findUniqueOrThrow({ where: { id: p.orderId }, select: { outletId: true } });
      this.changed(tx, auth.tenant.id, ord.outletId, p.orderId);
      return this.paymentOut(upd);
    });
  }

  /**
   * Signed gateway callback. Runs without a user: the payment is found by provider reference
   * with the system role, then all changes happen in that payment's tenant under RLS.
   */
  async applyWebhook(gateway: { tenantId: string; provider: string }, ev: WebhookEvent): Promise<string> {
    const providerCode = gateway.provider;
    if (!/^[0-9a-f-]{36}$/i.test(ev.reference)) return 'unknown_payment';
    // the reference is our payment id; it must belong to the tenant that owns this gateway
    const p = await this.db.system.payment.findFirst({ where: { id: ev.reference, tenantId: gateway.tenantId, provider: providerCode } });
    if (!p) return 'unknown_payment';
    if (ev.status === 'pending') return 'ignored';
    return this.db.tenant({ tenantId: p.tenantId }, async (tx) => {
      await tx.$queryRaw`SELECT id FROM orders WHERE id = ${p.orderId}::uuid FOR UPDATE`;
      const cur = await tx.payment.findUniqueOrThrow({ where: { id: p.id } });
      const o = await tx.order.findUniqueOrThrow({ where: { id: p.orderId } });
      if (cur.status !== 'pending') {
        if (cur.status === 'succeeded' && ev.status === 'succeeded') return 'already_applied';
        await this.audit.log(tx, { tenantId: p.tenantId, action: 'payment.late_event', entityType: 'order', entityId: p.orderId, data: { paymentId: p.id, current: cur.status, event: ev.status } });
        return 'needs_review';
      }
      if (ev.status !== 'succeeded') {
        await tx.payment.update({ where: { id: p.id }, data: { status: ev.status === 'expired' ? 'expired' : 'failed' } });
        if (o.paidTotal === 0n) await tx.order.update({ where: { id: o.id }, data: { paymentStatus: 'failed' } });
        await this.audit.log(tx, { tenantId: p.tenantId, action: `payment.${ev.status}`, entityType: 'order', entityId: p.orderId, data: { paymentId: p.id } });
        return ev.status;
      }
      if (BigInt(ev.amount) !== cur.amount) {
        await this.audit.log(tx, { tenantId: p.tenantId, action: 'payment.amount_mismatch', entityType: 'order', entityId: p.orderId, data: { paymentId: p.id, expected: toNum(cur.amount), got: ev.amount } });
        return 'amount_mismatch';
      }
      if (o.fulfillmentStatus === 'cancelled' || toNum(o.paidTotal) + ev.amount > toNum(o.total)) {
        await tx.payment.update({ where: { id: p.id }, data: { status: 'succeeded', paidAt: new Date() } });
        await this.audit.log(tx, { tenantId: p.tenantId, action: 'payment.overpaid_needs_review', entityType: 'order', entityId: p.orderId, data: { paymentId: p.id, amount: ev.amount } });
        return 'needs_review';
      }
      await tx.payment.update({ where: { id: p.id }, data: { status: 'succeeded', paidAt: new Date() } });
      await this.applyPayment(tx, o, ev.amount);
      await this.audit.log(tx, { tenantId: p.tenantId, action: 'payment.gateway_succeeded', entityType: 'order', entityId: p.orderId, data: { paymentId: p.id, amount: ev.amount, provider: providerCode } });
      return 'applied';
    });
  }

  // ================================================================ refunds

  async refund(auth: TenantAuth, orderId: string, key: string, body: { amount: number; reason: string; approver?: Approver }, meta: ActorMeta) {
    const replay = () =>
      this.db.tenant(ctx(auth), (tx) => tx.refund.findFirst({ where: { idempotencyKey: { startsWith: `${key}:` } }, select: { orderId: true } }));
    const prior = await replay();
    if (prior) {
      if (prior.orderId !== orderId) throw conflict('IDEMPOTENCY_KEY_REUSED', 'Kunci idempoten sudah dipakai untuk pesanan lain');
      return { order: await this.getOrder(auth, orderId), replayed: true };
    }
    try {
      return await this.db.tenant(ctx(auth), async (tx) => {
        const o = await this.lockOrder(tx, auth, orderId);
        const refundable = toNum(o.paidTotal) - toNum(o.refundedTotal);
        if (refundable <= 0) throw conflict('NOTHING_TO_REFUND', 'Tidak ada pembayaran yang bisa direfund');
        if (body.amount > refundable) throw badRequest('REFUND_TOO_LARGE', `Maksimal refund ${refundable}`, { refundable });
        const approvedBy = await this.approval.require(tx, auth, 'sales.refund', o.outletId, body.approver);

        // Take the refund from succeeded payments, newest first. Gateway refunds need the provider's
        // refund API, which arrives with the chosen gateway; until then only cash can be refunded.
        const payments = await tx.payment.findMany({ where: { orderId, status: 'succeeded' }, include: { refunds: true }, orderBy: { createdAt: 'desc' } });
        let left = body.amount;
        const parts: { paymentId: string; amount: number; method: (typeof payments)[number]['method'] }[] = [];
        for (const p of payments) {
          if (left === 0) break;
          const avail = toNum(p.amount) - p.refunds.reduce((a, r) => a + toNum(r.amount), 0);
          if (avail <= 0) continue;
          if (p.method !== 'cash') throw conflict('GATEWAY_REFUND_UNSUPPORTED', 'Refund pembayaran non-tunai menunggu integrasi gateway');
          const take = Math.min(avail, left);
          parts.push({ paymentId: p.id, amount: take, method: p.method });
          left -= take;
        }
        if (left > 0) throw conflict('NOTHING_TO_REFUND', 'Sisa pembayaran tidak cukup untuk refund ini');
        for (const [i, part] of parts.entries())
          await tx.refund.create({
            data: {
              tenantId: auth.tenant.id,
              orderId,
              paymentId: part.paymentId,
              idempotencyKey: `${key}:${i}`,
              amount: BigInt(part.amount),
              method: part.method,
              reason: body.reason,
              approvedBy,
              createdBy: auth.user.id,
              deviceId: auth.device?.id ?? null,
            },
          });
        const refundedTotal = toNum(o.refundedTotal) + body.amount;
        const status = derivePaymentStatus(toNum(o.total), toNum(o.paidTotal), refundedTotal);
        await tx.order.update({ where: { id: orderId }, data: { refundedTotal: BigInt(refundedTotal), paymentStatus: status } });
        // points earned on the refunded share go back (Phase 6)
        const firstRefund = await tx.refund.findFirst({ where: { idempotencyKey: `${key}:0` }, select: { id: true } });
        await this.loyalty.onRefund(tx, orderId, firstRefund!.id, body.amount, auth.user.id);
        // a refund never puts ingredients back on the shelf: what was made is written off as waste
        await this.ledger.wasteFromOrder(tx, { tenantId: auth.tenant.id, orderId, reason: 'returned', share: { num: body.amount, den: toNum(o.total) }, userId: auth.user.id, note: body.reason });
        await this.audit.log(tx, {
          tenantId: auth.tenant.id,
          actorUserId: auth.user.id,
          deviceId: auth.device?.id,
          action: 'order.refunded',
          entityType: 'order',
          entityId: orderId,
          data: { amount: body.amount, reason: body.reason, approvedBy, status },
          ip: meta.ip,
        });
        await this.outbox(tx, auth.tenant.id, 'order.refunded', orderId, { amount: body.amount, status });
        const after = await this.reload(tx, orderId);
        this.changed(tx, auth.tenant.id, after.outletId, orderId);
        return { order: this.orderOut(after) };
      });
    } catch (e) {
      if (isUniqueViolation(e) && (await replay())) return { order: await this.getOrder(auth, orderId), replayed: true };
      throw e;
    }
  }

  // ================================================================ cart pricing (shared with self-order)

  /** Validates the lines against the outlet's live menu and prices them with the outlet's rules. */
  async priceCart(tx: Tx, outletId: string, cart: CartInput, promo?: PromoInput) {
    const settings = await this.menu.settings(tx, outletId);
    const products = new Map((await this.menu.products(tx, outletId, [...new Set(cart.lines.map((l) => l.productId))])).map((p) => [p.id, p]));
    const lines = cart.lines.map((l, i) => {
      const p = products.get(l.productId);
      if (!p) throw badRequest('PRODUCT_NOT_SOLD_HERE', 'Menu tidak dijual di outlet ini', { lineIndex: i });
      if (!p.isAvailable) throw conflict('PRODUCT_SOLD_OUT', `${p.name} sedang habis`);
      const sel = resolveSelection(p.price, p.groups, l.optionIds);
      if (sel.problems.length) throw badRequest('INVALID_MODIFIERS', `${p.name}: ${problemMessage(sel.problems[0]!)}`, { lineIndex: i, problems: sel.problems });
      return { p, l, sel };
    });
    let promoIn = null;
    if (promo) {
      const ctx = this.promos.context({ outletId, timezone: promo.timezone, channel: promo.channel, type: cart.type, member: promo.member, voucherPromoId: promo.voucher?.rule.id });
      let rules = await this.promos.activeRules(tx, ctx.clock.date);
      // the voucher's own dates narrow its promotion
      if (promo.voucher) rules = [...rules.filter((r) => r.id !== promo.voucher!.rule.id), promo.voucher.rule];
      const r = promo.reward;
      const reward: RewardApply | null = r ? { id: r.id, name: r.name, kind: r.kind, value: toNum(r.value), productId: r.productId } : null;
      promoIn = { rules, ctx, lines: lines.map(({ p }) => ({ productId: p.id, categoryId: p.categoryId })), reward };
    }
    try {
      const priced = priceOrder(
        { type: cart.type, discount: cart.discount, lines: lines.map(({ l, sel }) => ({ unitPrice: sel.unitPrice, qty: l.qty, discount: l.discount })), promo: promoIn },
        settings,
      );
      if (promo?.voucher && promoIn && !priced.promotions.some((x) => x.voucher)) {
        const bases = priced.lines.map((pl) => pl.gross - pl.itemDiscount);
        throw this.promos.explain(
          promo.voucher.rule,
          promoIn.ctx,
          lines.map(({ p, l, sel }, i) => ({ productId: p.id, categoryId: p.categoryId, unitPrice: sel.unitPrice, qty: l.qty, base: bases[i]! })),
          priced.subtotal,
        );
      }
      return { settings, lines, priced };
    } catch (e) {
      if (e instanceof PricingError) throw badRequest(e.code, e.message, { lineIndex: e.lineIndex });
      throw e;
    }
  }

  assertTotal(serverTotal: number, shownTotal: number) {
    if (serverTotal !== shownTotal)
      throw new AppError(HttpStatus.CONFLICT, 'TOTAL_MISMATCH', 'Total di layar berbeda dengan server. Muat ulang menu lalu coba lagi.', {
        serverTotal,
        posTotal: shownTotal,
      });
  }

  /** Records what took money off the order, takes the voucher use and the points traded (same transaction). */
  async savePromotions(
    tx: Tx,
    a: { tenantId: string; orderId: string; customerId: string | null; userId: string | null },
    priced: Priced['priced'],
    voucher: VoucherHit | null,
    reward: { id: string; name: string; pointsCost: number } | null,
  ) {
    const pos = (ls: number[]) => ls.map((amount, position) => ({ position, amount })).filter((x) => x.amount > 0);
    for (const p of priced.promotions)
      await tx.orderPromotion.create({
        data: {
          tenantId: a.tenantId,
          orderId: a.orderId,
          source: 'promotion',
          promotionId: p.promotionId,
          voucherId: p.voucher ? voucher!.voucherId : null,
          name: p.voucher ? `${p.name} (${voucher!.code})` : p.name,
          amount: BigInt(p.amount),
          lines: pos(p.lines),
        },
      });
    if (priced.reward && reward) {
      await tx.orderPromotion.create({
        data: { tenantId: a.tenantId, orderId: a.orderId, source: 'reward', rewardId: reward.id, name: `${reward.name} (${reward.pointsCost} poin)`, amount: BigInt(priced.reward.amount), lines: pos(priced.reward.lines) },
      });
      await this.loyalty.redeem(tx, { tenantId: a.tenantId, customerId: a.customerId!, orderId: a.orderId, rewardId: reward.id, points: reward.pointsCost, userId: a.userId });
    }
    const v = priced.promotions.find((p) => p.voucher);
    if (voucher && v) await this.promos.consume(tx, { voucherId: voucher.voucherId, perCustomerLimit: voucher.row.perCustomerLimit }, a.orderId, a.customerId, v.amount);
  }

  pricingSnapshot(priced: Priced['priced'], settings: Priced['settings']) {
    return { ...priced.applied, kitchenTrigger: settings.kitchenTrigger, stockTrigger: settings.stockTrigger, receiptHeader: settings.receiptHeader, receiptFooter: settings.receiptFooter };
  }

  /** Order lines with the recipe in force right now and its estimated cost of goods (Phase 4). */
  async orderItems(tx: Tx, tenantId: string, outletId: string, type: OrderCreateInput['type'], p: ItemInput) {
    const snaps = await this.recipes.snapshot(
      tx,
      tenantId,
      outletId,
      type,
      p.lines.map(({ l, sel }) => ({ productId: l.productId, optionIds: sel.modifiers.map((m) => m.optionId), qty: l.qty })),
    );
    return this.itemRows(p).map((row, i) => {
      const s = snaps[i]!;
      return {
        ...row,
        recipe: s.recipe ? (s.recipe as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
        recipeVersionId: s.recipeVersionId,
        costEstimate: s.costEstimate === null ? null : BigInt(s.costEstimate),
      };
    });
  }

  itemRows({ lines, priced }: ItemInput) {
    return lines.map(({ p, l, sel }, i) => {
      const pl = priced.lines[i]!;
      return {
        // tenant_id comes from the order through the composite (tenant_id, order_id) key
        productId: p.id,
        position: i,
        name: p.name,
        sku: p.sku,
        basePrice: BigInt(p.price),
        unitPrice: BigInt(sel.unitPrice),
        qty: l.qty,
        modifiers: sel.modifiers as unknown as Prisma.InputJsonValue,
        note: l.note ?? null,
        discountType: l.discount?.type ?? null,
        discountValue: l.discount ? BigInt(l.discount.value) : null,
        gross: BigInt(pl.gross),
        itemDiscount: BigInt(pl.itemDiscount),
        promoDiscount: BigInt(pl.promoDiscount),
        orderDiscount: BigInt(pl.orderDiscount),
        net: BigInt(pl.net),
        service: BigInt(pl.service),
        tax: BigInt(pl.tax),
        total: BigInt(pl.total),
      };
    });
  }

  // ================================================================ helpers

  private assertPayable(o: { fulfillmentStatus: string; total: bigint; paidTotal: bigint; refundedTotal: bigint; expiresAt: Date | null }) {
    if (o.fulfillmentStatus === 'cancelled') throw conflict('ORDER_CANCELLED', 'Pesanan sudah dibatalkan');
    if (o.expiresAt && o.paidTotal === 0n && o.expiresAt <= new Date())
      throw conflict('ORDER_EXPIRED', 'Pesanan self-order ini sudah kedaluwarsa. Buat ulang pesanannya di kasir.');
    if (o.refundedTotal > 0n) throw conflict('ORDER_REFUNDED', 'Pesanan sudah direfund');
    if (o.paidTotal >= o.total) throw conflict('ALREADY_PAID', 'Pesanan sudah lunas');
  }

  /**
   * Adds money to the order and moves it to the kitchen queue when it becomes fully paid. Outlets that
   * take stock on payment (coffee bar without a KDS) take the ingredients out here, in the same transaction.
   */
  async applyPayment(tx: Tx, o: { id: string; tenantId: string; outletId: string; total: bigint; paidTotal: bigint; sentToKitchenAt: Date | null; pricing: unknown }, amount: number, userId?: string | null) {
    const paid = toNum(o.paidTotal) + amount;
    const status = derivePaymentStatus(toNum(o.total), paid, 0);
    const snap = (o.pricing as { kitchenTrigger?: string; stockTrigger?: string } | null) ?? {};
    const trigger = snap.kitchenTrigger ?? 'on_paid';
    const toKitchen = status === 'paid' && !o.sentToKitchenAt && trigger === 'on_paid';
    await tx.order.update({ where: { id: o.id }, data: { paidTotal: BigInt(paid), paymentStatus: status, ...(toKitchen ? { sentToKitchenAt: new Date() } : {}) } });
    if (toKitchen) await this.kitchen.route(tx, o.id);
    if (status === 'paid' && (snap.stockTrigger ?? 'on_paid') === 'on_paid') await this.ledger.consumeOrder(tx, { tenantId: o.tenantId, orderId: o.id, userId });
    if (status === 'paid') await this.loyalty.onPaid(tx, o.id, userId);
    this.changed(tx, o.tenantId, o.outletId, o.id);
    if (status === 'paid') await this.outbox(tx, o.tenantId, 'order.paid', o.id, { total: toNum(o.total) });
  }

  async lockOrder(tx: Tx, auth: TenantAuth, id: string) {
    await tx.$queryRaw`SELECT id FROM orders WHERE id = ${id}::uuid FOR UPDATE`;
    const o = await tx.order.findUnique({ where: { id } });
    if (!o || !this.inScope(auth, o.outletId)) throw notFound('Pesanan');
    return o;
  }

  private async loadScoped(tx: Tx, auth: TenantAuth, id: string) {
    const o = await tx.order.findUnique({ where: { id }, include: ORDER_INCLUDE });
    if (!o || !this.inScope(auth, o.outletId)) throw notFound('Pesanan');
    return o;
  }

  reload(tx: Tx, id: string) {
    return tx.order.findUniqueOrThrow({ where: { id }, include: ORDER_INCLUDE });
  }

  /** The order as the POS shows it, with the member's points for this order. */
  async full(tx: Tx, id: string) {
    return this.withLoyalty(tx, this.orderOut(await this.reload(tx, id)));
  }

  async withLoyalty<T extends { id: string; customer: { id: string } | null }>(tx: Tx, out: T) {
    if (!out.customer) return { ...out, loyalty: null };
    const entries = await tx.loyaltyEntry.findMany({ where: { orderId: out.id, customerId: out.customer.id }, select: { kind: true, points: true } });
    const sum = (k: string[]) => entries.filter((e) => k.includes(e.kind)).reduce((a, e) => a + e.points, 0);
    return { ...out, loyalty: { earned: sum(['earn', 'referral']), redeemed: -sum(['redeem']), returned: sum(['redeem_reversal']), clawedBack: -sum(['clawback']) } };
  }

  private inScope(auth: TenantAuth, outletId: string) {
    if (auth.device) return auth.device.outletId === outletId;
    return auth.tenant.allOutlets || auth.tenant.outletIds.includes(outletId);
  }

  outbox(tx: Tx, tenantId: string, type: string, aggregateId: string, payload: Prisma.InputJsonValue) {
    return tx.outboxEvent.create({ data: { tenantId, type, aggregateId, payload } });
  }

  paymentOut(p: { id: string; method: string; provider: string | null; status: string; amount: bigint; tendered: bigint | null; change: bigint | null; providerData: unknown; paidAt: Date | null; createdAt: Date }) {
    return {
      id: p.id,
      method: p.method,
      provider: p.provider,
      status: p.status,
      amount: toNum(p.amount),
      tendered: p.tendered === null ? null : toNum(p.tendered),
      change: p.change === null ? null : toNum(p.change),
      display: (p.providerData as { display?: unknown } | null)?.display ?? null,
      expiresAt: (p.providerData as { expiresAt?: string } | null)?.expiresAt ?? null,
      paidAt: p.paidAt,
      createdAt: p.createdAt,
    };
  }

  orderOut(o: OrderFull) {
    return {
      id: o.id,
      number: o.number,
      code: o.code,
      channel: o.channel,
      outlet: o.outlet,
      businessDate: o.businessDate.toISOString().slice(0, 10),
      type: o.type,
      tableLabel: o.tableLabel,
      tableId: o.tableId,
      tableSessionId: o.tableSessionId,
      customerName: o.customerName,
      customerPhone: o.customerPhone,
      customer: o.customer
        ? { id: o.customer.id, name: o.customer.name, phone: maskPhone(o.customer.phone), points: o.customer.pointsBalance, tier: o.customer.tier?.name ?? null, tierColor: o.customer.tier?.color ?? null }
        : null,
      note: o.note,
      expiresAt: o.expiresAt,
      paymentStatus: o.paymentStatus,
      fulfillmentStatus: o.fulfillmentStatus,
      sentToKitchenAt: o.sentToKitchenAt,
      gross: toNum(o.gross),
      itemDiscount: toNum(o.itemDiscount),
      subtotal: toNum(o.subtotal),
      promoDiscount: toNum(o.promoDiscount),
      promotions: o.promotions.map((p) => ({ source: p.source, promotionId: p.promotionId, rewardId: p.rewardId, voucher: !!p.voucherId, name: p.name, amount: toNum(p.amount) })),
      orderDiscount: toNum(o.orderDiscount),
      orderDiscountRule: o.orderDiscountType ? { type: o.orderDiscountType, value: toNum(o.orderDiscountValue) } : null,
      net: toNum(o.net),
      service: toNum(o.service),
      tax: toNum(o.tax),
      total: toNum(o.total),
      paidTotal: toNum(o.paidTotal),
      refundedTotal: toNum(o.refundedTotal),
      due: Math.max(0, toNum(o.total) - toNum(o.paidTotal)),
      pricing: o.pricing,
      completedAt: o.completedAt,
      cancelledAt: o.cancelledAt,
      cancelReason: o.cancelReason,
      createdAt: o.createdAt,
      // Phase 8: a cash sale the till made offline and sent later
      offline: o.syncedAt
        ? { ref: o.offlineRef, syncedAt: o.syncedAt, flags: o.syncFlags, info: o.syncInfo, reviewedAt: o.syncReviewedAt, reviewedBy: o.syncReviewedBy }
        : null,
      items: o.items.map((i) => ({
        status: i.status,
        stationId: i.stationId,
        id: i.id,
        productId: i.productId,
        name: i.name,
        sku: i.sku,
        qty: i.qty,
        unitPrice: toNum(i.unitPrice),
        modifiers: i.modifiers,
        note: i.note,
        discountRule: i.discountType ? { type: i.discountType, value: toNum(i.discountValue) } : null,
        gross: toNum(i.gross),
        itemDiscount: toNum(i.itemDiscount),
        promoDiscount: toNum(i.promoDiscount),
        orderDiscount: toNum(i.orderDiscount),
        net: toNum(i.net),
        service: toNum(i.service),
        tax: toNum(i.tax),
        total: toNum(i.total),
      })),
      payments: o.payments.map((p) => this.paymentOut(p)),
      refunds: o.refunds.map((r) => ({ id: r.id, amount: toNum(r.amount), method: r.method, reason: r.reason, createdAt: r.createdAt })),
    };
  }
}
