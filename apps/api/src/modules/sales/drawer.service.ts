import { Injectable } from '@nestjs/common';
import type { CashMovementKind } from '@tenant-os/contracts';
import { Prisma, type Tx } from '@tenant-os/db';
import type { TenantAuth } from '../../common/auth-context';
import { badRequest, conflict, forbidden, notFound } from '../../common/errors';
import { toNum } from '../../common/money';
import { DbService } from '../../infra/db.service';
import { AuditService } from '../audit/audit.service';
import { Journals } from '../finance/journal.service';
import { ApprovalService, type Approver } from './approval.service';
import { businessDate, isUniqueViolation } from './sales.service';

const ctx = (a: TenantAuth) => ({ tenantId: a.tenant.id, userId: a.user.id });
const has = (a: TenantAuth, p: string) => a.tenant.permissions.includes(p);

type SessionRow = Prisma.CashSessionGetPayload<{ include: { movements: true } }>;

/**
 * Phase 8: the till's cash drawer. A session is optional; selling never waits for one (no shift gate).
 *
 * Expected cash = opening float + cash payments taken at this till + cash put in − cash refunds paid at this till
 * − cash taken out. Payments count by when they were paid, so offline cash sales synced before the count are in.
 * Closing with a count writes the difference to the journal (short: other expense, over: other income); a
 * difference needs someone with cash.manage, or a manager's PIN.
 */
@Injectable()
export class DrawerService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly approval: ApprovalService,
    private readonly journals: Journals,
  ) {}

  private device(auth: TenantAuth) {
    if (!auth.device || auth.device.type !== 'pos') throw forbidden('Laci kas hanya dari perangkat kasir');
    return auth.device;
  }

  /** The open session at this till with its running expected cash, and the last one closed. */
  async current(auth: TenantAuth) {
    const d = this.device(auth);
    return this.db.tenant(ctx(auth), async (tx) => {
      const open = await tx.cashSession.findFirst({ where: { deviceId: d.id, status: 'open' }, include: { movements: { orderBy: { createdAt: 'asc' } } } });
      const last = await tx.cashSession.findFirst({ where: { deviceId: d.id, status: 'closed' }, orderBy: { closedAt: 'desc' }, include: { movements: true } });
      return { open: open ? await this.out(tx, open) : null, last: last ? await this.out(tx, last) : null };
    });
  }

  async open(auth: TenantAuth, openingFloat: number, meta: { ip?: string }) {
    if (!has(auth, 'pos.drawer')) throw forbidden('Anda tidak punya izin membuka laci kas');
    const d = this.device(auth);
    try {
      return await this.db.tenant(ctx(auth), async (tx) => {
        const s = await tx.cashSession.create({
          data: { tenantId: auth.tenant.id, outletId: d.outletId, deviceId: d.id, openingFloat: BigInt(openingFloat), openedBy: auth.user.id },
          include: { movements: true },
        });
        await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, deviceId: d.id, action: 'cash.session_opened', entityType: 'cash_session', entityId: s.id, data: { openingFloat }, ip: meta.ip });
        return this.out(tx, s);
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw conflict('DRAWER_ALREADY_OPEN', 'Laci kasir ini sudah dibuka. Tutup dulu sebelum membuka sesi baru.');
      throw e;
    }
  }

  /**
   * Cash in or out of the drawer, or the drawer opened without a sale. Opening the drawer needs pos.drawer; moving
   * money needs cash.manage or a manager's PIN. The same request twice (same key) is recorded once.
   */
  async move(auth: TenantAuth, b: { kind: CashMovementKind; amount: number; reason: string; approver?: Approver }, key: string, meta: { ip?: string }) {
    const d = this.device(auth);
    if (!has(auth, 'pos.drawer')) throw forbidden('Anda tidak punya izin membuka laci kas');
    try {
      return await this.db.tenant(ctx(auth), async (tx) => {
        const seen = await tx.cashMovement.findUnique({ where: { tenantId_idempotencyKey: { tenantId: auth.tenant.id, idempotencyKey: key } } });
        if (seen) return this.movementOut(seen);
        const approvedBy = b.kind === 'no_sale' ? null : await this.approval.require(tx, auth, 'cash.manage', d.outletId, b.approver);
        const session = await tx.cashSession.findFirst({ where: { deviceId: d.id, status: 'open' } });
        if (!session && b.kind !== 'no_sale') throw conflict('DRAWER_NOT_OPEN', 'Buka sesi laci dulu dengan modal awal sebelum memasukkan atau mengeluarkan uang.');
        if (session && b.kind !== 'no_sale' && b.kind !== 'float_in') {
          const now = await this.expected(tx, session);
          if (b.amount > now.expected) throw badRequest('DRAWER_SHORT', `Uang di laci menurut catatan hanya Rp${now.expected.toLocaleString('id-ID')}`);
        }
        const outlet = await tx.outlet.findUniqueOrThrow({ where: { id: d.outletId }, select: { timezone: true } });
        let journalId: string | null = null;
        if (b.kind === 'expense') {
          const je = await this.journals.post(tx, auth.tenant.id, {
            date: businessDate(outlet.timezone),
            description: `Bayar dari laci kas: ${b.reason}`,
            sourceType: 'cash_drawer',
            sourceKey: `move:${key}`,
            createdBy: auth.user.id,
            shiftIfClosed: true,
            lines: [
              { account: 'OTHER_EXPENSE', outletId: d.outletId, amount: b.amount, memo: b.reason },
              { account: 'CASH', outletId: d.outletId, amount: -b.amount, memo: b.reason },
            ],
          });
          journalId = je?.id ?? null;
        }
        const m = await tx.cashMovement.create({
          data: {
            tenantId: auth.tenant.id,
            sessionId: session?.id ?? null,
            outletId: d.outletId,
            deviceId: d.id,
            kind: b.kind,
            amount: BigInt(b.amount),
            reason: b.reason,
            idempotencyKey: key,
            createdBy: auth.user.id,
            approvedBy: approvedBy && approvedBy !== auth.user.id ? approvedBy : null,
            journalId,
          },
        });
        await this.audit.log(tx, {
          tenantId: auth.tenant.id,
          actorUserId: auth.user.id,
          deviceId: d.id,
          action: b.kind === 'no_sale' ? 'cash.drawer_opened' : 'cash.movement',
          entityType: 'cash_movement',
          entityId: m.id,
          data: { kind: b.kind, amount: b.amount, reason: b.reason, approvedBy: m.approvedBy, sessionId: session?.id ?? null },
          ip: meta.ip,
        });
        return this.movementOut(m);
      });
    } catch (e) {
      // the same key raced itself: report the one that won
      if (isUniqueViolation(e)) {
        const m = await this.db.tenant(ctx(auth), (tx) => tx.cashMovement.findUnique({ where: { tenantId_idempotencyKey: { tenantId: auth.tenant.id, idempotencyKey: key } } }));
        if (m) return this.movementOut(m);
      }
      throw e;
    }
  }

  async close(auth: TenantAuth, b: { countedCash: number; note?: string | null; approver?: Approver }, meta: { ip?: string }) {
    const d = this.device(auth);
    if (!has(auth, 'pos.drawer')) throw forbidden('Anda tidak punya izin menutup laci kas');
    return this.db.tenant(ctx(auth), async (tx) => {
      const s = await tx.cashSession.findFirst({ where: { deviceId: d.id, status: 'open' } });
      if (!s) throw conflict('DRAWER_NOT_OPEN', 'Tidak ada sesi laci yang terbuka di kasir ini');
      await tx.$queryRaw`SELECT id FROM cash_sessions WHERE id = ${s.id}::uuid FOR UPDATE`;
      const closedAt = new Date();
      const { expected } = await this.expected(tx, s, closedAt);
      const variance = b.countedCash - expected;
      let approvedBy: string | null = null;
      if (variance !== 0) {
        if (!b.note?.trim()) throw badRequest('NOTE_REQUIRED', 'Ada selisih kas: tulis catatan penyebabnya');
        approvedBy = await this.approval.require(tx, auth, 'cash.manage', d.outletId, b.approver);
      }
      const outlet = await tx.outlet.findUniqueOrThrow({ where: { id: d.outletId }, select: { timezone: true } });
      const je =
        variance === 0
          ? null
          : await this.journals.post(tx, auth.tenant.id, {
              date: businessDate(outlet.timezone, closedAt),
              description: variance < 0 ? 'Selisih kurang laci kas' : 'Selisih lebih laci kas',
              sourceType: 'cash_drawer',
              sourceKey: `close:${s.id}`,
              sourceId: s.id,
              createdBy: auth.user.id,
              shiftIfClosed: true,
              lines:
                variance < 0
                  ? [
                      { account: 'OTHER_EXPENSE', outletId: d.outletId, amount: -variance, memo: b.note ?? null },
                      { account: 'CASH', outletId: d.outletId, amount: variance, memo: b.note ?? null },
                    ]
                  : [
                      { account: 'CASH', outletId: d.outletId, amount: variance, memo: b.note ?? null },
                      { account: 'OTHER_INCOME', outletId: d.outletId, amount: -variance, memo: b.note ?? null },
                    ],
            });
      const closed = await tx.cashSession.update({
        where: { id: s.id },
        data: {
          status: 'closed',
          closedAt,
          closedBy: auth.user.id,
          expectedCash: BigInt(expected),
          countedCash: BigInt(b.countedCash),
          variance: BigInt(variance),
          closeNote: b.note?.trim() || null,
          journalId: je?.id ?? null,
        },
        include: { movements: true },
      });
      await this.audit.log(tx, {
        tenantId: auth.tenant.id,
        actorUserId: auth.user.id,
        deviceId: d.id,
        action: 'cash.session_closed',
        entityType: 'cash_session',
        entityId: s.id,
        data: { expected, counted: b.countedCash, variance, note: b.note ?? null, approvedBy: approvedBy !== auth.user.id ? approvedBy : null },
        ip: meta.ip,
      });
      return this.out(tx, closed);
    });
  }

  // ---------------------------------------------------------------- back office
  async list(auth: TenantAuth, q: { page: number; pageSize: number; outletId?: string; status?: 'open' | 'closed' }) {
    if (!has(auth, 'cash.manage') && !has(auth, 'sales.read')) throw forbidden();
    const scope = auth.tenant.allOutlets ? null : auth.tenant.outletIds;
    if (q.outletId && scope && !scope.includes(q.outletId)) throw forbidden('Outlet di luar akses Anda');
    return this.db.tenant(ctx(auth), async (tx) => {
      const where = { ...(q.outletId ? { outletId: q.outletId } : scope ? { outletId: { in: scope } } : {}), ...(q.status ? { status: q.status } : {}) };
      const [total, rows] = await Promise.all([
        tx.cashSession.count({ where }),
        tx.cashSession.findMany({ where, orderBy: { openedAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize, include: { movements: true } }),
      ]);
      return { total, page: q.page, pageSize: q.pageSize, items: await Promise.all(rows.map((r) => this.out(tx, r))) };
    });
  }

  async get(auth: TenantAuth, id: string) {
    if (!has(auth, 'cash.manage') && !has(auth, 'sales.read')) throw forbidden();
    return this.db.tenant(ctx(auth), async (tx) => {
      const s = await tx.cashSession.findUnique({ where: { id }, include: { movements: { orderBy: { createdAt: 'asc' } } } });
      const scope = auth.tenant.allOutlets ? null : auth.tenant.outletIds;
      if (!s || (scope && !scope.includes(s.outletId))) throw notFound('Sesi laci');
      return this.out(tx, s);
    });
  }

  // ---------------------------------------------------------------- helpers
  private async expected(tx: Tx, s: { id: string; deviceId: string; openedAt: Date; openingFloat: bigint; closedAt?: Date | null }, until?: Date) {
    const to = until ?? s.closedAt ?? new Date();
    const [pay] = await tx.$queryRaw<{ cash: bigint | null; n: number }[]>`
      SELECT sum(amount)::bigint AS cash, count(*)::int AS n FROM payments
      WHERE device_id = ${s.deviceId}::uuid AND method = 'cash' AND status = 'succeeded' AND paid_at >= ${s.openedAt} AND paid_at < ${to}`;
    const [ref] = await tx.$queryRaw<{ cash: bigint | null; n: number }[]>`
      SELECT sum(amount)::bigint AS cash, count(*)::int AS n FROM refunds
      WHERE device_id = ${s.deviceId}::uuid AND method = 'cash' AND created_at >= ${s.openedAt} AND created_at < ${to}`;
    const mv = await tx.cashMovement.groupBy({ by: ['kind'], where: { sessionId: s.id }, _sum: { amount: true } });
    const sum = (k: CashMovementKind) => toNum(mv.find((m) => m.kind === k)?._sum.amount ?? 0n);
    const cashSales = toNum(pay?.cash ?? 0n);
    const cashRefunds = toNum(ref?.cash ?? 0n);
    const floatIn = sum('float_in');
    const drops = sum('drop');
    const expenses = sum('expense');
    const expected = toNum(s.openingFloat) + cashSales - cashRefunds + floatIn - drops - expenses;
    return { expected, cashSales, cashPayments: pay?.n ?? 0, cashRefunds, refunds: ref?.n ?? 0, floatIn, drops, expenses };
  }

  private async out(tx: Tx, s: SessionRow) {
    const sums = await this.expected(tx, s);
    const users = await tx.user.findMany({ where: { id: { in: [s.openedBy, s.closedBy, ...s.movements.flatMap((m) => [m.createdBy, m.approvedBy])].filter((x): x is string => !!x) } }, select: { id: true, name: true } });
    const name = (id: string | null) => (id ? (users.find((u) => u.id === id)?.name ?? null) : null);
    const [dev, outlet] = await Promise.all([
      tx.device.findUnique({ where: { id: s.deviceId }, select: { name: true } }),
      tx.outlet.findUnique({ where: { id: s.outletId }, select: { id: true, name: true, code: true } }),
    ]);
    return {
      id: s.id,
      status: s.status,
      outlet,
      device: { id: s.deviceId, name: dev?.name ?? '' },
      openingFloat: toNum(s.openingFloat),
      openedAt: s.openedAt,
      openedBy: name(s.openedBy),
      closedAt: s.closedAt,
      closedBy: name(s.closedBy),
      // while open: the running figure; once closed: what was expected at the count
      expectedCash: s.expectedCash !== null ? toNum(s.expectedCash) : sums.expected,
      countedCash: s.countedCash !== null ? toNum(s.countedCash) : null,
      variance: s.variance !== null ? toNum(s.variance) : null,
      closeNote: s.closeNote,
      breakdown: sums,
      movements: s.movements.map((m) => ({ ...this.movementOut(m), createdByName: name(m.createdBy), approvedByName: name(m.approvedBy) })),
    };
  }

  private movementOut(m: { id: string; kind: CashMovementKind; amount: bigint; reason: string; createdAt: Date; sessionId: string | null; approvedBy: string | null }) {
    return { id: m.id, kind: m.kind, amount: toNum(m.amount), reason: m.reason, createdAt: m.createdAt, sessionId: m.sessionId, approved: !!m.approvedBy };
  }
}

