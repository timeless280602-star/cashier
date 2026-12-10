import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { CashTransferInput, ExpenseInput, ManualJournalInput } from '@tenant-os/contracts';
import type { Tx } from '@tenant-os/db';
import { canAccessOutlet, type TenantAuth } from '../../common/auth-context';
import { badRequest, conflict, forbidden, notFound } from '../../common/errors';
import { AuditService } from '../audit/audit.service';
import { isUniqueViolation } from '../inventory/inventory.service';
import { Journals } from './journal.service';
import { docNo, PayablesService } from './payables.service';

const ymd = (d: Date) => d.toISOString().slice(0, 10);
const asDate = (s: string) => new Date(`${s}T00:00:00Z`);
const has = (a: TenantAuth, p: string) => a.tenant.permissions.includes(p);

/** Accounts that only automatic postings may touch, so the stock ledger and the bills stay in step with them. */
const AUTO_ONLY = new Set(['INVENTORY', 'INVENTORY_TRANSIT', 'AP']);
const EXPENSE_TYPES = new Set(['expense', 'other_expense', 'asset', 'cogs']);

export const SOURCE_LABEL: Record<string, string> = {
  order: 'Penjualan',
  refund: 'Refund',
  stock: 'Stok',
  waste: 'Waste pesanan',
  supplier_payment: 'Bayar pemasok',
  expense: 'Biaya',
  expense_void: 'Biaya dibatalkan',
  cash_transfer: 'Pindah kas/bank',
  cash_drawer: 'Laci kas',
  manual: 'Jurnal manual',
  reversal: 'Pembalik',
};

/** Chart of accounts, expenses, cash transfers, manual journals, reversals and closing the books. */
@Injectable()
export class FinanceService {
  constructor(
    private readonly journals: Journals,
    private readonly payables: PayablesService,
    private readonly audit: AuditService,
  ) {}

  // ================================================================ accounts

  async accounts(tx: Tx, auth: TenantAuth, opts: { all?: boolean } = {}) {
    const rows = await tx.account.findMany({ where: opts.all ? {} : { status: 'active' }, orderBy: { code: 'asc' } });
    const showBalance = has(auth, 'finance.read');
    const bal = showBalance
      ? await tx.$queryRaw<{ account_id: string; d: bigint; c: bigint; n: bigint }[]>`
          SELECT account_id, SUM(debit) AS d, SUM(credit) AS c, COUNT(*) AS n FROM journal_lines GROUP BY account_id`
      : [];
    return rows.map((a) => {
      const b = bal.find((x) => x.account_id === a.id);
      const debit = Number(b?.d ?? 0);
      const credit = Number(b?.c ?? 0);
      const debitNormal = ['asset', 'cogs', 'expense', 'other_expense'].includes(a.type);
      return {
        id: a.id,
        code: a.code,
        name: a.name,
        type: a.type,
        systemKey: a.systemKey,
        isCash: a.isCash,
        description: a.description,
        status: a.status,
        autoOnly: !!a.systemKey && AUTO_ONLY.has(a.systemKey),
        ...(showBalance ? { balance: debitNormal ? debit - credit : credit - debit, lines: Number(b?.n ?? 0) } : {}),
      };
    });
  }

  async createAccount(tx: Tx, auth: TenantAuth, body: { code: string; name: string; type: string; isCash: boolean; description?: string | null }, ip?: string) {
    try {
      const a = await tx.account.create({
        data: { tenantId: auth.tenant.id, code: body.code, name: body.name, type: body.type as never, isCash: body.isCash, description: body.description ?? null },
      });
      await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, action: 'finance.account_created', entityType: 'account', entityId: a.id, data: { code: a.code, name: a.name, type: a.type }, ip });
      return a;
    } catch (e) {
      if (isUniqueViolation(e)) throw conflict('ACCOUNT_CODE_TAKEN', `Kode akun ${body.code} sudah dipakai`);
      throw e;
    }
  }

  async updateAccount(tx: Tx, auth: TenantAuth, id: string, body: { code?: string; name?: string; description?: string | null; status?: 'active' | 'archived' }, ip?: string) {
    const a = await tx.account.findUnique({ where: { id } });
    if (!a) throw notFound('Akun');
    if (body.status === 'archived' && a.systemKey) throw conflict('SYSTEM_ACCOUNT', 'Akun sistem dipakai jurnal otomatis dan tidak bisa diarsipkan');
    try {
      const out = await tx.account.update({ where: { id }, data: body });
      await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, action: 'finance.account_updated', entityType: 'account', entityId: id, data: body, ip });
      return out;
    } catch (e) {
      if (isUniqueViolation(e)) throw conflict('ACCOUNT_CODE_TAKEN', `Kode akun ${body.code} sudah dipakai`);
      throw e;
    }
  }

  private async activeAccount(tx: Tx, id: string, what = 'Akun') {
    const a = await tx.account.findUnique({ where: { id } });
    if (!a || a.status !== 'active') throw badRequest('INVALID_ACCOUNT', `${what} tidak ditemukan atau sudah diarsipkan`);
    return a;
  }

  // ================================================================ expenses

  async expenses(tx: Tx, auth: TenantAuth, f: { from?: string; to?: string; outletId?: string; accountId?: string }) {
    const scope = auth.tenant.allOutlets ? null : auth.tenant.outletIds;
    const rows = await tx.expense.findMany({
      where: {
        ...(f.from || f.to ? { spentOn: { ...(f.from ? { gte: asDate(f.from) } : {}), ...(f.to ? { lte: asDate(f.to) } : {}) } } : {}),
        ...(f.outletId ? { outletId: f.outletId } : scope ? { outletId: { in: scope } } : {}),
        ...(f.accountId ? { accountId: f.accountId } : {}),
      },
      orderBy: [{ spentOn: 'desc' }, { number: 'desc' }],
      take: 300,
    });
    const accounts = new Map((await tx.account.findMany({ select: { id: true, code: true, name: true } })).map((a) => [a.id, a]));
    const outlets = new Map((await tx.outlet.findMany({ select: { id: true, name: true } })).map((o) => [o.id, o.name]));
    const suppliers = await this.payables.supplierNames(tx, rows.map((r) => r.supplierId).filter((x): x is string => !!x));
    const bills = await tx.supplierBill.findMany({ where: { sourceType: 'expense', sourceId: { in: rows.map((r) => r.id) } }, select: { id: true, number: true, sourceId: true, status: true } });
    const journals = new Map(
      (await tx.journalEntry.findMany({ where: { id: { in: rows.flatMap((r) => [r.journalId, r.voidJournalId].filter((x): x is string => !!x)) } }, select: { id: true, number: true } })).map((j) => [j.id, j.number]),
    );
    const live = rows.filter((r) => !r.voidedAt);
    const byAccount = new Map<string, number>();
    for (const r of live) byAccount.set(r.accountId, (byAccount.get(r.accountId) ?? 0) + Number(r.amount));
    return {
      total: live.reduce((a, r) => a + Number(r.amount), 0),
      byAccount: [...byAccount].map(([id, amount]) => ({ account: accounts.get(id), amount })).sort((a, b) => b.amount - a.amount),
      items: rows.map((r) => {
        const bill = bills.find((b) => b.sourceId === r.id);
        return {
          id: r.id,
          number: docNo('BYA', r.number),
          spentOn: ymd(r.spentOn),
          amount: Number(r.amount),
          description: r.description,
          reference: r.reference,
          account: accounts.get(r.accountId) ?? null,
          outlet: r.outletId ? { id: r.outletId, name: outlets.get(r.outletId) ?? '—' } : null,
          payment: r.payment,
          payAccount: r.payAccountId ? (accounts.get(r.payAccountId) ?? null) : null,
          supplier: r.supplierId ? { id: r.supplierId, name: suppliers.get(r.supplierId) ?? '—' } : null,
          bill: bill ? { id: bill.id, number: docNo('TGH', bill.number), status: bill.status } : null,
          journal: { id: r.journalId, number: journals.get(r.journalId) ?? 0 },
          voided: r.voidedAt ? { at: r.voidedAt, reason: r.voidReason, journal: r.voidJournalId ? { id: r.voidJournalId, number: journals.get(r.voidJournalId) ?? 0 } : null } : null,
          createdAt: r.createdAt,
        };
      }),
    };
  }

  async createExpense(tx: Tx, auth: TenantAuth, body: ExpenseInput, ip?: string) {
    const prior = await tx.expense.findUnique({ where: { tenantId_clientRef: { tenantId: auth.tenant.id, clientRef: body.clientRef } } });
    if (prior) return { id: prior.id, replayed: true };
    if (body.outletId ? !canAccessOutlet(auth, body.outletId) : !auth.tenant.allOutlets)
      throw forbidden(body.outletId ? 'Outlet di luar akses Anda' : 'Biaya kantor pusat hanya untuk staf semua outlet');
    const acc = await this.activeAccount(tx, body.accountId, 'Akun biaya');
    if (!EXPENSE_TYPES.has(acc.type) || acc.isCash || (acc.systemKey && AUTO_ONLY.has(acc.systemKey)))
      throw badRequest('INVALID_EXPENSE_ACCOUNT', `${acc.name} bukan akun biaya`);
    const payAccountId = body.payment === 'payable' ? null : await this.payables.cashAccountFor(tx, body.payment, body.payAccountId);
    const number = await this.journals.nextNumber(tx, auth.tenant.id, 'exp');
    const supplier = body.supplierId ? await tx.supplier.findUnique({ where: { id: body.supplierId }, select: { id: true, name: true } }) : null;
    if (body.supplierId && !supplier) throw badRequest('UNKNOWN_SUPPLIER', 'Pemasok tidak ditemukan');
    const id = randomUUID();
    const je = await this.journals.post(tx, auth.tenant.id, {
      date: body.spentOn,
      description: `${docNo('BYA', number)} · ${body.description}${supplier ? ` · ${supplier.name}` : ''}`,
      sourceType: 'expense',
      sourceKey: id,
      sourceId: id,
      createdBy: auth.user.id,
      lines: [
        { account: { id: acc.id }, outletId: body.outletId ?? null, amount: body.amount },
        { account: payAccountId ? { id: payAccountId } : 'AP', outletId: body.outletId ?? null, amount: -body.amount },
      ],
    });
    await tx.expense.create({
      data: {
        id,
        tenantId: auth.tenant.id,
        number,
        clientRef: body.clientRef,
        outletId: body.outletId ?? null,
        accountId: acc.id,
        spentOn: asDate(body.spentOn),
        amount: BigInt(body.amount),
        description: body.description,
        payment: body.payment,
        payAccountId,
        supplierId: supplier?.id ?? null,
        dueOn: body.dueOn ? asDate(body.dueOn) : null,
        reference: body.reference ?? null,
        journalId: je!.id,
        createdBy: auth.user.id,
      },
    });
    if (body.payment === 'payable')
      await this.payables.createBill(tx, auth, {
        supplierId: supplier!.id,
        sourceType: 'expense',
        sourceId: id,
        reference: body.reference ?? null,
        total: body.amount,
        dueOn: body.dueOn ?? null,
        issuedOn: body.spentOn,
      });
    await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, action: 'finance.expense_created', entityType: 'expense', entityId: id, data: { number, amount: body.amount, account: acc.code, payment: body.payment }, ip });
    return { id, number: docNo('BYA', number), journal: je };
  }

  /** Cancels an expense with a reversing journal; a credit expense only while its bill is unpaid. */
  async voidExpense(tx: Tx, auth: TenantAuth, id: string, reason: string, ip?: string) {
    await tx.$queryRaw`SELECT id FROM expenses WHERE id = ${id}::uuid FOR UPDATE`;
    const e = await tx.expense.findUnique({ where: { id } });
    if (!e) throw notFound('Biaya');
    if (e.voidedAt) return { id, voided: true };
    if (e.outletId ? !canAccessOutlet(auth, e.outletId) : !auth.tenant.allOutlets) throw forbidden();
    const bill = await tx.supplierBill.findFirst({ where: { sourceType: 'expense', sourceId: id } });
    if (bill && (bill.paid > 0n || bill.credited > 0n)) throw conflict('BILL_HAS_PAYMENTS', 'Tagihan biaya ini sudah dibayar sebagian; batalkan tidak bisa');
    const today = await this.payables.today(tx, auth.tenant.id);
    const closed = await this.journals.closedThrough(tx);
    const date = ymd(e.spentOn) > (closed ?? '') ? ymd(e.spentOn) : today;
    const je = await this.journals.reverse(tx, auth.tenant.id, e.journalId, { date, reason: `Batal ${docNo('BYA', e.number)}: ${reason}`, userId: auth.user.id, sourceType: 'expense_void' });
    if (bill) await tx.supplierBill.update({ where: { id: bill.id }, data: { status: 'void' } });
    await tx.expense.update({ where: { id }, data: { voidedAt: new Date(), voidedBy: auth.user.id, voidReason: reason, voidJournalId: je!.id } });
    await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, action: 'finance.expense_voided', entityType: 'expense', entityId: id, data: { reason, journal: je!.number }, ip });
    return { id, voided: true, journal: je };
  }

  // ================================================================ cash and bank

  async cashAccounts(tx: Tx, auth: TenantAuth) {
    const rows = await tx.account.findMany({ where: { isCash: true, status: 'active' }, orderBy: { code: 'asc' } });
    if (!has(auth, 'finance.read')) return rows.map((a) => ({ id: a.id, code: a.code, name: a.name, systemKey: a.systemKey }));
    const bal = await tx.$queryRaw<{ account_id: string; b: bigint }[]>`
      SELECT l.account_id, SUM(l.debit - l.credit) AS b FROM journal_lines l
      JOIN accounts a ON a.id = l.account_id WHERE a.is_cash GROUP BY l.account_id`;
    return rows.map((a) => {
      const b = bal.find((x) => x.account_id === a.id);
      return { id: a.id, code: a.code, name: a.name, systemKey: a.systemKey, balance: Number(b?.b ?? 0) };
    });
  }

  /** Money moved between cash, bank and gateway accounts, e.g. a gateway settlement net of its fee. */
  async transfer(tx: Tx, auth: TenantAuth, body: CashTransferInput, ip?: string) {
    const prior = await tx.journalEntry.findUnique({ where: { tenantId_sourceType_sourceKey: { tenantId: auth.tenant.id, sourceType: 'cash_transfer', sourceKey: body.clientRef } } });
    if (prior) return { id: prior.id, number: prior.number, replayed: true };
    const from = await this.activeAccount(tx, body.fromAccountId, 'Akun asal');
    const to = await this.activeAccount(tx, body.toAccountId, 'Akun tujuan');
    if (!from.isCash || !to.isCash) throw badRequest('INVALID_CASH_ACCOUNT', 'Pindah dana hanya antar akun kas, bank, atau payment gateway');
    if (body.outletId && !canAccessOutlet(auth, body.outletId)) throw forbidden('Outlet di luar akses Anda');
    const je = await this.journals.post(tx, auth.tenant.id, {
      date: body.date,
      description: `Pindah ${from.name} → ${to.name}${body.note ? ` · ${body.note}` : ''}`,
      sourceType: 'cash_transfer',
      sourceKey: body.clientRef,
      createdBy: auth.user.id,
      lines: [
        { account: { id: to.id }, outletId: body.outletId ?? null, amount: body.amount - body.fee },
        { account: 'GATEWAY_FEE', outletId: body.outletId ?? null, amount: body.fee, memo: body.fee ? 'Biaya transfer/settlement' : null },
        { account: { id: from.id }, outletId: body.outletId ?? null, amount: -body.amount },
      ],
    });
    await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, action: 'finance.cash_transfer', entityType: 'journal_entry', entityId: je!.id, data: { from: from.code, to: to.code, amount: body.amount, fee: body.fee }, ip });
    return je;
  }

  // ================================================================ journals

  async manual(tx: Tx, auth: TenantAuth, body: ManualJournalInput, ip?: string) {
    const prior = await tx.journalEntry.findUnique({ where: { tenantId_sourceType_sourceKey: { tenantId: auth.tenant.id, sourceType: 'manual', sourceKey: body.clientRef } } });
    if (prior) return { id: prior.id, number: prior.number, replayed: true };
    const accounts = await tx.account.findMany({ where: { id: { in: body.lines.map((l) => l.accountId) } } });
    body.lines.forEach((l, i) => {
      const a = accounts.find((x) => x.id === l.accountId);
      if (!a || a.status !== 'active') throw badRequest('INVALID_ACCOUNT', 'Akun tidak ditemukan atau sudah diarsipkan', { lineIndex: i });
      if (a.systemKey && AUTO_ONLY.has(a.systemKey))
        throw badRequest('AUTO_ONLY_ACCOUNT', `${a.name} diisi otomatis dari stok dan tagihan; koreksi lewat opname atau tagihan`, { lineIndex: i });
    });
    const je = await this.journals.post(tx, auth.tenant.id, {
      date: body.date,
      description: body.description,
      sourceType: 'manual',
      sourceKey: body.clientRef,
      createdBy: auth.user.id,
      shiftIfClosed: false,
      lines: body.lines.map((l) => ({ account: { id: l.accountId }, outletId: l.outletId ?? null, amount: l.debit - l.credit, memo: l.memo ?? null })),
    });
    await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, action: 'finance.journal_posted', entityType: 'journal_entry', entityId: je!.id, data: { number: je!.number, lines: body.lines.length }, ip });
    return je;
  }

  /** Only entries made by hand are reversed by hand; automatic ones are corrected where they came from. */
  async reverse(tx: Tx, auth: TenantAuth, id: string, body: { date?: string | null; reason: string }, ip?: string) {
    const e = await tx.journalEntry.findUnique({ where: { id }, select: { id: true, sourceType: true, number: true, reversalOf: true } });
    if (!e) throw notFound('Jurnal');
    if (e.reversalOf) throw conflict('JOURNAL_IS_REVERSAL', 'Jurnal pembalik tidak bisa dibalik lagi');
    if (!['manual', 'cash_transfer'].includes(e.sourceType))
      throw conflict('AUTO_JOURNAL', 'Jurnal otomatis dikoreksi lewat transaksinya (refund, opname, batal biaya), bukan dibalik manual');
    const date = body.date ?? (await this.payables.today(tx, auth.tenant.id));
    const je = await this.journals.reverse(tx, auth.tenant.id, id, { date, reason: body.reason, userId: auth.user.id });
    await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, action: 'finance.journal_reversed', entityType: 'journal_entry', entityId: id, data: { number: e.number, reversal: je!.number, reason: body.reason }, ip });
    return je;
  }

  async settings(tx: Tx, auth: TenantAuth) {
    const s = await tx.financeSettings.findFirst();
    const users = s?.closedBy ? await tx.$queryRaw<{ name: string }[]>`SELECT name FROM users WHERE id = ${s.closedBy}::uuid` : [];
    return {
      closedThrough: s?.closedThrough ? ymd(s.closedThrough) : null,
      closedAt: s?.closedAt ?? null,
      closedBy: users[0]?.name ?? null,
      today: await this.payables.today(tx, auth.tenant.id),
    };
  }

  /** Closes the books through a past date: nothing may be dated on or before it afterwards. Forward only. */
  async close(tx: Tx, auth: TenantAuth, through: string, ip?: string) {
    const today = await this.payables.today(tx, auth.tenant.id);
    if (through >= today) throw badRequest('CLOSE_FUTURE', 'Tutup buku hanya untuk tanggal yang sudah lewat');
    const cur = await this.journals.closedThrough(tx);
    if (cur && through <= cur) throw conflict('ALREADY_CLOSED', `Buku sudah ditutup sampai ${cur}`);
    const [q] = await tx.$queryRaw<{ n: bigint }[]>`SELECT COUNT(*) AS n FROM finance_queue`;
    if (Number(q?.n ?? 0) > 0) throw conflict('POSTING_PENDING', 'Masih ada transaksi yang belum diposting ke jurnal. Coba lagi sebentar.');
    await tx.financeSettings.upsert({
      where: { tenantId: auth.tenant.id },
      create: { tenantId: auth.tenant.id, closedThrough: asDate(through), closedAt: new Date(), closedBy: auth.user.id },
      update: { closedThrough: asDate(through), closedAt: new Date(), closedBy: auth.user.id },
    });
    await this.audit.log(tx, { tenantId: auth.tenant.id, actorUserId: auth.user.id, action: 'finance.period_closed', entityType: 'finance_settings', entityId: auth.tenant.id, data: { through, previous: cur }, ip });
    return this.settings(tx, auth);
  }
}

