import { Injectable } from '@nestjs/common';
import type { CustomerCreateInput, SegmentRules } from '@tenant-os/contracts';
import { Prisma, type Tx } from '@tenant-os/db';
import { clockAt, formatPhone, maskPhone, nextTier, normalizePhone } from '@tenant-os/domain';
import { canAccessOutlet, type TenantAuth } from '../../common/auth-context';
import { badRequest, conflict, forbidden, notFound } from '../../common/errors';
import { toNum } from '../../common/money';
import { DbService } from '../../infra/db.service';
import { AuditService } from '../audit/audit.service';
import { LOYALTY_DEFAULTS, LoyaltyService } from './loyalty.service';
import { PromotionService } from './promotions.service';

const ctx = (a: TenantAuth) => ({ tenantId: a.tenant.id, userId: a.user.id });
const ymd = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);
const DAY = 86_400_000;

type ListQuery = SegmentRules & {
  q?: string;
  status?: 'active' | 'archived' | 'erased';
  segmentId?: string;
  tierId?: string;
  sort: 'recent' | 'spend' | 'points' | 'name' | 'visits';
  page: number;
  pageSize: number;
};

/** Members: profile, consent, points history, segments, and the loyalty program's settings, tiers and rewards. */
@Injectable()
export class CustomersService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly loyalty: LoyaltyService,
    private readonly promos: PromotionService,
  ) {}

  // ================================================================ list & segments

  private async where(tx: Tx, r: SegmentRules & { q?: string; status?: string; tierId?: string }): Promise<Prisma.CustomerWhereInput> {
    const now = Date.now();
    const and: Prisma.CustomerWhereInput[] = [];
    and.push(r.status ? { status: r.status as any } : { status: 'active' });
    if (r.q) {
      const phone = normalizePhone(r.q);
      const term = r.q.trim();
      and.push({
        OR: [
          ...(phone ? [{ phone }] : []),
          ...(/^\d{4,}$/.test(term.replace(/\D/g, '')) ? [{ phone: { contains: term.replace(/\D/g, '').replace(/^0/, '') } }] : []),
          { name: { contains: term, mode: 'insensitive' } },
          { referralCode: term.toUpperCase() },
          { email: { contains: term, mode: 'insensitive' } },
        ],
      });
    }
    const tiers = [...(r.tierIds ?? []), ...(r.tierId ? [r.tierId] : [])];
    if (tiers.length) and.push({ tierId: { in: tiers } });
    if (r.minVisits) and.push({ visitCount: { gte: r.minVisits } });
    if (r.minSpend) and.push({ totalSpend: { gte: BigInt(r.minSpend) } });
    if (r.minPoints) and.push({ pointsBalance: { gte: r.minPoints } });
    if (r.activeWithinDays) and.push({ lastVisitAt: { gte: new Date(now - r.activeWithinDays * DAY) } });
    if (r.inactiveForDays) and.push({ OR: [{ lastVisitAt: { lt: new Date(now - r.inactiveForDays * DAY) } }, { lastVisitAt: null }] });
    if (r.marketingOnly) and.push({ marketingOptIn: true });
    if (r.homeOutletId) and.push({ homeOutletId: r.homeOutletId });
    if (r.birthdayMonth) {
      const ids = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM customers WHERE birth_date IS NOT NULL AND extract(month FROM birth_date) = ${r.birthdayMonth}`;
      and.push({ id: { in: ids.map((x) => x.id) } });
    }
    return { AND: and };
  }

  async list(auth: TenantAuth, q: ListQuery) {
    return this.db.tenant(ctx(auth), async (tx) => {
      let rules: SegmentRules = q;
      if (q.segmentId) {
        const seg = await tx.customerSegment.findUnique({ where: { id: q.segmentId } });
        if (!seg) throw notFound('Segmen');
        rules = { ...(seg.rules as SegmentRules), ...rulesOf(q) };
      }
      const where = await this.where(tx, { ...rules, q: q.q, status: q.status, tierId: q.tierId });
      const orderBy: Prisma.CustomerOrderByWithRelationInput[] =
        q.sort === 'spend'
          ? [{ totalSpend: 'desc' }]
          : q.sort === 'points'
            ? [{ pointsBalance: 'desc' }]
            : q.sort === 'name'
              ? [{ name: 'asc' }]
              : q.sort === 'visits'
                ? [{ visitCount: 'desc' }]
                : [{ lastVisitAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }];
      const [total, rows, agg, marketing] = await Promise.all([
        tx.customer.count({ where }),
        tx.customer.findMany({ where, orderBy: [...orderBy, { id: 'asc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize, include: { tier: { select: { id: true, name: true, color: true } } } }),
        tx.customer.aggregate({ where, _sum: { pointsBalance: true, totalSpend: true, visitCount: true } }),
        tx.customer.count({ where: { AND: [where, { marketingOptIn: true }] } }),
      ]);
      return {
        total,
        page: q.page,
        pageSize: q.pageSize,
        summary: {
          members: total,
          marketing,
          pointsOutstanding: agg._sum.pointsBalance ?? 0,
          spend: toNum(agg._sum.totalSpend ?? 0n),
          visits: agg._sum.visitCount ?? 0,
        },
        items: rows.map((c) => this.rowOut(c)),
      };
    });
  }

  private rowOut(c: Prisma.CustomerGetPayload<{ include: { tier: { select: { id: true; name: true; color: true } } } }>) {
    return {
      id: c.id,
      name: c.name,
      phone: formatPhone(c.phone),
      email: c.email,
      tier: c.tier,
      points: c.pointsBalance,
      totalSpend: toNum(c.totalSpend),
      visits: c.visitCount,
      lastVisitAt: c.lastVisitAt,
      marketingOptIn: c.marketingOptIn,
      birthDate: ymd(c.birthDate),
      status: c.status,
      source: c.source,
      createdAt: c.createdAt,
    };
  }

  async segments(auth: TenantAuth) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const rows = await tx.customerSegment.findMany({ orderBy: { name: 'asc' } });
      const out = [];
      for (const s of rows) out.push({ id: s.id, name: s.name, rules: s.rules, count: await tx.customer.count({ where: await this.where(tx, s.rules as SegmentRules) }) });
      return out;
    });
  }

  async saveSegment(auth: TenantAuth, id: string | null, b: { name: string; rules: SegmentRules }) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const dup = await tx.customerSegment.findFirst({ where: { name: b.name, ...(id ? { id: { not: id } } : {}) }, select: { id: true } });
      if (dup) throw conflict('SEGMENT_NAME_TAKEN', 'Nama segmen sudah dipakai');
      const s = id
        ? await tx.customerSegment.update({ where: { id }, data: { name: b.name, rules: b.rules as Prisma.InputJsonValue } }).catch(() => {
            throw notFound('Segmen');
          })
        : await tx.customerSegment.create({ data: { tenantId: auth.tenant.id, name: b.name, rules: b.rules as Prisma.InputJsonValue, createdBy: auth.user.id } });
      return { id: s.id, name: s.name, rules: s.rules };
    });
  }

  async deleteSegment(auth: TenantAuth, id: string) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const r = await tx.customerSegment.deleteMany({ where: { id } });
      if (!r.count) throw notFound('Segmen');
      return { ok: true };
    });
  }

  // ================================================================ one customer

  async detail(auth: TenantAuth, id: string) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const c = await tx.customer.findUnique({ where: { id }, include: { tier: true } });
      if (!c) throw notFound('Pelanggan');
      const [consents, ledger, orders, referredBy, referred, reviews, tiers, spend, outlet, settings] = await Promise.all([
        tx.customerConsent.findMany({ where: { customerId: id }, orderBy: { id: 'desc' }, take: 30 }),
        tx.loyaltyEntry.findMany({ where: { customerId: id }, orderBy: { id: 'desc' }, take: 40 }),
        tx.order.findMany({
          where: { customerId: id },
          orderBy: { createdAt: 'desc' },
          take: 15,
          select: { id: true, number: true, total: true, paymentStatus: true, fulfillmentStatus: true, createdAt: true, channel: true, outlet: { select: { name: true } }, promoDiscount: true },
        }),
        c.referredById ? tx.customer.findUnique({ where: { id: c.referredById }, select: { id: true, name: true } }) : null,
        tx.referral.findMany({ where: { referrerId: id }, orderBy: { createdAt: 'desc' }, take: 20 }),
        tx.productReview.findMany({ where: { customerId: id }, orderBy: { createdAt: 'desc' }, take: 5 }),
        this.loyalty.tiers(tx),
        this.loyalty.spend365(tx, id),
        c.homeOutletId ? tx.outlet.findUnique({ where: { id: c.homeOutletId }, select: { id: true, name: true } }) : null,
        this.loyalty.settings(tx),
      ]);
      const refNames = new Map(
        (await tx.customer.findMany({ where: { id: { in: referred.map((r) => r.refereeId) } }, select: { id: true, name: true } })).map((x) => [x.id, x.name]),
      );
      const productNames = new Map((await tx.product.findMany({ where: { id: { in: reviews.map((r) => r.productId) } }, select: { id: true, name: true } })).map((p) => [p.id, p.name]));
      const latest = (p: 'membership' | 'marketing') => consents.find((x) => x.purpose === p) ?? null;
      const next = nextTier(
        tiers.map((t) => ({ ...t, minSpend: toNum(t.minSpend) })),
        spend,
      );
      return {
        id: c.id,
        name: c.name,
        phone: formatPhone(c.phone),
        email: c.email,
        birthDate: ymd(c.birthDate),
        note: c.note,
        homeOutlet: outlet,
        status: c.status,
        source: c.source,
        referralCode: c.referralCode,
        createdAt: c.createdAt,
        erasedAt: c.erasedAt,
        tier: c.tier ? { id: c.tier.id, name: c.tier.name, color: c.tier.color, multiplierBp: c.tier.earnMultiplierBp, perks: c.tier.perks } : null,
        spend365: spend,
        nextTier: next ? { id: next.tier.id, name: next.tier.name, missing: next.missing, minSpend: next.tier.minSpend } : null,
        points: c.pointsBalance,
        lifetimePoints: c.lifetimePoints,
        lastPointsAt: c.lastPointsAt,
        pointsExpireAt: settings.enabled && settings.expiryMonths && c.lastPointsAt && c.pointsBalance > 0 ? addMonths(c.lastPointsAt, settings.expiryMonths) : null,
        totalSpend: toNum(c.totalSpend),
        visits: c.visitCount,
        firstVisitAt: c.firstVisitAt,
        lastVisitAt: c.lastVisitAt,
        avgSpend: c.visitCount ? Math.round(toNum(c.totalSpend) / c.visitCount) : 0,
        consent: {
          membership: latest('membership') ? { granted: latest('membership')!.granted, at: latest('membership')!.createdAt, source: latest('membership')!.source } : null,
          marketing: latest('marketing') ? { granted: latest('marketing')!.granted, at: latest('marketing')!.createdAt, source: latest('marketing')!.source } : null,
          history: consents.map((x) => ({ purpose: x.purpose, granted: x.granted, source: x.source, at: x.createdAt })),
        },
        ledger: ledger.map((e) => ({ id: Number(e.id), kind: e.kind, points: e.points, balanceAfter: e.balanceAfter, orderId: e.orderId, note: e.note, at: e.createdAt })),
        orders: orders.map((o) => ({
          id: o.id,
          number: o.number,
          outlet: o.outlet.name,
          channel: o.channel,
          total: toNum(o.total),
          promoDiscount: toNum(o.promoDiscount),
          paymentStatus: o.paymentStatus,
          fulfillmentStatus: o.fulfillmentStatus,
          createdAt: o.createdAt,
        })),
        referredBy,
        referred: referred.map((r) => ({ id: r.refereeId, name: refNames.get(r.refereeId) ?? '—', status: r.status, at: r.createdAt })),
        reviews: reviews.map((r) => ({ product: productNames.get(r.productId) ?? '—', rating: r.rating, comment: r.comment, hidden: !!r.hiddenAt, at: r.createdAt })),
      };
    });
  }

  async create(auth: TenantAuth, b: CustomerCreateInput, source: 'pos' | 'back_office', ip?: string) {
    if (b.homeOutletId && !canAccessOutlet(auth, b.homeOutletId)) throw forbidden('Outlet di luar akses Anda');
    return this.db.tenant(ctx(auth), async (tx) => {
      const outletId = auth.device?.outletId ?? b.homeOutletId ?? null;
      const c = await this.loyalty.create(tx, { tenantId: auth.tenant.id, userId: auth.user.id, outletId, source, ip }, { ...b, homeOutletId: outletId });
      return source === 'pos' ? this.posOut(tx, c.id) : { id: c.id };
    });
  }

  async update(
    auth: TenantAuth,
    id: string,
    b: { name?: string; phone?: string; email?: string | null; birthDate?: string | null; note?: string | null; homeOutletId?: string | null; marketingOptIn?: boolean; status?: 'active' | 'archived' },
    ip?: string,
  ) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const c = await tx.customer.findUnique({ where: { id } });
      if (!c || c.status === 'erased') throw notFound('Pelanggan');
      const data: Prisma.CustomerUncheckedUpdateInput = {};
      if (b.name !== undefined) data.name = b.name;
      if (b.phone !== undefined) {
        const phone = this.loyalty.phone(b.phone);
        if (phone !== c.phone && (await tx.customer.findFirst({ where: { phone }, select: { id: true } }))) throw conflict('PHONE_TAKEN', 'Nomor HP ini sudah terdaftar sebagai member');
        data.phone = phone;
      }
      if (b.email !== undefined) data.email = b.email;
      if (b.birthDate !== undefined) data.birthDate = b.birthDate ? new Date(`${b.birthDate}T00:00:00Z`) : null;
      if (b.note !== undefined) data.note = b.note;
      if (b.homeOutletId !== undefined) data.homeOutletId = b.homeOutletId;
      if (b.status !== undefined) data.status = b.status;
      if (b.marketingOptIn !== undefined && b.marketingOptIn !== c.marketingOptIn) {
        data.marketingOptIn = b.marketingOptIn;
        await tx.customerConsent.create({ data: { tenantId: auth.tenant.id, customerId: id, purpose: 'marketing', granted: b.marketingOptIn, source: 'back_office', recordedBy: auth.user.id } });
      }
      await tx.customer.update({ where: { id }, data });
      const changed = Object.keys(data).filter((k) => k !== 'phone');
      await this.audit.log(tx, {
        tenantId: auth.tenant.id,
        actorUserId: auth.user.id,
        action: 'customer.updated',
        entityType: 'customer',
        entityId: id,
        data: { fields: [...changed, ...(data.phone ? ['phone'] : [])] },
        ip,
      });
      return { id };
    });
  }

  async adjustPoints(auth: TenantAuth, id: string, b: { points: number; note: string }, ip?: string) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const c = await tx.customer.findUnique({ where: { id } });
      if (!c || c.status !== 'active') throw notFound('Pelanggan');
      if (c.pointsBalance + b.points < 0) throw badRequest('POINTS_INSUFFICIENT', `Saldo poin hanya ${c.pointsBalance}`);
      const e = await tx.loyaltyEntry.create({ data: { tenantId: auth.tenant.id, customerId: id, kind: 'adjust', points: b.points, note: b.note, createdBy: auth.user.id } });
      await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, action: 'customer.points_adjusted', entityType: 'customer', entityId: id, data: { points: b.points, note: b.note, balance: e.balanceAfter }, ip });
      return { balance: e.balanceAfter };
    });
  }

  /**
   * Right to erasure (UU PDP): personal data is removed for good; the orders, points history and totals stay as
   * numbers without a name. Remaining points lapse.
   */
  async erase(auth: TenantAuth, id: string, reason: string, ip?: string) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const c = await tx.customer.findUnique({ where: { id } });
      if (!c) throw notFound('Pelanggan');
      if (c.status === 'erased') return { id, erased: true };
      if (c.pointsBalance > 0)
        await tx.loyaltyEntry.create({ data: { tenantId: auth.tenant.id, customerId: id, kind: 'expire', points: -c.pointsBalance, note: 'Data pelanggan dihapus', createdBy: auth.user.id } });
      await tx.customer.update({
        where: { id },
        data: { status: 'erased', erasedAt: new Date(), name: 'Pelanggan dihapus', phone: null, email: null, birthDate: null, note: null, marketingOptIn: false },
      });
      await tx.customerConsent.createMany({
        data: (['membership', 'marketing'] as const).map((purpose) => ({ tenantId: auth.tenant.id, customerId: id, purpose, granted: false, source: 'back_office' as const, recordedBy: auth.user.id })),
      });
      // the name and number typed on their orders go too
      await tx.order.updateMany({ where: { customerId: id }, data: { customerName: null, customerPhone: null } });
      await tx.productReview.updateMany({ where: { customerId: id }, data: { comment: null } });
      await tx.orderFeedback.updateMany({ where: { customerId: id }, data: { comment: null } });
      await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, action: 'customer.erased', entityType: 'customer', entityId: id, data: { reason }, ip });
      return { id, erased: true };
    });
  }

  // ================================================================ POS

  /** Till lookup: an exact phone number, or a name. The till sees a masked number only. */
  async lookup(auth: TenantAuth, q: string) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const phone = normalizePhone(q);
      const rows = await tx.customer.findMany({
        where: { status: 'active', ...(phone ? { phone } : { OR: [{ name: { contains: q.trim(), mode: 'insensitive' } }, { referralCode: q.trim().toUpperCase() }] }) },
        orderBy: [{ lastVisitAt: { sort: 'desc', nulls: 'last' } }],
        take: 8,
        include: { tier: { select: { name: true, color: true } } },
      });
      return rows.map((c) => ({ id: c.id, name: c.name, phone: maskPhone(c.phone), tier: c.tier, points: c.pointsBalance, visits: c.visitCount, lastVisitAt: c.lastVisitAt }));
    });
  }

  async pos(auth: TenantAuth, id: string) {
    return this.db.tenant(ctx(auth), (tx) => this.posOut(tx, id));
  }

  private async posOut(tx: Tx, id: string) {
    const c = await tx.customer.findUnique({ where: { id }, include: { tier: true } });
    if (!c || c.status !== 'active') throw notFound('Pelanggan');
    const rewards = await tx.reward.findMany({ where: { status: 'active' }, orderBy: [{ sortOrder: 'asc' }, { pointsCost: 'asc' }] });
    const s = await this.loyalty.settings(tx);
    return {
      id: c.id,
      name: c.name,
      phone: maskPhone(c.phone),
      tier: c.tier ? { id: c.tier.id, name: c.tier.name, color: c.tier.color, multiplierBp: c.tier.earnMultiplierBp } : null,
      points: c.pointsBalance,
      visits: c.visitCount,
      lastVisitAt: c.lastVisitAt,
      birthdayToday: !!c.birthDate && ymd(c.birthDate)!.slice(5) === new Date().toISOString().slice(5, 10),
      loyaltyEnabled: s.enabled,
      rewards: s.enabled
        ? rewards.map((r) => ({ id: r.id, name: r.name, kind: r.kind, pointsCost: r.pointsCost, value: toNum(r.value), productId: r.productId, affordable: r.pointsCost <= c.pointsBalance }))
        : [],
    };
  }

  /** The POS checks a voucher before the order is placed; the server checks again when it takes the use. */
  async checkVoucher(auth: TenantAuth, b: { code: string; customerId?: string | null; outletId?: string }) {
    const outletId = auth.device?.outletId ?? b.outletId;
    if (!outletId) throw badRequest('OUTLET_REQUIRED', 'Pilih outlet');
    if (!canAccessOutlet(auth, outletId)) throw forbidden('Outlet di luar akses Anda');
    return this.db.tenant(ctx(auth), async (tx) => {
      const outlet = await tx.outlet.findUniqueOrThrow({ where: { id: outletId }, select: { timezone: true } });
      const v = await this.promos.checkVoucher(tx, b.code, { customerId: b.customerId, today: clockAt(new Date(), outlet.timezone).date });
      return { voucherId: v.voucherId, code: v.code, rule: v.rule, remaining: v.remaining };
    });
  }

  // ================================================================ loyalty program

  async program(auth: TenantAuth) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const [settings, tiers, rewards, counts, liability, redeemed] = await Promise.all([
        this.loyalty.settings(tx),
        tx.membershipTier.findMany({ orderBy: [{ status: 'asc' }, { minSpend: 'asc' }] }),
        tx.reward.findMany({ orderBy: [{ status: 'asc' }, { sortOrder: 'asc' }, { pointsCost: 'asc' }] }),
        tx.customer.groupBy({ by: ['tierId'], where: { status: 'active' }, _count: true }),
        tx.customer.aggregate({ where: { status: 'active' }, _sum: { pointsBalance: true }, _count: true }),
        tx.$queryRaw<{ reward_id: string; n: bigint }[]>`
          SELECT reward_id, count(*) AS n FROM loyalty_ledger WHERE kind = 'redeem' AND created_at >= now() - interval '90 days' GROUP BY reward_id`,
      ]);
      const byTier = new Map(counts.map((c) => [c.tierId, c._count]));
      const products = new Map(
        (await tx.product.findMany({ where: { id: { in: rewards.map((r) => r.productId).filter((x): x is string => !!x) } }, select: { id: true, name: true } })).map((p) => [p.id, p.name]),
      );
      const red = new Map(redeemed.map((r) => [r.reward_id, Number(r.n)]));
      return {
        settings,
        members: liability._count,
        pointsOutstanding: liability._sum.pointsBalance ?? 0,
        tiers: tiers.map((t) => ({
          id: t.id,
          name: t.name,
          minSpend: toNum(t.minSpend),
          earnMultiplierBp: t.earnMultiplierBp,
          perks: t.perks,
          color: t.color,
          status: t.status,
          members: byTier.get(t.id) ?? 0,
        })),
        untiered: byTier.get(null) ?? 0,
        rewards: rewards.map((r) => ({
          id: r.id,
          name: r.name,
          kind: r.kind,
          pointsCost: r.pointsCost,
          value: toNum(r.value),
          productId: r.productId,
          product: r.productId ? (products.get(r.productId) ?? null) : null,
          status: r.status,
          sortOrder: r.sortOrder,
          redeemed90d: red.get(r.id) ?? 0,
        })),
      };
    });
  }

  async saveSettings(auth: TenantAuth, b: Partial<typeof LOYALTY_DEFAULTS>, ip?: string) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const before = await this.loyalty.settings(tx);
      const next = { ...before, ...b };
      await tx.loyaltySettings.upsert({
        where: { tenantId: auth.tenant.id },
        create: { tenantId: auth.tenant.id, ...next, earnPer: BigInt(next.earnPer), updatedBy: auth.user.id },
        update: { ...next, earnPer: BigInt(next.earnPer), updatedBy: auth.user.id },
      });
      const changes: Record<string, unknown> = {};
      for (const k of Object.keys(b) as (keyof typeof before)[]) if (before[k] !== next[k]) changes[k] = { from: before[k], to: next[k] };
      await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, action: 'loyalty.settings_updated', entityType: 'tenant', entityId: auth.tenant.id, data: changes as Prisma.InputJsonValue, ip });
      return this.loyalty.settings(tx);
    });
  }

  async saveTier(auth: TenantAuth, id: string | null, b: { name?: string; minSpend?: number; earnMultiplierBp?: number; perks?: string | null; color?: string | null; status?: 'active' | 'archived' }, ip?: string) {
    return this.db.tenant(ctx(auth), async (tx) => {
      if (b.name) {
        const dup = await tx.membershipTier.findFirst({ where: { name: b.name, ...(id ? { id: { not: id } } : {}) }, select: { id: true } });
        if (dup) throw conflict('TIER_NAME_TAKEN', 'Nama tier sudah dipakai');
      }
      const data = { ...b, ...(b.minSpend !== undefined ? { minSpend: BigInt(b.minSpend) } : {}) };
      const t = id
        ? await tx.membershipTier.update({ where: { id }, data }).catch(() => {
            throw notFound('Tier');
          })
        : await tx.membershipTier.create({ data: { tenantId: auth.tenant.id, name: b.name!, minSpend: BigInt(b.minSpend ?? 0), earnMultiplierBp: b.earnMultiplierBp ?? 10_000, perks: b.perks ?? null, color: b.color ?? null } });
      await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, action: id ? 'loyalty.tier_updated' : 'loyalty.tier_created', entityType: 'membership_tier', entityId: t.id, data: { ...b }, ip });
      // members move to the tier their spend now reaches
      const members = await tx.customer.findMany({ where: { status: 'active', OR: [{ tierId: { not: null } }, { totalSpend: { gt: 0n } }] }, select: { id: true } });
      for (const m of members) await this.loyalty.recomputeTier(tx, m.id);
      return { id: t.id };
    });
  }

  async saveReward(
    auth: TenantAuth,
    id: string | null,
    b: { name?: string; kind?: 'amount' | 'free_item'; pointsCost?: number; value?: number; productId?: string | null; sortOrder?: number; status?: 'active' | 'archived' },
    ip?: string,
  ) {
    return this.db.tenant(ctx(auth), async (tx) => {
      if (b.productId && !(await tx.product.findUnique({ where: { id: b.productId }, select: { id: true } }))) throw notFound('Menu');
      const kind = b.kind;
      const data = {
        ...b,
        ...(b.value !== undefined ? { value: BigInt(b.value) } : {}),
        ...(kind === 'amount' ? { productId: null } : {}),
        ...(kind === 'free_item' ? { value: 0n } : {}),
      };
      const r = id
        ? await tx.reward.update({ where: { id }, data }).catch((e: unknown) => {
            if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2025') throw notFound('Hadiah');
            throw badRequest('INVALID_REWARD', 'Hadiah potongan butuh nilai; hadiah menu gratis butuh menu');
          })
        : await tx.reward.create({ data: { tenantId: auth.tenant.id, name: b.name!, kind: b.kind!, pointsCost: b.pointsCost!, value: BigInt(kind === 'amount' ? (b.value ?? 0) : 0), productId: kind === 'free_item' ? b.productId! : null, sortOrder: b.sortOrder ?? 0 } });
      await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, action: id ? 'loyalty.reward_updated' : 'loyalty.reward_created', entityType: 'reward', entityId: r.id, data: { ...b }, ip });
      return { id: r.id };
    });
  }
}

function rulesOf(q: SegmentRules): SegmentRules {
  const keys: (keyof SegmentRules)[] = ['tierIds', 'minVisits', 'minSpend', 'activeWithinDays', 'inactiveForDays', 'birthdayMonth', 'marketingOnly', 'minPoints', 'homeOutletId'];
  const out: Record<string, unknown> = {};
  for (const k of keys) if (q[k] !== undefined) out[k] = q[k];
  return out as SegmentRules;
}

function addMonths(d: Date, n: number) {
  const x = new Date(d);
  x.setMonth(x.getMonth() + n);
  return x;
}
