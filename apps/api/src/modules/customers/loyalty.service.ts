import { randomInt } from 'node:crypto';
import { HttpStatus, Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { Prisma, type Tx } from '@tenant-os/db';
import { normalizePhone, pointsClawback, pointsEarned, splitRefund, tierFor } from '@tenant-os/domain';
import { AppError, badRequest, conflict, notFound } from '../../common/errors';
import { toNum } from '../../common/money';
import { CONFIG, type AppConfig } from '../../config';
import { DbService } from '../../infra/db.service';
import { RedisService } from '../../infra/redis.service';
import { AuditService } from '../audit/audit.service';

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const LOYALTY_DEFAULTS = { enabled: false, earnPer: 10_000, expiryMonths: 12 as number | null, referralEnabled: false, referrerBonus: 0, refereeBonus: 0 };
export type LoyaltyConfig = typeof LOYALTY_DEFAULTS;
type Source = 'pos' | 'self_order' | 'back_office';

export interface NewCustomer {
  name: string;
  phone: string;
  email?: string | null;
  birthDate?: string | null;
  note?: string | null;
  homeOutletId?: string | null;
  marketingOptIn: boolean;
  referralCode?: string | null;
}

/**
 * Points, tiers and referrals. Every points change is a row in loyalty_ledger; a database trigger moves the
 * customer's balance in the same statement and refuses a balance below zero. Earning happens in the same
 * transaction that makes an order paid, so a paid order earns exactly once.
 */
@Injectable()
export class LoyaltyService implements OnApplicationBootstrap, OnApplicationShutdown {
  private timer?: NodeJS.Timeout;
  private readonly log = new Logger('Loyalty');

  constructor(
    @Inject(CONFIG) private readonly cfg: AppConfig,
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly redis: RedisService,
  ) {}

  onApplicationBootstrap() {
    if (!this.cfg.LOYALTY_SWEEP_MS) return;
    this.timer = setInterval(() => void this.sweep().catch((e) => this.log.error(e)), this.cfg.LOYALTY_SWEEP_MS);
    this.timer.unref();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  async settings(tx: Tx): Promise<LoyaltyConfig> {
    const s = await tx.loyaltySettings.findFirst();
    if (!s) return { ...LOYALTY_DEFAULTS };
    return {
      enabled: s.enabled,
      earnPer: toNum(s.earnPer),
      expiryMonths: s.expiryMonths,
      referralEnabled: s.referralEnabled,
      referrerBonus: s.referrerBonus,
      refereeBonus: s.refereeBonus,
    };
  }

  tiers(tx: Tx) {
    return tx.membershipTier.findMany({ where: { status: 'active' }, orderBy: { minSpend: 'asc' } });
  }

  private async newReferralCode(tx: Tx) {
    for (let i = 0; i < 10; i++) {
      let c = '';
      for (let k = 0; k < 6; k++) c += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
      if (!(await tx.customer.findFirst({ where: { referralCode: c }, select: { id: true } }))) return c;
    }
    throw new Error('could not allocate a referral code');
  }

  phone(raw: string) {
    const p = normalizePhone(raw);
    if (!p) throw badRequest('INVALID_PHONE', 'Nomor HP tidak valid');
    return p;
  }

  /** Registers a member with the consent it was given. A referral code links them to the friend who referred them. */
  async create(tx: Tx, a: { tenantId: string; userId: string | null; outletId?: string | null; source: Source; ip?: string }, b: NewCustomer) {
    const phone = this.phone(b.phone);
    if (await tx.customer.findFirst({ where: { phone }, select: { id: true } })) throw conflict('PHONE_TAKEN', 'Nomor HP ini sudah terdaftar sebagai member');
    let referrer: { id: string } | null = null;
    if (b.referralCode) {
      referrer = await tx.customer.findFirst({ where: { referralCode: b.referralCode.toUpperCase(), status: 'active' }, select: { id: true } });
      if (!referrer) throw badRequest('REFERRAL_NOT_FOUND', 'Kode referral tidak dikenal');
    }
    const c = await tx.customer.create({
      data: {
        tenantId: a.tenantId,
        phone,
        name: b.name.trim(),
        email: b.email ?? null,
        birthDate: b.birthDate ? new Date(`${b.birthDate}T00:00:00Z`) : null,
        note: b.note ?? null,
        homeOutletId: b.homeOutletId ?? a.outletId ?? null,
        referralCode: await this.newReferralCode(tx),
        referredById: referrer?.id ?? null,
        marketingOptIn: b.marketingOptIn,
        source: a.source,
        createdBy: a.userId,
      },
    });
    await tx.customerConsent.createMany({
      data: [
        { tenantId: a.tenantId, customerId: c.id, purpose: 'membership', granted: true, source: a.source, recordedBy: a.userId, outletId: a.outletId ?? null },
        { tenantId: a.tenantId, customerId: c.id, purpose: 'marketing', granted: b.marketingOptIn, source: a.source, recordedBy: a.userId, outletId: a.outletId ?? null },
      ],
    });
    if (referrer) await tx.referral.create({ data: { tenantId: a.tenantId, referrerId: referrer.id, refereeId: c.id } });
    await this.recomputeTier(tx, c.id);
    await this.audit.log(tx, {
      tenantId: a.tenantId,
      actorUserId: a.userId,
      action: 'customer.created',
      entityType: 'customer',
      entityId: c.id,
      data: { source: a.source, marketingOptIn: b.marketingOptIn, referred: !!referrer },
      ip: a.ip,
    });
    return tx.customer.findUniqueOrThrow({ where: { id: c.id } });
  }

  /**
   * A guest who typed their number on the self-order page and agreed to collect points. An existing member is
   * attached without changing anything about them (the guest cannot prove the number is theirs); a new number
   * becomes a member with the guest's consent.
   */
  async guest(tx: Tx, a: { tenantId: string; outletId: string; ip?: string }, b: { name: string; phone: string; marketingOptIn: boolean; referralCode?: string | null }) {
    const phone = this.phone(b.phone);
    const existing = await tx.customer.findFirst({ where: { phone } });
    if (existing) return existing.status === 'active' ? existing : null;
    try {
      return await this.create(tx, { tenantId: a.tenantId, userId: null, outletId: a.outletId, source: 'self_order', ip: a.ip }, { name: b.name, phone, marketingOptIn: b.marketingOptIn, referralCode: b.referralCode });
    } catch (e) {
      // a wrong referral code must not block the order: join without it
      if (e instanceof AppError && (e.getResponse() as { code?: string }).code === 'REFERRAL_NOT_FOUND')
        return this.create(tx, { tenantId: a.tenantId, userId: null, outletId: a.outletId, source: 'self_order', ip: a.ip }, { name: b.name, phone, marketingOptIn: b.marketingOptIn });
      throw e;
    }
  }

  /** The member for an order at the till: active, with their tier. */
  async forOrder(tx: Tx, customerId: string) {
    const c = await tx.customer.findUnique({ where: { id: customerId } });
    if (!c || c.status !== 'active') throw notFound('Pelanggan');
    return c;
  }

  async reward(tx: Tx, rewardId: string, customer: { pointsBalance: number }) {
    const r = await tx.reward.findUnique({ where: { id: rewardId } });
    if (!r || r.status !== 'active') throw notFound('Hadiah');
    if (customer.pointsBalance < r.pointsCost)
      throw new AppError(HttpStatus.CONFLICT, 'POINTS_INSUFFICIENT', `Poin belum cukup: butuh ${r.pointsCost}, punya ${customer.pointsBalance}`);
    return r;
  }

  private entry(tx: Tx, d: Prisma.LoyaltyEntryUncheckedCreateInput) {
    return tx.loyaltyEntry.create({ data: d }).catch((e: unknown) => {
      if (e instanceof Error && e.message.includes('POINTS_INSUFFICIENT')) throw new AppError(HttpStatus.CONFLICT, 'POINTS_INSUFFICIENT', 'Poin pelanggan tidak cukup');
      throw e;
    });
  }

  /** Points traded for a reward on a new order. */
  redeem(tx: Tx, a: { tenantId: string; customerId: string; orderId: string; rewardId: string; points: number; userId: string | null }) {
    return this.entry(tx, { tenantId: a.tenantId, customerId: a.customerId, kind: 'redeem', points: -a.points, orderId: a.orderId, rewardId: a.rewardId, createdBy: a.userId });
  }

  /**
   * The order became fully paid: visit and spend, points (× tier multiplier), the referral bonus on a referred
   * member's first paid order, and the tier. Called inside the payment transaction with the order locked.
   */
  async onPaid(tx: Tx, orderId: string, userId?: string | null) {
    const o = await tx.order.findUnique({ where: { id: orderId }, select: { id: true, tenantId: true, customerId: true, net: true, total: true, number: true } });
    if (!o?.customerId) return null;
    const c = await tx.customer.findUnique({ where: { id: o.customerId }, include: { tier: true } });
    if (!c || c.status === 'erased') return null;
    if (await tx.loyaltyEntry.findFirst({ where: { orderId, kind: 'earn' }, select: { id: true } })) return null;
    const s = await this.settings(tx);
    const now = new Date();
    const firstPaid = !(await tx.order.findFirst({
      where: { customerId: c.id, id: { not: orderId }, paymentStatus: { in: ['paid', 'partially_refunded', 'refunded'] } },
      select: { id: true },
    }));
    await tx.customer.update({
      where: { id: c.id },
      data: { totalSpend: { increment: o.net }, visitCount: { increment: 1 }, lastVisitAt: now, ...(c.firstVisitAt ? {} : { firstVisitAt: now }) },
    });
    const earned = pointsEarned(toNum(o.net), { enabled: s.enabled, earnPer: s.earnPer }, c.tier?.earnMultiplierBp ?? 10_000);
    if (earned > 0)
      await this.entry(tx, { tenantId: o.tenantId, customerId: c.id, kind: 'earn', points: earned, orderId, createdBy: userId ?? null, note: `Pesanan #${String(o.number).padStart(4, '0')}` });

    if (firstPaid && s.enabled && s.referralEnabled) {
      const ref = await tx.referral.findFirst({ where: { refereeId: c.id, status: 'pending' } });
      if (ref) {
        const referrer = await tx.customer.findUnique({ where: { id: ref.referrerId }, select: { status: true } });
        if (s.refereeBonus > 0)
          await this.entry(tx, { tenantId: o.tenantId, customerId: c.id, kind: 'referral', points: s.refereeBonus, orderId, note: 'Bonus member baru (referral)' });
        if (s.referrerBonus > 0 && referrer?.status === 'active')
          await this.entry(tx, { tenantId: o.tenantId, customerId: ref.referrerId, kind: 'referral', points: s.referrerBonus, orderId, note: `Bonus mengajak ${c.name}` });
        await tx.referral.update({ where: { id: ref.id }, data: { status: 'qualified', orderId, qualifiedAt: now } });
      }
    }
    await this.recomputeTier(tx, c.id);
    return earned;
  }

  /** An unpaid order was cancelled or lapsed: the points traded for its reward come back. */
  async onCancelled(tx: Tx, orderId: string, userId?: string | null) {
    const r = await tx.loyaltyEntry.findFirst({ where: { orderId, kind: 'redeem' } });
    if (!r) return 0;
    if (await tx.loyaltyEntry.findFirst({ where: { orderId, kind: 'redeem_reversal' }, select: { id: true } })) return 0;
    await this.entry(tx, { tenantId: r.tenantId, customerId: r.customerId, kind: 'redeem_reversal', points: -r.points, orderId, rewardId: r.rewardId, createdBy: userId ?? null, note: 'Pesanan batal: poin dikembalikan' });
    return -r.points;
  }

  /**
   * A refund takes back its share of the points earned (never more than the member still has: a refund is
   * never blocked by points already spent), lowers the spend, and a full refund returns the points traded.
   */
  async onRefund(tx: Tx, orderId: string, refundId: string, amount: number, userId?: string | null) {
    const o = await tx.order.findUnique({ where: { id: orderId } });
    if (!o?.customerId) return;
    const c = await tx.customer.findUnique({ where: { id: o.customerId } });
    if (!c || c.status === 'erased') return;
    const entries = await tx.loyaltyEntry.findMany({ where: { orderId, customerId: c.id } });
    const earned = entries.filter((e) => e.kind === 'earn').reduce((a, e) => a + e.points, 0);
    const taken = -entries.filter((e) => e.kind === 'clawback').reduce((a, e) => a + e.points, 0);
    const target = pointsClawback(earned, toNum(o.refundedTotal), toNum(o.total));
    const fresh = await tx.customer.findUniqueOrThrow({ where: { id: c.id }, select: { pointsBalance: true } });
    const take = Math.min(target - taken, fresh.pointsBalance);
    if (take > 0)
      await this.entry(tx, {
        tenantId: o.tenantId,
        customerId: c.id,
        kind: 'clawback',
        points: -take,
        orderId,
        refundId,
        createdBy: userId ?? null,
        note: take < target - taken ? `Refund: sebagian poin sudah dipakai (seharusnya ${target - taken})` : 'Refund pesanan',
      });
    const share = splitRefund({ net: toNum(o.net), service: toNum(o.service), tax: toNum(o.tax), total: toNum(o.total) }, amount).net;
    const spend = Math.max(0, toNum(c.totalSpend) - share);
    await tx.customer.update({ where: { id: c.id }, data: { totalSpend: BigInt(spend) } });
    if (o.refundedTotal >= o.total) await this.onCancelled(tx, orderId, userId);
    await this.recomputeTier(tx, c.id);
  }

  /** Tier from net spend in the last 365 days (paid orders, less what was refunded). */
  async recomputeTier(tx: Tx, customerId: string) {
    const [row] = await tx.$queryRaw<{ spend: bigint | null }[]>`
      SELECT sum(net - CASE WHEN total > 0 THEN (refunded_total * net) / total ELSE 0 END)::bigint AS spend
      FROM orders
      WHERE customer_id = ${customerId}::uuid AND payment_status IN ('paid', 'partially_refunded', 'refunded')
        AND created_at >= now() - interval '365 days'`;
    const spend = toNum(row?.spend ?? 0n);
    const tiers = (await this.tiers(tx)).map((t) => ({ ...t, minSpend: toNum(t.minSpend) }));
    const t = tierFor(tiers, spend);
    const c = await tx.customer.findUniqueOrThrow({ where: { id: customerId }, select: { tierId: true } });
    if ((t?.id ?? null) !== c.tierId) await tx.customer.update({ where: { id: customerId }, data: { tierId: t?.id ?? null } });
    return { spend, tierId: t?.id ?? null };
  }

  async spend365(tx: Tx, customerId: string) {
    const [row] = await tx.$queryRaw<{ spend: bigint | null }[]>`
      SELECT sum(net - CASE WHEN total > 0 THEN (refunded_total * net) / total ELSE 0 END)::bigint AS spend
      FROM orders
      WHERE customer_id = ${customerId}::uuid AND payment_status IN ('paid', 'partially_refunded', 'refunded')
        AND created_at >= now() - interval '365 days'`;
    return toNum(row?.spend ?? 0n);
  }

  // ================================================================ lapsed points and tier downgrades

  /** Points of members without points activity for the configured months lapse; tiers follow the rolling year. */
  async sweep(): Promise<number> {
    const lock = await this.redis.client.set('lock:loyalty-sweep', '1', 'PX', 5 * 60_000, 'NX');
    if (!lock) return 0;
    try {
      const businesses = await this.db.system.loyaltySettings.findMany({ where: { enabled: true, expiryMonths: { not: null } }, select: { tenantId: true, expiryMonths: true } });
      let n = 0;
      for (const b of businesses) {
        const cutoff = new Date();
        cutoff.setMonth(cutoff.getMonth() - b.expiryMonths!);
        const due = await this.db.system.customer.findMany({
          where: { tenantId: b.tenantId, pointsBalance: { gt: 0 }, lastPointsAt: { lt: cutoff } },
          select: { id: true },
          take: 500,
        });
        for (const c of due)
          n += await this.db.tenant({ tenantId: b.tenantId }, async (tx) => {
            const cur = await tx.customer.findUnique({ where: { id: c.id }, select: { pointsBalance: true, lastPointsAt: true } });
            if (!cur || cur.pointsBalance <= 0 || !cur.lastPointsAt || cur.lastPointsAt >= cutoff) return 0;
            await this.entry(tx, { tenantId: b.tenantId, customerId: c.id, kind: 'expire', points: -cur.pointsBalance, note: `Poin hangus: tidak ada transaksi poin ${b.expiryMonths} bulan` });
            await this.audit.log(tx, { tenantId: b.tenantId, action: 'loyalty.points_expired', entityType: 'customer', entityId: c.id, data: { points: cur.pointsBalance } });
            return 1;
          });
      }
      // tiers drop when old spend rolls out of the 365-day window
      const withTier = await this.db.system.customer.findMany({
        where: { tierId: { not: null }, OR: [{ lastVisitAt: null }, { lastVisitAt: { lt: new Date(Date.now() - 30 * 86_400_000) } }] },
        select: { id: true, tenantId: true },
        take: 2000,
      });
      for (const c of withTier) await this.db.tenant({ tenantId: c.tenantId }, (tx) => this.recomputeTier(tx, c.id));
      return n;
    } finally {
      await this.redis.client.del('lock:loyalty-sweep');
    }
  }
}
