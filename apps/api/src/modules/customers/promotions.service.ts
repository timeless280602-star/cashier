import { randomInt } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import type { PromotionInput } from '@tenant-os/contracts';
import { Prisma, type Tx } from '@tenant-os/db';
import { clockAt, promoBlock, PROMO_BLOCK_TEXT, type PromoChannel, type PromoContext, type PromoRule } from '@tenant-os/domain';
import type { TenantAuth } from '../../common/auth-context';
import { AppError, badRequest, conflict, notFound } from '../../common/errors';
import { toNum } from '../../common/money';
import { DbService } from '../../infra/db.service';
import { AuditService } from '../audit/audit.service';

const ctx = (a: TenantAuth) => ({ tenantId: a.tenant.id, userId: a.user.id });
const ymd = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);
const day = (s: string | null | undefined) => (s ? new Date(`${s}T00:00:00Z`) : null);
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

type PromoRow = Prisma.PromotionGetPayload<object>;
type VoucherRow = Prisma.VoucherGetPayload<{ include: { promotion: true } }>;

export interface VoucherHit {
  voucherId: string;
  code: string;
  rule: PromoRule;
  remaining: number | null;
  row: VoucherRow;
}

const voucherError = (code: string, message: string) => new AppError(HttpStatus.CONFLICT, code, message);

/**
 * Promotions and vouchers. The rules themselves live in the domain package (one engine for the POS,
 * the guest page and the API); this service loads them, checks vouchers and keeps voucher counts.
 */
@Injectable()
export class PromotionService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  toRule(p: PromoRow): PromoRule {
    return {
      id: p.id,
      name: p.name,
      kind: p.kind,
      value: toNum(p.value),
      maxDiscount: p.maxDiscount === null ? null : toNum(p.maxDiscount),
      buyQty: p.buyQty,
      getQty: p.getQty,
      priority: p.priority,
      stackable: p.stackable,
      productIds: p.productIds,
      categoryIds: p.categoryIds,
      minSubtotal: p.minSubtotal === null ? null : toNum(p.minSubtotal),
      orderTypes: p.orderTypes,
      channels: p.channels,
      outletIds: p.outletIds,
      daysOfWeek: p.daysOfWeek,
      timeStart: p.timeStart,
      timeEnd: p.timeEnd,
      startsOn: ymd(p.startsOn),
      endsOn: ymd(p.endsOn),
      memberOnly: p.memberOnly,
      tierIds: p.tierIds,
      voucherOnly: p.voucherOnly,
    };
  }

  /** Active promotions that can still apply (not ended), for the engine. */
  async activeRules(tx: Tx, today: string): Promise<PromoRule[]> {
    const rows = await tx.promotion.findMany({
      where: { status: 'active', OR: [{ endsOn: null }, { endsOn: { gte: day(today)! } }] },
      orderBy: [{ priority: 'asc' }, { id: 'asc' }],
    });
    return rows.map((r) => this.toRule(r));
  }

  /** What the POS or the guest page needs to show the same totals as the server. */
  async rulesFor(tx: Tx, outletId: string, channel: PromoChannel, today: string, opts: { guest?: boolean } = {}) {
    const rules = await this.activeRules(tx, today);
    return rules
      .filter(
        (r) =>
          (!r.outletIds.length || r.outletIds.includes(outletId)) &&
          (!r.channels.length || r.channels.includes(channel)) &&
          // a guest page never sees member or voucher-only promotions (it cannot verify a member)
          (!opts.guest || (!r.memberOnly && !r.tierIds.length && !r.voucherOnly)),
      )
      // the guest page does not know outlet ids: the list is already for this outlet
      .map((r) => (opts.guest ? { ...r, outletIds: [] } : r));
  }

  context(o: { outletId: string; timezone: string; channel: PromoChannel; type: PromoContext['type']; member: PromoContext['member']; voucherPromoId?: string | null; at?: Date }): PromoContext {
    return {
      outletId: o.outletId,
      channel: o.channel,
      type: o.type,
      clock: clockAt(o.at ?? new Date(), o.timezone),
      member: o.member,
      voucherPromoId: o.voucherPromoId ?? null,
    };
  }

  /** A voucher that may be used right now by this customer (counts are checked again when it is consumed). */
  async checkVoucher(tx: Tx, code: string, o: { customerId?: string | null; today: string }): Promise<VoucherHit> {
    const v = await tx.voucher.findFirst({ where: { code: code.toUpperCase() }, include: { promotion: true } });
    if (!v) throw voucherError('VOUCHER_NOT_FOUND', 'Kode voucher tidak dikenal');
    if (!v.active || v.promotion.status !== 'active') throw voucherError('VOUCHER_INACTIVE', 'Voucher ini tidak aktif');
    const starts = ymd(v.startsOn) ?? ymd(v.promotion.startsOn);
    const ends = [ymd(v.endsOn), ymd(v.promotion.endsOn)].filter(Boolean).sort()[0] ?? null;
    if (starts && o.today < starts) throw voucherError('VOUCHER_NOT_STARTED', `Voucher berlaku mulai ${starts}`);
    if (ends && o.today > ends) throw voucherError('VOUCHER_EXPIRED', 'Masa berlaku voucher sudah habis');
    if (v.usageLimit !== null && v.usedCount >= v.usageLimit) throw voucherError('VOUCHER_USED_UP', 'Kuota voucher sudah habis');
    if (v.perCustomerLimit !== null) {
      if (!o.customerId) throw voucherError('VOUCHER_NEEDS_MEMBER', 'Voucher ini per member: pilih pelanggan dulu');
      const used = await tx.voucherRedemption.count({ where: { voucherId: v.id, customerId: o.customerId, status: 'applied' } });
      if (used >= v.perCustomerLimit) throw voucherError('VOUCHER_CUSTOMER_LIMIT', 'Pelanggan ini sudah memakai voucher ini');
    }
    const rule = this.toRule(v.promotion);
    // the voucher's own dates narrow the promotion's
    return {
      row: v,
      voucherId: v.id,
      code: v.code,
      rule: { ...rule, startsOn: starts, endsOn: ends },
      remaining: v.usageLimit === null ? null : v.usageLimit - v.usedCount,
    };
  }

  /** Why the voucher's promotion does not apply to this order (for a clear message). */
  explain(rule: PromoRule, ctx: PromoContext, lines: Parameters<typeof promoBlock>[2], subtotal: number) {
    const b = promoBlock(rule, ctx, lines, subtotal) ?? 'no_discount';
    const extra = b === 'min_subtotal' && rule.minSubtotal ? ` (min. Rp${rule.minSubtotal.toLocaleString('id-ID')})` : '';
    return voucherError('VOUCHER_NOT_APPLICABLE', `Voucher belum bisa dipakai: ${PROMO_BLOCK_TEXT[b]}${extra}`);
  }

  /**
   * Takes one use of the voucher for the order. The UPDATE … WHERE used_count < usage_limit is the guard:
   * parallel orders queue on the voucher row and the one past the limit gets no row back. The database
   * CHECK (used_count <= usage_limit) refuses it as well.
   */
  async consume(tx: Tx, v: { voucherId: string; perCustomerLimit: number | null }, orderId: string, customerId: string | null, amount: number) {
    const rows = await tx.$queryRaw<{ used_count: number }[]>`
      UPDATE vouchers SET used_count = used_count + 1, updated_at = now()
      WHERE id = ${v.voucherId}::uuid AND active AND (usage_limit IS NULL OR used_count < usage_limit)
      RETURNING used_count`;
    if (!rows.length) throw voucherError('VOUCHER_USED_UP', 'Kuota voucher sudah habis');
    if (v.perCustomerLimit !== null && customerId) {
      // the row lock above serialises uses of this voucher, so this count is exact
      const used = await tx.voucherRedemption.count({ where: { voucherId: v.voucherId, customerId, status: 'applied' } });
      if (used >= v.perCustomerLimit) throw voucherError('VOUCHER_CUSTOMER_LIMIT', 'Pelanggan ini sudah memakai voucher ini');
    }
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { tenantId: true } });
    await tx.voucherRedemption.create({ data: { tenantId: order.tenantId, voucherId: v.voucherId, orderId, customerId, amount: BigInt(amount) } });
  }

  /** A cancelled or lapsed order gives its voucher use back. */
  async release(tx: Tx, orderId: string) {
    const used = await tx.voucherRedemption.findMany({ where: { orderId, status: 'applied' } });
    for (const r of used) {
      await tx.voucherRedemption.update({ where: { id: r.id }, data: { status: 'released', releasedAt: new Date() } });
      await tx.$executeRaw`UPDATE vouchers SET used_count = used_count - 1, updated_at = now() WHERE id = ${r.voucherId}::uuid AND used_count > 0`;
    }
    return used.length;
  }

  // ================================================================ back office

  async list(auth: TenantAuth, q: { status?: string }) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const rows = await tx.promotion.findMany({
        where: q.status ? { status: q.status as any } : { status: { not: 'archived' } },
        orderBy: [{ status: 'asc' }, { priority: 'asc' }, { createdAt: 'desc' }],
        include: { _count: { select: { vouchers: true } } },
      });
      const since = new Date(Date.now() - 30 * 86_400_000);
      const stats = await tx.$queryRaw<{ promotion_id: string; orders: bigint; amount: bigint }[]>`
        SELECT op.promotion_id, count(DISTINCT op.order_id) AS orders, sum(op.amount)::bigint AS amount
        FROM order_promotions op JOIN orders o ON o.id = op.order_id
        WHERE op.promotion_id IS NOT NULL AND o.payment_status IN ('paid', 'partially_refunded') AND op.created_at >= ${since}
        GROUP BY op.promotion_id`;
      const byId = new Map(stats.map((s) => [s.promotion_id, s]));
      const today = new Date().toISOString().slice(0, 10);
      return rows.map((p) => ({
        ...this.out(p),
        state: this.state(p, today),
        voucherCount: p._count.vouchers,
        last30: { orders: Number(byId.get(p.id)?.orders ?? 0), discount: toNum(byId.get(p.id)?.amount ?? 0n) },
      }));
    });
  }

  private state(p: PromoRow, today: string): 'active' | 'scheduled' | 'ended' | 'paused' | 'archived' {
    if (p.status !== 'active') return p.status;
    if (p.endsOn && ymd(p.endsOn)! < today) return 'ended';
    if (p.startsOn && ymd(p.startsOn)! > today) return 'scheduled';
    return 'active';
  }

  out(p: PromoRow) {
    return { ...this.toRule(p), description: p.description, status: p.status, createdAt: p.createdAt, updatedAt: p.updatedAt };
  }

  async get(auth: TenantAuth, id: string) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const p = await tx.promotion.findUnique({ where: { id } });
      if (!p) throw notFound('Promo');
      const [vouchers, recent, totals] = await Promise.all([
        tx.voucher.aggregate({ where: { promotionId: id }, _count: true, _sum: { usedCount: true } }),
        tx.orderPromotion.findMany({
          where: { promotionId: id },
          orderBy: { createdAt: 'desc' },
          take: 12,
          include: { order: { select: { id: true, number: true, total: true, paymentStatus: true, businessDate: true, outlet: { select: { name: true } } } } },
        }),
        tx.$queryRaw<{ orders: bigint; amount: bigint | null; sales: bigint | null }[]>`
          SELECT count(DISTINCT op.order_id) AS orders, sum(op.amount)::bigint AS amount, sum(o.total)::bigint AS sales
          FROM order_promotions op JOIN orders o ON o.id = op.order_id
          WHERE op.promotion_id = ${id}::uuid AND o.payment_status IN ('paid', 'partially_refunded')`,
      ]);
      const t = totals[0]!;
      return {
        ...this.out(p),
        state: this.state(p, new Date().toISOString().slice(0, 10)),
        vouchers: { count: vouchers._count, used: vouchers._sum.usedCount ?? 0 },
        totals: { orders: Number(t.orders), discount: toNum(t.amount ?? 0n), sales: toNum(t.sales ?? 0n) },
        recent: recent.map((r) => ({
          orderId: r.order.id,
          number: r.order.number,
          outlet: r.order.outlet.name,
          date: ymd(r.order.businessDate),
          amount: toNum(r.amount),
          total: toNum(r.order.total),
          paymentStatus: r.order.paymentStatus,
        })),
      };
    });
  }

  private data(b: Partial<PromotionInput>) {
    const d: Record<string, unknown> = { ...b };
    for (const k of ['value', 'maxDiscount', 'minSubtotal'] as const) if (k in b) d[k] = b[k] === null || b[k] === undefined ? null : BigInt(b[k] as number);
    for (const k of ['startsOn', 'endsOn'] as const) if (k in b) d[k] = day(b[k] as string | null);
    if ('kind' in b && b.kind !== 'buy_x_get_y') {
      d.buyQty = null;
      d.getQty = null;
    }
    return d;
  }

  private async checkRefs(tx: Tx, b: Partial<PromotionInput>) {
    const count = async (ids: string[] | undefined, model: 'product' | 'category' | 'outlet' | 'membershipTier') =>
      ids?.length ? (tx[model] as any).count({ where: { id: { in: ids } } }) : 0;
    const checks: [string[] | undefined, 'product' | 'category' | 'outlet' | 'membershipTier', string][] = [
      [b.productIds, 'product', 'Menu'],
      [b.categoryIds, 'category', 'Kategori'],
      [b.outletIds, 'outlet', 'Outlet'],
      [b.tierIds, 'membershipTier', 'Tier'],
    ];
    for (const [ids, model, what] of checks) if (ids?.length && (await count(ids, model)) !== new Set(ids).size) throw notFound(what);
  }

  async create(auth: TenantAuth, b: PromotionInput, ip?: string) {
    return this.db.tenant(ctx(auth), async (tx) => {
      await this.checkRefs(tx, b);
      const p = await tx.promotion.create({ data: { tenantId: auth.tenant.id, createdBy: auth.user.id, ...(this.data(b) as any) } });
      await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, action: 'promotion.created', entityType: 'promotion', entityId: p.id, data: { name: p.name, kind: p.kind }, ip });
      return this.out(p);
    });
  }

  async update(auth: TenantAuth, id: string, b: Partial<PromotionInput> & { status?: 'active' | 'paused' | 'archived' }, ip?: string) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const before = await tx.promotion.findUnique({ where: { id } });
      if (!before) throw notFound('Promo');
      await this.checkRefs(tx, b);
      const merged = { ...this.toRule(before), ...b } as PromoRule;
      if (['order_percent', 'item_percent', 'buy_x_get_y'].includes(merged.kind) && merged.value > 100) throw badRequest('VALIDATION_FAILED', 'Persen maksimal 100');
      if (merged.kind === 'buy_x_get_y' && (!merged.buyQty || !merged.getQty)) throw badRequest('VALIDATION_FAILED', 'Isi jumlah beli dan gratis');
      const p = await tx.promotion.update({ where: { id }, data: this.data(b) as any });
      const changes: Record<string, unknown> = {};
      const a = this.out(before) as Record<string, unknown>;
      const z = this.out(p) as Record<string, unknown>;
      for (const k of Object.keys(b)) if (JSON.stringify(a[k]) !== JSON.stringify(z[k])) changes[k] = { from: a[k], to: z[k] };
      await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, action: 'promotion.updated', entityType: 'promotion', entityId: id, data: changes as Prisma.InputJsonValue, ip });
      return this.out(p);
    });
  }

  // ---------------------------------------------------------------- vouchers

  private newCode(prefix: string) {
    let c = prefix ? `${prefix}-` : '';
    for (let i = 0; i < 6; i++) c += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
    return c;
  }

  async vouchers(auth: TenantAuth, q: { promotionId?: string; q?: string; page: number; pageSize: number }) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const where: Prisma.VoucherWhereInput = {
        ...(q.promotionId ? { promotionId: q.promotionId } : {}),
        ...(q.q ? { code: { contains: q.q.toUpperCase() } } : {}),
        promotion: { status: { not: 'archived' } },
      };
      const [total, rows] = await Promise.all([
        tx.voucher.count({ where }),
        tx.voucher.findMany({
          where,
          orderBy: [{ createdAt: 'desc' }, { code: 'asc' }],
          skip: (q.page - 1) * q.pageSize,
          take: q.pageSize,
          include: { promotion: { select: { id: true, name: true, kind: true, value: true, status: true } } },
        }),
      ]);
      const today = new Date().toISOString().slice(0, 10);
      return {
        total,
        page: q.page,
        pageSize: q.pageSize,
        items: rows.map((v) => ({
          ...this.voucherOut(v),
          promotion: { id: v.promotion.id, name: v.promotion.name, kind: v.promotion.kind, value: toNum(v.promotion.value), status: v.promotion.status },
          state: !v.active ? 'inactive' : v.usageLimit !== null && v.usedCount >= v.usageLimit ? 'used_up' : v.endsOn && ymd(v.endsOn)! < today ? 'expired' : 'active',
        })),
      };
    });
  }

  voucherOut(v: Prisma.VoucherGetPayload<object>) {
    return {
      id: v.id,
      code: v.code,
      promotionId: v.promotionId,
      usageLimit: v.usageLimit,
      usedCount: v.usedCount,
      perCustomerLimit: v.perCustomerLimit,
      startsOn: ymd(v.startsOn),
      endsOn: ymd(v.endsOn),
      active: v.active,
      batch: v.batch,
      createdAt: v.createdAt,
    };
  }

  async createVouchers(
    auth: TenantAuth,
    b: { promotionId: string; code?: string; count?: number; prefix?: string; usageLimit?: number | null; perCustomerLimit?: number | null; startsOn?: string | null; endsOn?: string | null },
    ip?: string,
  ) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const p = await tx.promotion.findUnique({ where: { id: b.promotionId } });
      if (!p || p.status === 'archived') throw notFound('Promo');
      const base = {
        tenantId: auth.tenant.id,
        promotionId: p.id,
        usageLimit: b.usageLimit ?? (b.count ? 1 : null),
        perCustomerLimit: b.perCustomerLimit ?? null,
        startsOn: day(b.startsOn ?? null),
        endsOn: day(b.endsOn ?? null),
        createdBy: auth.user.id,
      };
      let codes: string[];
      let batch: string | null = null;
      if (b.code) {
        if (await tx.voucher.findFirst({ where: { code: b.code }, select: { id: true } })) throw conflict('VOUCHER_CODE_TAKEN', 'Kode voucher ini sudah dipakai');
        codes = [b.code];
      } else {
        batch = `${(b.prefix || 'V').toUpperCase()}-${new Date().toISOString().slice(0, 10)}-${randomInt(1000, 9999)}`;
        const taken = new Set((await tx.voucher.findMany({ where: { code: { startsWith: b.prefix ? `${b.prefix}-` : '' } }, select: { code: true } })).map((v) => v.code));
        codes = [];
        while (codes.length < b.count!) {
          const c = this.newCode(b.prefix ?? '');
          if (!taken.has(c)) {
            taken.add(c);
            codes.push(c);
          }
        }
      }
      await tx.voucher.createMany({ data: codes.map((code) => ({ ...base, code, batch })) });
      await this.audit.log(tx, {
        tenantId: auth.tenant.id,
        actorUserId: auth.user.id,
        action: 'voucher.created',
        entityType: 'promotion',
        entityId: p.id,
        data: { count: codes.length, batch, usageLimit: base.usageLimit, ...(codes.length === 1 ? { code: codes[0] } : {}) },
        ip,
      });
      const rows = await tx.voucher.findMany({ where: { code: { in: codes } }, orderBy: { code: 'asc' } });
      return { batch, items: rows.map((v) => this.voucherOut(v)) };
    });
  }

  async updateVoucher(auth: TenantAuth, id: string, b: { active?: boolean; usageLimit?: number | null; perCustomerLimit?: number | null; endsOn?: string | null }, ip?: string) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const v = await tx.voucher.findUnique({ where: { id } });
      if (!v) throw notFound('Voucher');
      if (b.usageLimit !== undefined && b.usageLimit !== null && b.usageLimit < v.usedCount)
        throw badRequest('LIMIT_BELOW_USED', `Kuota tidak bisa di bawah pemakaian (${v.usedCount})`);
      const upd = await tx.voucher.update({
        where: { id },
        data: {
          ...(b.active !== undefined ? { active: b.active } : {}),
          ...(b.usageLimit !== undefined ? { usageLimit: b.usageLimit } : {}),
          ...(b.perCustomerLimit !== undefined ? { perCustomerLimit: b.perCustomerLimit } : {}),
          ...(b.endsOn !== undefined ? { endsOn: day(b.endsOn) } : {}),
        },
      });
      await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, action: 'voucher.updated', entityType: 'voucher', entityId: id, data: { code: v.code, ...b }, ip });
      return this.voucherOut(upd);
    });
  }
}
