import { mediaUrl } from '../../common/media-url';
import { randomBytes } from 'node:crypto';
import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import type { SelfOrderCreateInput } from '@tenant-os/contracts';
import { clockAt } from '@tenant-os/domain';
import type { Prisma, Tx } from '@tenant-os/db';
import { canAccessOutlet, outletScope, type TenantAuth } from '../../common/auth-context';
import { badRequest, conflict, forbidden, notFound, tooMany } from '../../common/errors';
import { toNum } from '../../common/money';
import { CONFIG, type AppConfig } from '../../config';
import { DbService } from '../../infra/db.service';
import { RealtimeService } from '../../infra/realtime.service';
import { RateLimiter, RedisService } from '../../infra/redis.service';
import { AuditService } from '../audit/audit.service';
import { MenuService } from '../catalog/menu.service';
import { LoyaltyService } from '../customers/loyalty.service';
import { PromotionService } from '../customers/promotions.service';
import { ReviewsService } from '../customers/reviews.service';
import { GatewayService } from '../sales/gateway.service';
import { KitchenService } from '../operations/kitchen.service';
import { isUniqueViolation, SalesService } from '../sales/sales.service';

export const EXPIRED_REASON = 'Kedaluwarsa: tidak dibayar di kasir';
/** Once the cashier has the guest's order open, it may not expire under their hands. */
const HOLD_MS = 10 * 60_000;
/** A point may not flood the cashier's queue with unpaid orders. */
const MAX_OPEN_PER_POINT = 30;

const ctx = (a: TenantAuth) => ({ tenantId: a.tenant.id, userId: a.user.id });
const newToken = (bytes: number) => randomBytes(bytes).toString('base64url');
const maskPhone = (p: string | null) => (p ? `${p.slice(0, 4)}••••${p.slice(-3)}` : null);

const TRACK_INCLUDE = {
  items: { orderBy: { position: 'asc' as const }, select: { id: true, name: true, qty: true, modifiers: true, note: true, status: true, position: true, productId: true } },
  outlet: { select: { name: true, address: true } },
  promotions: { orderBy: { createdAt: 'asc' as const }, select: { name: true, amount: true } },
  payments: { where: { status: { in: ['pending' as const] } }, orderBy: { createdAt: 'desc' as const }, take: 1 },
};
type TrackOrder = Prisma.OrderGetPayload<{ include: typeof TRACK_INCLUDE }>;

export type Stage = 'awaiting_payment' | 'queued' | 'preparing' | 'ready' | 'completed' | 'expired' | 'cancelled';

/**
 * Guests order from a QR code (one per table, or one counter code per outlet) and pay at the
 * cashier. The QR carries an unguessable point token; it can read the menu and place orders,
 * never read orders. Each order gets its own secret tracking token for the guest's status page
 * and a short code the cashier types or scans to find it.
 */
@Injectable()
export class SelfOrderService implements OnApplicationBootstrap, OnApplicationShutdown {
  private timer?: NodeJS.Timeout;
  private readonly log = new Logger('SelfOrder');

  constructor(
    @Inject(CONFIG) private readonly cfg: AppConfig,
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly menu: MenuService,
    private readonly sales: SalesService,
    private readonly kitchen: KitchenService,
    private readonly rt: RealtimeService,
    private readonly limiter: RateLimiter,
    private readonly redis: RedisService,
    private readonly promos: PromotionService,
    private readonly loyalty: LoyaltyService,
    private readonly reviews: ReviewsService,
    private readonly gateway: GatewayService,
  ) {}

  onApplicationBootstrap() {
    if (!this.cfg.SELF_ORDER_SWEEP_MS) return;
    this.timer = setInterval(() => void this.sweep().catch((e) => this.log.error(e)), this.cfg.SELF_ORDER_SWEEP_MS);
    this.timer.unref();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  // ================================================================ guest (public)

  private async limit(key: string, max: number, windowSec: number) {
    const n = await this.limiter.hit(key, windowSec);
    if (n > max) throw tooMany(windowSec);
  }

  /** Active point by its token; a wrong token counts against the caller's IP (token guessing). */
  private async point(token: string, ip: string) {
    const failKey = `so:bad:${ip}`;
    await this.limiter.assertAllowed(failKey, 30);
    const p = /^[A-Za-z0-9_-]{20,64}$/.test(token) ? await this.db.system.selfOrderPoint.findUnique({ where: { token } }) : null;
    if (!p || p.revokedAt) {
      await this.limiter.hit(failKey, 15 * 60);
      throw notFound('Kode QR');
    }
    return p;
  }

  private async context(tx: Tx, p: { outletId: string; tableId: string | null; tenantId: string }) {
    const [outlet, tenant, table, settings] = await Promise.all([
      tx.outlet.findUnique({ where: { id: p.outletId }, select: { id: true, name: true, address: true, status: true, timezone: true } }),
      tx.tenant.findUnique({ where: { id: p.tenantId }, select: { name: true, brandColor: true, status: true, logoKey: true, coverKey: true } }),
      p.tableId ? tx.diningTable.findUnique({ where: { id: p.tableId }, select: { id: true, label: true, status: true } }) : null,
      this.menu.settings(tx, p.outletId),
    ]);
    if (!outlet || outlet.status !== 'active' || !tenant || tenant.status !== 'active' || (p.tableId && (!table || table.status !== 'active')))
      throw notFound('Kode QR');
    if (!settings.selfOrderEnabled) throw conflict('SELF_ORDER_OFF', 'Pemesanan lewat QR sedang tidak aktif di outlet ini. Silakan pesan di kasir.');
    // online payment needs the business's gateway with QRIS or e-wallet, and the outlet must allow it
    const g = settings.selfOrderPayOnline ? await this.gateway.forTenant(tx) : null;
    const payOnline = !!g && settings.kitchenTrigger === 'on_paid' && (g.provider.methods.includes('qris') || g.provider.methods.includes('ewallet'));
    const orderTypes: ('dine_in' | 'takeaway')[] = table ? ['dine_in'] : settings.selfOrderTakeaway ? ['dine_in', 'takeaway'] : ['dine_in'];
    return { outlet, tenant, table, settings, orderTypes, payOnline, payMethods: g ? g.provider.methods.filter((m) => m === 'qris' || m === 'ewallet') : [] };
  }

  // Guests in one café often share the venue Wi-Fi's public IP, so per-IP limits are generous and
  // the tighter limits are per QR point and per order.
  async publicMenu(token: string, ip: string) {
    await this.limit(`so:menu:${ip}`, 300, 60);
    const p = await this.point(token, ip);
    return this.db.tenant({ tenantId: p.tenantId }, async (tx) => {
      const c = await this.context(tx, p);
      const today = clockAt(new Date(), c.outlet.timezone).date;
      const [categories, products, promotions, loyalty, ratings] = await Promise.all([
        tx.category.findMany({ where: { status: 'active' }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], select: { id: true, name: true } }),
        this.menu.products(tx, p.outletId),
        this.promos.rulesFor(tx, p.outletId, 'self_order', today, { guest: true }),
        this.loyalty.settings(tx),
        this.reviews.ratings(tx, p.outletId),
      ]);
      const s = c.settings;
      return {
        business: { name: c.tenant.name, brandColor: c.tenant.brandColor, logoUrl: mediaUrl(c.tenant.logoKey, true), coverUrl: mediaUrl(c.tenant.coverKey) },
        outlet: { name: c.outlet.name, address: c.outlet.address },
        table: c.table ? { label: c.table.label } : null,
        orderTypes: c.orderTypes,
        kitchenAfterPaid: s.kitchenTrigger === 'on_paid',
        expiryMin: s.kitchenTrigger === 'on_paid' ? s.selfOrderExpiryMin : null,
        pricing: {
          taxEnabled: s.taxEnabled,
          taxName: s.taxName,
          taxRateBp: s.taxRateBp,
          taxIncludesService: s.taxIncludesService,
          serviceEnabled: s.serviceEnabled,
          serviceRateBp: s.serviceRateBp,
          serviceOrderTypes: s.serviceOrderTypes,
        },
        categories: categories.filter((cat) => products.some((pr) => pr.categoryId === cat.id)),
        products: products.map(({ sku: _sku, ...pr }) => ({ ...pr, rating: ratings.get(pr.id) ?? null })),
        timezone: c.outlet.timezone,
        promotions,
        loyalty: { enabled: loyalty.enabled, earnPer: loyalty.earnPer, referralEnabled: loyalty.enabled && loyalty.referralEnabled },
        payOnline: c.payOnline,
        payMethods: c.payOnline ? c.payMethods : [],
      };
    });
  }

  async placeOrder(token: string, input: SelfOrderCreateInput, ip: string) {
    await this.limit(`so:order:${ip}`, 60, 10 * 60);
    const p = await this.point(token, ip);
    // one table does not order 15 times in 10 minutes; the counter QR serves the whole queue
    await this.limit(`so:order:pt:${p.id}`, p.tableId ? 15 : 120, 10 * 60);
    try {
      return await this.db.tenant({ tenantId: p.tenantId }, async (tx) => {
        const existing = await tx.order.findUnique({ where: { tenantId_clientRef: { tenantId: p.tenantId, clientRef: input.clientRef } }, include: TRACK_INCLUDE });
        if (existing) {
          if (existing.selfOrderPointId !== p.id) throw conflict('CLIENT_REF_REUSED', 'Pesanan ini sudah dikirim dari QR lain');
          return { ...(await this.trackOut(tx, existing)), trackToken: existing.trackToken, replayed: true };
        }
        const c = await this.context(tx, p);
        if (!c.orderTypes.includes(input.type)) throw badRequest('ORDER_TYPE_NOT_ALLOWED', 'Jenis pesanan ini tidak tersedia dari QR ini');

        const now = new Date();
        const open = await tx.order.count({
          where: { selfOrderPointId: p.id, paymentStatus: 'unpaid', cancelledAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }], sentToKitchenAt: null },
        });
        if (open >= MAX_OPEN_PER_POINT) throw conflict('QUEUE_FULL', 'Antrean bayar sedang penuh. Silakan pesan langsung di kasir.');

        // Phase 6: points for a guest who joined with their number; voucher; promotions for guests (no member promos:
        // a phone number typed on a guest page proves nothing)
        const customer = input.joinMember && input.customerPhone
          ? await this.loyalty.guest(tx, { tenantId: p.tenantId, outletId: p.outletId, ip }, { name: input.customerName, phone: input.customerPhone, marketingOptIn: input.marketingOptIn, referralCode: input.referralCode })
          : null;
        const today = clockAt(now, c.outlet.timezone).date;
        const voucher = input.voucherCode ? await this.promos.checkVoucher(tx, input.voucherCode, { customerId: customer?.id, today }) : null;
        if (voucher && (voucher.rule.memberOnly || voucher.rule.tierIds.length)) throw conflict('VOUCHER_MEMBER_ONLY', 'Voucher ini khusus member: tunjukkan di kasir');
        const { settings, lines, priced } = await this.sales.priceCart(tx, p.outletId, { type: input.type, lines: input.lines }, {
          channel: 'self_order',
          timezone: c.outlet.timezone,
          member: null,
          voucher,
          reward: null,
        });
        this.sales.assertTotal(priced.total, input.expectedTotal);

        const session = c.table
          ? await tx.tableSession.findFirst({ where: { tableId: c.table.id, closedAt: null }, orderBy: { openedAt: 'desc' }, select: { id: true } })
          : null;
        const { bdate, number, code } = await this.sales.allocate(tx, p.tenantId, p.outletId, c.outlet.timezone);
        const payFirst = settings.kitchenTrigger === 'on_paid';
        const order = await tx.order.create({
          data: {
            tenantId: p.tenantId,
            outletId: p.outletId,
            channel: 'self_order',
            clientRef: input.clientRef,
            businessDate: new Date(`${bdate}T00:00:00Z`),
            number,
            code,
            type: input.type,
            tableId: c.table?.id ?? null,
            tableLabel: c.table?.label ?? null,
            tableSessionId: session?.id ?? null,
            selfOrderPointId: p.id,
            customerName: input.customerName,
            customerPhone: input.customerPhone ?? null,
            customerId: customer?.id ?? null,
            note: input.note ?? null,
            trackToken: newToken(24),
            // pay-first outlets hold the order for the cashier; pay-later outlets cook right away
            expiresAt: payFirst ? new Date(now.getTime() + settings.selfOrderExpiryMin * 60_000) : null,
            sentToKitchenAt: payFirst ? null : now,
            gross: BigInt(priced.gross),
            itemDiscount: BigInt(priced.itemDiscount),
            subtotal: BigInt(priced.subtotal),
            promoDiscount: BigInt(priced.promoDiscount),
            orderDiscount: BigInt(priced.orderDiscount),
            net: BigInt(priced.net),
            service: BigInt(priced.service),
            tax: BigInt(priced.tax),
            total: BigInt(priced.total),
            pricing: this.sales.pricingSnapshot(priced, settings),
            createdBy: null,
            items: { create: await this.sales.orderItems(tx, p.tenantId, p.outletId, input.type, { lines, priced }) },
          },
          include: TRACK_INCLUDE,
        });
        await this.sales.savePromotions(tx, { tenantId: p.tenantId, orderId: order.id, customerId: customer?.id ?? null, userId: null }, priced, voucher, null);
        await this.audit.log(tx, {
          tenantId: p.tenantId,
          action: 'order.created',
          entityType: 'order',
          entityId: order.id,
          data: {
            channel: 'self_order',
            number,
            code,
            total: priced.total,
            point: p.id,
            table: c.table?.label ?? null,
            ...(priced.promoDiscount ? { promo: priced.promoDiscount, voucher: voucher?.code ?? null } : {}),
            ...(customer ? { customerId: customer.id } : {}),
          },
          ip,
        });
        await this.sales.outbox(tx, p.tenantId, 'order.created', order.id, { outletId: p.outletId, total: priced.total, channel: 'self_order' });
        this.sales.changed(tx, p.tenantId, p.outletId, order.id);
        this.rt.emitAfter(tx, p.tenantId, p.outletId, ['selforder'], { orderId: order.id, event: 'new' });
        if (order.sentToKitchenAt) await this.kitchen.route(tx, order.id);
        const fresh = await tx.order.findUniqueOrThrow({ where: { id: order.id }, include: TRACK_INCLUDE });
        return { ...(await this.trackOut(tx, fresh)), trackToken: fresh.trackToken };
      });
    } catch (e) {
      if (isUniqueViolation(e)) {
        const again = await this.db.tenant({ tenantId: p.tenantId }, async (tx) => {
          const o = await tx.order.findUnique({ where: { tenantId_clientRef: { tenantId: p.tenantId, clientRef: input.clientRef } }, include: TRACK_INCLUDE });
          return o && o.selfOrderPointId === p.id ? { ...(await this.trackOut(tx, o)), trackToken: o.trackToken, replayed: true } : null;
        });
        if (again) return again;
      }
      throw e;
    }
  }

  async track(trackToken: string, ip: string) {
    await this.limit(`so:track:${ip}`, 1500, 60);
    if (/^[A-Za-z0-9_-]{32}$/.test(trackToken)) await this.limit(`so:track:t:${trackToken}`, 60, 60);
    const ref = /^[A-Za-z0-9_-]{32}$/.test(trackToken)
      ? await this.db.system.order.findUnique({ where: { trackToken }, select: { id: true, tenantId: true } })
      : null;
    if (!ref) {
      await this.limiter.hit(`so:bad:${ip}`, 15 * 60);
      throw notFound('Pesanan');
    }
    return this.db.tenant({ tenantId: ref.tenantId }, async (tx) => this.trackOut(tx, await tx.order.findUniqueOrThrow({ where: { id: ref.id }, include: TRACK_INCLUDE })));
  }

  stage(o: { fulfillmentStatus: string; paymentStatus: string; sentToKitchenAt: Date | null; expiresAt: Date | null; cancelReason: string | null }, now = new Date()): Stage {
    if (o.fulfillmentStatus === 'cancelled') return o.cancelReason === EXPIRED_REASON ? 'expired' : 'cancelled';
    if (o.paymentStatus === 'unpaid' && !o.sentToKitchenAt) return o.expiresAt && o.expiresAt <= now ? 'expired' : 'awaiting_payment';
    if (o.fulfillmentStatus === 'pending') return 'queued';
    return o.fulfillmentStatus as Stage;
  }

  /** The guest's view: no ids, no phone, nothing about other orders. */
  private async trackOut(tx: Tx, o: TrackOrder) {
    const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: o.tenantId }, select: { name: true, brandColor: true } });
    const pricing = (o.pricing ?? {}) as { kitchenTrigger?: string };
    const stage = this.stage(o);
    const settings = await this.menu.settings(tx, o.outletId);
    const g = stage === 'awaiting_payment' && settings.selfOrderPayOnline ? await this.gateway.forTenant(tx) : null;
    const payMethods = g ? g.provider.methods.filter((m) => m === 'qris' || m === 'ewallet') : [];
    const earned = o.customerId
      ? (await tx.loyaltyEntry.findMany({ where: { orderId: o.id, customerId: o.customerId, kind: { in: ['earn', 'referral'] } }, select: { points: true } })).reduce((a, e) => a + e.points, 0)
      : null;
    const pending = o.payments[0];
    return {
      code: o.code,
      number: o.number,
      stage,
      paymentStatus: o.paymentStatus,
      fulfillmentStatus: o.fulfillmentStatus,
      kitchenAfterPaid: (pricing.kitchenTrigger ?? 'on_paid') === 'on_paid',
      type: o.type,
      tableLabel: o.tableLabel,
      customerName: o.customerName,
      note: o.note,
      business: tenant,
      outlet: { name: o.outlet.name, address: o.outlet.address },
      items: o.items.map((i) => ({
        position: i.position,
        name: i.name,
        qty: i.qty,
        modifiers: ((i.modifiers ?? []) as { name: string }[]).map((m) => m.name),
        note: i.note,
        status: i.status,
      })),
      subtotal: toNum(o.subtotal),
      promoDiscount: toNum(o.promoDiscount),
      promotions: o.promotions.map((p) => ({ name: p.name, amount: toNum(p.amount) })),
      service: toNum(o.service),
      tax: toNum(o.tax),
      total: toNum(o.total),
      due: Math.max(0, toNum(o.total) - toNum(o.paidTotal)),
      expiresAt: o.expiresAt,
      createdAt: o.createdAt,
      completedAt: o.completedAt,
      member: o.customerId ? { joined: true, pointsEarned: earned } : null,
      payOnline: payMethods.length ? { methods: payMethods } : null,
      payment: pending ? this.sales.paymentOut(pending) : null,
      review: await this.reviews.state(tx, o),
      serverTime: new Date(),
    };
  }

  /** A guest checks a voucher code before ordering. Wrong codes count against the caller (code guessing). */
  async guestVoucher(token: string, code: string, ip: string) {
    await this.limiter.assertAllowed(`so:vbad:${ip}`, 10);
    await this.limit(`so:voucher:${ip}`, 30, 10 * 60);
    const p = await this.point(token, ip);
    return this.db.tenant({ tenantId: p.tenantId }, async (tx) => {
      const c = await this.context(tx, p);
      try {
        const v = await this.promos.checkVoucher(tx, code, { today: clockAt(new Date(), c.outlet.timezone).date });
        if (v.rule.memberOnly || v.rule.tierIds.length) throw conflict('VOUCHER_MEMBER_ONLY', 'Voucher ini khusus member: tunjukkan di kasir');
        if (v.row.perCustomerLimit !== null) throw conflict('VOUCHER_MEMBER_ONLY', 'Voucher ini per member: tunjukkan di kasir');
        if (v.rule.outletIds.length && !v.rule.outletIds.includes(p.outletId)) throw conflict('VOUCHER_NOT_APPLICABLE', 'Voucher tidak berlaku di outlet ini');
        if (v.rule.channels.length && !v.rule.channels.includes('self_order')) throw conflict('VOUCHER_NOT_APPLICABLE', 'Voucher ini hanya untuk pesanan di kasir');
        return { code: v.code, rule: { ...v.rule, outletIds: [] } };
      } catch (e) {
        await this.limiter.hit(`so:vbad:${ip}`, 15 * 60);
        throw e;
      }
    });
  }

  /** The order behind a tracking token, or 404 (and the failed guess counts against the caller). */
  private async byTrack(trackToken: string, ip: string) {
    const ref = /^[A-Za-z0-9_-]{32}$/.test(trackToken) ? await this.db.system.order.findUnique({ where: { trackToken }, select: { id: true, tenantId: true } }) : null;
    if (!ref) {
      await this.limiter.hit(`so:bad:${ip}`, 15 * 60);
      throw notFound('Pesanan');
    }
    return ref;
  }

  async guestReview(trackToken: string, body: Parameters<ReviewsService['submit']>[2], ip: string) {
    await this.limit(`so:review:${ip}`, 30, 10 * 60);
    await this.limiter.assertAllowed(`so:bad:${ip}`, 30);
    const ref = await this.byTrack(trackToken, ip);
    return this.db.tenant({ tenantId: ref.tenantId }, async (tx) => {
      const o = await tx.order.findUniqueOrThrow({ where: { id: ref.id }, include: TRACK_INCLUDE });
      await this.reviews.submit(tx, o, body, ip);
      return this.trackOut(tx, await tx.order.findUniqueOrThrow({ where: { id: ref.id }, include: TRACK_INCLUDE }));
    });
  }

  async guestPay(trackToken: string, method: 'qris' | 'ewallet', ip: string) {
    await this.limit(`so:pay:${ip}`, 20, 10 * 60);
    await this.limiter.assertAllowed(`so:bad:${ip}`, 30);
    const ref = await this.byTrack(trackToken, ip);
    await this.db.tenant({ tenantId: ref.tenantId }, async (tx) => {
      const o = await tx.order.findUniqueOrThrow({ where: { id: ref.id } });
      const s = await this.menu.settings(tx, o.outletId);
      if (!s.selfOrderPayOnline) throw conflict('PAY_ONLINE_OFF', 'Pembayaran online tidak tersedia. Silakan bayar di kasir.');
      if (o.channel !== 'self_order') throw notFound('Pesanan');
    });
    await this.sales.guestCharge(ref.tenantId, ref.id, method, ip);
    return this.track(trackToken, ip);
  }

  // ================================================================ cashier

  /** Self-orders waiting for payment at the outlet's counter, oldest first. */
  async queue(auth: TenantAuth, outletId?: string) {
    const scope = outletScope(auth);
    const id = auth.device?.outletId ?? outletId;
    if (id && scope && !scope.includes(id)) throw forbidden('Outlet di luar akses Anda');
    return this.db.tenant(ctx(auth), async (tx) => {
      const now = new Date();
      const rows = await tx.order.findMany({
        where: {
          channel: 'self_order',
          paymentStatus: 'unpaid',
          cancelledAt: null,
          ...(id ? { outletId: id } : scope ? { outletId: { in: scope } } : {}),
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
        },
        orderBy: { createdAt: 'asc' },
        take: 100,
        include: { items: { orderBy: { position: 'asc' }, select: { name: true, qty: true } } },
      });
      return {
        serverTime: now,
        items: rows.map((o) => ({
          id: o.id,
          code: o.code,
          number: o.number,
          type: o.type,
          tableLabel: o.tableLabel,
          customerName: o.customerName,
          customerPhone: maskPhone(o.customerPhone),
          total: toNum(o.total),
          sentToKitchenAt: o.sentToKitchenAt,
          expiresAt: o.expiresAt,
          createdAt: o.createdAt,
          itemSummary: o.items.map((i) => `${i.qty}× ${i.name}`).join(', '),
        })),
      };
    });
  }

  /**
   * Finds an order of the outlet by the code the guest shows. An unpaid self-order is held for
   * the cashier (its expiry moves out to at least 10 minutes from now) so it cannot lapse mid-payment.
   */
  async byCode(auth: TenantAuth, code: string, outletId?: string) {
    const id = auth.device?.outletId ?? outletId;
    if (!id) throw badRequest('OUTLET_REQUIRED', 'Pilih outlet');
    if (!canAccessOutlet(auth, id)) throw forbidden('Outlet di luar akses Anda');
    return this.db.tenant(ctx(auth), async (tx) => {
      const found = await tx.order.findFirst({ where: { outletId: id, code }, select: { id: true } });
      if (!found) throw notFound('Pesanan dengan kode itu');
      await tx.$queryRaw`SELECT id FROM orders WHERE id = ${found.id}::uuid FOR UPDATE`;
      const o = await tx.order.findUniqueOrThrow({ where: { id: found.id } });
      const now = Date.now();
      const holdable = o.channel === 'self_order' && o.paymentStatus === 'unpaid' && !o.cancelledAt && o.expiresAt && o.expiresAt.getTime() > now;
      if (holdable && o.expiresAt!.getTime() < now + HOLD_MS) {
        await tx.order.update({ where: { id: o.id }, data: { expiresAt: new Date(now + HOLD_MS) } });
        this.rt.emitAfter(tx, o.tenantId, o.outletId, ['selforder'], { orderId: o.id, event: 'held' });
      }
      const full = await this.sales.reload(tx, o.id);
      return { ...this.sales.orderOut(full), stage: o.channel === 'self_order' ? this.stage(full) : null };
    });
  }

  // ================================================================ QR points (back office)

  private url(token: string) {
    return `${(this.cfg.PUBLIC_URL ?? this.cfg.WEB_ORIGIN).replace(/\/$/, '')}/o/${token}`;
  }

  async points(auth: TenantAuth, outletId: string) {
    if (!canAccessOutlet(auth, outletId)) throw notFound('Outlet');
    return this.db.tenant(ctx(auth), async (tx) => {
      const outlet = await tx.outlet.findUnique({ where: { id: outletId }, select: { id: true, name: true } });
      if (!outlet) throw notFound('Outlet');
      const [tables, points, settings] = await Promise.all([
        tx.diningTable.findMany({
          where: { outletId, status: 'active' },
          orderBy: [{ area: { sortOrder: 'asc' } }, { label: 'asc' }],
          select: { id: true, label: true, seats: true, area: { select: { name: true } } },
        }),
        tx.selfOrderPoint.findMany({ where: { outletId, revokedAt: null } }),
        this.menu.settings(tx, outletId),
      ]);
      const byTable = new Map(points.map((p) => [p.tableId, p]));
      const out = (p: (typeof points)[number] | undefined) => (p ? { id: p.id, url: this.url(p.token), createdAt: p.createdAt } : null);
      return {
        outlet,
        enabled: settings.selfOrderEnabled,
        counter: out(byTable.get(null)),
        tables: tables.map((t) => ({ id: t.id, label: t.label, seats: t.seats, area: t.area.name, point: out(byTable.get(t.id)) })),
      };
    });
  }

  /** Creates the QR for a table (or the counter); an existing one is revoked, so old prints stop working. */
  async issuePoint(auth: TenantAuth, b: { outletId: string; tableId: string | null }, ip?: string) {
    if (!canAccessOutlet(auth, b.outletId)) throw notFound('Outlet');
    return this.db.tenant(ctx(auth), async (tx) => {
      if (!(await tx.outlet.findUnique({ where: { id: b.outletId }, select: { id: true } }))) throw notFound('Outlet');
      if (b.tableId) {
        const t = await tx.diningTable.findUnique({ where: { id: b.tableId }, select: { outletId: true, status: true } });
        if (!t || t.outletId !== b.outletId || t.status !== 'active') throw notFound('Meja');
      }
      const old = await tx.selfOrderPoint.findFirst({ where: { outletId: b.outletId, tableId: b.tableId, revokedAt: null } });
      if (old) await tx.selfOrderPoint.update({ where: { id: old.id }, data: { revokedAt: new Date() } });
      const p = await tx.selfOrderPoint.create({
        data: { tenantId: auth.tenant.id, outletId: b.outletId, tableId: b.tableId, token: newToken(18), createdBy: auth.user.id },
      });
      await this.audit.log(tx, {
        tenantId: auth.tenant.id,
        actorUserId: auth.user.id,
        action: old ? 'self_order_point.rotated' : 'self_order_point.created',
        entityType: 'self_order_point',
        entityId: p.id,
        data: { outletId: b.outletId, tableId: b.tableId, replaced: old?.id ?? null },
        ip,
      });
      return { id: p.id, url: this.url(p.token), createdAt: p.createdAt };
    });
  }

  async revokePoint(auth: TenantAuth, id: string, ip?: string) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const p = await tx.selfOrderPoint.findUnique({ where: { id } });
      if (!p || !canAccessOutlet(auth, p.outletId)) throw notFound('Kode QR');
      if (!p.revokedAt) {
        await tx.selfOrderPoint.update({ where: { id }, data: { revokedAt: new Date() } });
        await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, action: 'self_order_point.revoked', entityType: 'self_order_point', entityId: id, ip });
      }
      return { ok: true };
    });
  }

  // ================================================================ expiry

  /** Cancels unpaid self-orders past their expiry. One API instance sweeps at a time. */
  async sweep(): Promise<number> {
    const lock = await this.redis.client.set('lock:self-order-sweep', '1', 'PX', 25_000, 'NX');
    if (!lock) return 0;
    try {
      const due = await this.db.system.order.findMany({
        where: { channel: 'self_order', paymentStatus: 'unpaid', cancelledAt: null, sentToKitchenAt: null, expiresAt: { lte: new Date() } },
        select: { id: true, tenantId: true },
        orderBy: { expiresAt: 'asc' },
        take: 200,
      });
      let n = 0;
      for (const o of due) if (await this.expire(o.tenantId, o.id)) n++;
      return n;
    } finally {
      await this.redis.client.del('lock:self-order-sweep');
    }
  }

  private expire(tenantId: string, id: string) {
    return this.db.tenant({ tenantId }, async (tx) => {
      await tx.$queryRaw`SELECT id FROM orders WHERE id = ${id}::uuid FOR UPDATE`;
      const o = await tx.order.findUnique({ where: { id } });
      const now = new Date();
      if (!o || o.paymentStatus !== 'unpaid' || o.cancelledAt || o.sentToKitchenAt || !o.expiresAt || o.expiresAt > now) return false;
      // a QRIS/card payment in flight wins: the next sweep looks again
      if (await tx.payment.count({ where: { orderId: id, status: 'pending' } })) return false;
      await tx.order.update({ where: { id }, data: { fulfillmentStatus: 'cancelled', cancelledAt: now, cancelReason: EXPIRED_REASON } });
      await tx.orderItem.updateMany({ where: { orderId: id }, data: { status: 'cancelled' } });
      await this.promos.release(tx, id);
      await this.loyalty.onCancelled(tx, id);
      await this.audit.log(tx, { tenantId, action: 'order.expired', entityType: 'order', entityId: id, data: { code: o.code, number: o.number, expiresAt: o.expiresAt.toISOString() } });
      await this.sales.outbox(tx, tenantId, 'order.expired', id, { outletId: o.outletId });
      this.sales.changed(tx, tenantId, o.outletId, id);
      this.rt.emitAfter(tx, tenantId, o.outletId, ['selforder'], { orderId: id, event: 'expired' });
      return true;
    });
  }
}
