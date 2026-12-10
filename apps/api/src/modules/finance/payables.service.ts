import { Injectable } from '@nestjs/common';
import type { BillPaymentInput } from '@tenant-os/contracts';
import type { Tx } from '@tenant-os/db';
import { addDays, agingBucket, billState, localDate, type AgingBucket } from '@tenant-os/domain';
import type { TenantAuth } from '../../common/auth-context';
import { badRequest, conflict, notFound } from '../../common/errors';
import { AuditService } from '../audit/audit.service';
import { Journals } from './journal.service';

const ymd = (d: Date) => d.toISOString().slice(0, 10);
const asDate = (s: string) => new Date(`${s}T00:00:00Z`);
export const docNo = (prefix: string, n: number) => `${prefix}-${String(n).padStart(4, '0')}`;

/**
 * Accounts payable: supplier bills (opened by credit receipts and credit expenses), payments against them,
 * and credits from purchase returns. The "Hutang usaha" account always equals the sum of open bill balances.
 */
@Injectable()
export class PayablesService {
  constructor(
    private readonly journals: Journals,
    private readonly audit: AuditService,
  ) {}

  /** An active cash or bank account: the one chosen, or the default for the payment (Kas outlet / Bank). */
  async cashAccountFor(tx: Tx, payment: 'cash' | 'bank', accountId: string | null | undefined): Promise<string> {
    const acc = accountId
      ? await tx.account.findUnique({ where: { id: accountId } })
      : await tx.account.findFirst({ where: { systemKey: payment === 'bank' ? 'BANK' : 'CASH' } });
    if (!acc || !acc.isCash || acc.status !== 'active') throw badRequest('INVALID_CASH_ACCOUNT', 'Pilih akun kas atau bank yang aktif');
    return acc.id;
  }

  async today(tx: Tx, tenantId: string) {
    return localDate(new Date(), await this.journals.timezone(tx, tenantId));
  }

  async createBill(
    tx: Tx,
    auth: TenantAuth,
    b: { supplierId: string; sourceType: 'receipt' | 'expense'; sourceId: string; reference: string | null; total: number; dueOn: string | null; issuedOn?: string },
  ) {
    const supplier = await tx.supplier.findUnique({ where: { id: b.supplierId } });
    if (!supplier) throw badRequest('UNKNOWN_SUPPLIER', 'Pemasok tidak ditemukan');
    const issuedOn = b.issuedOn ?? (await this.today(tx, auth.tenant.id));
    const dueOn = b.dueOn ?? addDays(issuedOn, supplier.paymentTermsDays);
    if (dueOn < issuedOn) throw badRequest('INVALID_DUE_DATE', 'Jatuh tempo tidak boleh sebelum tanggal tagihan');
    const number = await this.journals.nextNumber(tx, auth.tenant.id, 'bill');
    const bill = await tx.supplierBill.create({
      data: {
        tenantId: auth.tenant.id,
        number,
        supplierId: b.supplierId,
        sourceType: b.sourceType,
        sourceId: b.sourceId,
        reference: b.reference,
        issuedOn: asDate(issuedOn),
        dueOn: asDate(dueOn),
        total: BigInt(b.total),
        createdBy: auth.user.id,
      },
    });
    return { id: bill.id, number: docNo('TGH', number), dueOn };
  }

  async list(tx: Tx, tenantId: string, f: { status?: string; supplierId?: string }) {
    const today = await this.today(tx, tenantId);
    const rows = await tx.supplierBill.findMany({
      where: {
        ...(f.supplierId ? { supplierId: f.supplierId } : {}),
        ...(f.status === 'open'
          ? { status: { in: ['open', 'partially_paid'] } }
          : f.status
            ? { status: f.status as never }
            : {}),
      },
      orderBy: [{ dueOn: 'asc' }, { number: 'asc' }],
      take: 300,
    });
    const suppliers = await this.supplierNames(tx, rows.map((r) => r.supplierId));
    return {
      today,
      items: rows.map((r) => this.row(r, suppliers, today)),
    };
  }

  async get(tx: Tx, id: string) {
    const b = await tx.supplierBill.findUnique({ where: { id } });
    if (!b) throw notFound('Tagihan');
    const today = await this.today(tx, b.tenantId);
    const suppliers = await this.supplierNames(tx, [b.supplierId]);
    const payments = await tx.supplierPayment.findMany({ where: { billId: id }, orderBy: { createdAt: 'asc' } });
    const returns = await tx.purchaseReturn.findMany({ where: { billId: id }, orderBy: { createdAt: 'asc' } });
    const accounts = new Map((await tx.account.findMany({ select: { id: true, name: true, code: true } })).map((a) => [a.id, a]));
    const journals = new Map(
      (
        await tx.journalEntry.findMany({ where: { id: { in: payments.map((p) => p.journalId) } }, select: { id: true, number: true } })
      ).map((j) => [j.id, j.number]),
    );
    let source: { type: string; id: string; label: string; poId?: string } | null = null;
    if (b.sourceType === 'receipt') {
      const g = await tx.goodsReceipt.findUnique({
        where: { id: b.sourceId },
        select: { id: true, purchaseOrderId: true, reference: true },
      });
      const po = g?.purchaseOrderId ? await tx.purchaseOrder.findUnique({ where: { id: g.purchaseOrderId }, select: { id: true, number: true } }) : null;
      source = {
        type: 'receipt',
        id: b.sourceId,
        label: ['Penerimaan barang', po ? docNo('PO', po.number) : null, g?.reference].filter(Boolean).join(' · '),
        ...(po ? { poId: po.id } : {}),
      };
    } else {
      const e = await tx.expense.findUnique({ where: { id: b.sourceId }, select: { number: true, description: true } });
      source = { type: 'expense', id: b.sourceId, label: e ? `${docNo('BYA', e.number)} · ${e.description}` : 'Biaya' };
    }
    return {
      ...this.row(b, suppliers, today),
      note: b.note,
      source,
      payments: payments.map((p) => ({
        id: p.id,
        number: docNo('BYR', p.number),
        paidOn: ymd(p.paidOn),
        amount: Number(p.amount),
        account: accounts.get(p.accountId) ?? null,
        reference: p.reference,
        note: p.note,
        journal: journals.has(p.journalId) ? { id: p.journalId, number: journals.get(p.journalId)! } : null,
        createdAt: p.createdAt,
      })),
      returns: returns.map((r) => ({ id: r.id, number: docNo('RTR', r.number), total: Number(r.total), reason: r.reason, createdAt: r.createdAt })),
    };
  }

  /** Pays (part of) a bill from a cash or bank account: Dr Hutang usaha / Cr Kas or Bank. */
  async pay(tx: Tx, auth: TenantAuth, billId: string, body: BillPaymentInput, ip?: string) {
    const prior = await tx.supplierPayment.findUnique({ where: { tenantId_clientRef: { tenantId: auth.tenant.id, clientRef: body.clientRef } } });
    if (prior) return { id: prior.id, replayed: true, bill: await this.get(tx, prior.billId) };
    await tx.$queryRaw`SELECT id FROM supplier_bills WHERE id = ${billId}::uuid FOR UPDATE`;
    const b = await tx.supplierBill.findUnique({ where: { id: billId } });
    if (!b) throw notFound('Tagihan');
    if (b.status === 'paid' || b.status === 'void') throw conflict('BILL_SETTLED', 'Tagihan ini sudah lunas atau dibatalkan');
    const remaining = Number(b.total - b.paid - b.credited);
    if (body.amount > remaining)
      throw badRequest('PAYMENT_EXCEEDS_BILL', `Pembayaran melebihi sisa tagihan (Rp${remaining.toLocaleString('id-ID')})`);
    const accountId = await this.cashAccountFor(tx, 'cash', body.accountId);
    const supplier = await tx.supplier.findUniqueOrThrow({ where: { id: b.supplierId }, select: { name: true } });
    const number = await this.journals.nextNumber(tx, auth.tenant.id, 'pay');
    const je = await this.journals.post(tx, auth.tenant.id, {
      date: body.paidOn,
      description: `Bayar ${docNo('TGH', b.number)} · ${supplier.name}${body.reference ? ` · ${body.reference}` : ''}`,
      sourceType: 'supplier_payment',
      sourceKey: body.clientRef,
      sourceId: billId,
      createdBy: auth.user.id,
      lines: [
        { account: 'AP', amount: body.amount },
        { account: { id: accountId }, amount: -body.amount },
      ],
    });
    const p = await tx.supplierPayment.create({
      data: {
        tenantId: auth.tenant.id,
        number,
        clientRef: body.clientRef,
        billId,
        supplierId: b.supplierId,
        paidOn: asDate(body.paidOn),
        amount: BigInt(body.amount),
        accountId,
        reference: body.reference ?? null,
        note: body.note ?? null,
        journalId: je!.id,
        createdBy: auth.user.id,
      },
    });
    const paid = Number(b.paid) + body.amount;
    await tx.supplierBill.update({
      where: { id: billId },
      data: { paid: BigInt(paid), status: billState(Number(b.total), paid, Number(b.credited)) },
    });
    await this.audit.log(tx, {
      tenantId: auth.tenant.id,
      actorUserId: auth.user.id,
      action: 'purchasing.bill_paid',
      entityType: 'supplier_bill',
      entityId: billId,
      data: { amount: body.amount, paymentId: p.id, journal: je!.number },
      ip,
    });
    return { id: p.id, number: docNo('BYR', number), bill: await this.get(tx, billId) };
  }

  /** A purchase return settled as credit: reduces what is owed on the bill. */
  async credit(tx: Tx, billId: string, amount: number) {
    await tx.$queryRaw`SELECT id FROM supplier_bills WHERE id = ${billId}::uuid FOR UPDATE`;
    const b = await tx.supplierBill.findUnique({ where: { id: billId } });
    if (!b) throw notFound('Tagihan');
    if (b.status === 'paid' || b.status === 'void') throw conflict('BILL_SETTLED', 'Tagihan ini sudah lunas; pilih pengembalian tunai atau transfer');
    const remaining = Number(b.total - b.paid - b.credited);
    if (amount > remaining) throw badRequest('RETURN_EXCEEDS_BILL', `Nilai retur melebihi sisa tagihan ${docNo('TGH', b.number)}`);
    const credited = Number(b.credited) + amount;
    await tx.supplierBill.update({
      where: { id: billId },
      data: { credited: BigInt(credited), status: billState(Number(b.total), Number(b.paid), credited) },
    });
  }

  /** Open balances per supplier, bucketed by days past due. */
  async aging(tx: Tx, tenantId: string) {
    const today = await this.today(tx, tenantId);
    const rows = await tx.supplierBill.findMany({ where: { status: { in: ['open', 'partially_paid'] } }, orderBy: { dueOn: 'asc' } });
    const names = await this.supplierNames(tx, rows.map((r) => r.supplierId));
    const empty = (): Record<AgingBucket, number> => ({ current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0 });
    const by = new Map<string, { supplierId: string; name: string; total: number; buckets: Record<AgingBucket, number>; bills: number; nextDue: string | null }>();
    const totals = empty();
    let total = 0;
    for (const r of rows) {
      const open = Number(r.total - r.paid - r.credited);
      const bucket = agingBucket(ymd(r.dueOn), today);
      const s = by.get(r.supplierId) ?? { supplierId: r.supplierId, name: names.get(r.supplierId) ?? '—', total: 0, buckets: empty(), bills: 0, nextDue: null };
      s.total += open;
      s.buckets[bucket] += open;
      s.bills++;
      if (!s.nextDue || ymd(r.dueOn) < s.nextDue) s.nextDue = ymd(r.dueOn);
      by.set(r.supplierId, s);
      totals[bucket] += open;
      total += open;
    }
    return { today, total, buckets: totals, suppliers: [...by.values()].sort((a, b) => b.total - a.total) };
  }

  private row(
    r: { id: string; number: number; supplierId: string; sourceType: string; sourceId: string; reference: string | null; issuedOn: Date; dueOn: Date; total: bigint; paid: bigint; credited: bigint; status: string; createdAt: Date },
    suppliers: Map<string, string>,
    today: string,
  ) {
    const open = Number(r.total - r.paid - r.credited);
    const due = ymd(r.dueOn);
    const settled = r.status === 'paid' || r.status === 'void';
    return {
      id: r.id,
      number: docNo('TGH', r.number),
      supplier: { id: r.supplierId, name: suppliers.get(r.supplierId) ?? '—' },
      sourceType: r.sourceType,
      sourceId: r.sourceId,
      reference: r.reference,
      issuedOn: ymd(r.issuedOn),
      dueOn: due,
      total: Number(r.total),
      paid: Number(r.paid),
      credited: Number(r.credited),
      open,
      status: r.status,
      overdue: !settled && due < today,
      daysLate: !settled && due < today ? Math.round((Date.parse(today) - Date.parse(due)) / 86_400_000) : 0,
      createdAt: r.createdAt,
    };
  }

  async supplierNames(tx: Tx, ids: string[]) {
    const uniq = [...new Set(ids)];
    if (!uniq.length) return new Map<string, string>();
    return new Map((await tx.supplier.findMany({ where: { id: { in: uniq } }, select: { id: true, name: true } })).map((s) => [s.id, s.name]));
  }
}
