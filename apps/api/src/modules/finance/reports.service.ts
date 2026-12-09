import { Injectable } from '@nestjs/common';
import { Prisma, type Tx } from '@tenant-os/db';
import { addDays, daysBetween, naturalBalance, previousPeriod, type AccountKind } from '@tenant-os/domain';
import { notFound } from '../../common/errors';
import { type AccountRow, Journals } from './journal.service';
import { docNo, PayablesService } from './payables.service';
import { SOURCE_LABEL } from './finance.service';

const ymd = (d: Date) => d.toISOString().slice(0, 10);
const pad = (n: number) => String(n).padStart(4, '0');

type Sums = Map<string, { d: number; c: number }>;

const CASH_FLOW: Record<string, { label: string; group: 'operating' | 'investing' | 'financing' }> = {
  sales: { label: 'Penerimaan dari penjualan', group: 'operating' },
  refunds: { label: 'Refund ke pelanggan', group: 'operating' },
  suppliers: { label: 'Pembayaran ke pemasok', group: 'operating' },
  expenses: { label: 'Biaya operasional', group: 'operating' },
  taxes: { label: 'Setoran pajak', group: 'operating' },
  fees: { label: 'Biaya bank & payment gateway', group: 'operating' },
  other: { label: 'Penerimaan & pengeluaran lain', group: 'operating' },
  investing: { label: 'Pembelian peralatan & aset', group: 'investing' },
  financing: { label: 'Modal & penarikan pemilik', group: 'financing' },
};

/** Financial statements straight from the journal: profit and loss, balance sheet, cash flow, ledgers. */
@Injectable()
export class ReportsService {
  constructor(
    private readonly journals: Journals,
    private readonly payables: PayablesService,
  ) {}

  private async sums(tx: Tx, f: { from?: string; to: string; outletId?: string }): Promise<Sums> {
    const rows = await tx.$queryRaw<{ account_id: string; d: bigint; c: bigint }[]>`
      SELECT l.account_id, SUM(l.debit) AS d, SUM(l.credit) AS c
      FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
      WHERE e.entry_date <= ${f.to}::date
        ${f.from ? Prisma.sql`AND e.entry_date >= ${f.from}::date` : Prisma.empty}
        ${f.outletId ? Prisma.sql`AND l.outlet_id = ${f.outletId}::uuid` : Prisma.empty}
      GROUP BY l.account_id`;
    return new Map(rows.map((r) => [r.account_id, { d: Number(r.d), c: Number(r.c) }]));
  }

  private bal(a: AccountRow, s: Sums) {
    const x = s.get(a.id);
    return x ? naturalBalance(a.type as AccountKind, x.d, x.c) : 0;
  }

  // ================================================================ profit and loss

  async pnl(tx: Tx, f: { from: string; to: string; outletId?: string }) {
    const accounts = await this.journals.accounts(tx);
    const prevRange = previousPeriod(f.from, f.to);
    const [cur, prev] = await Promise.all([this.sums(tx, f), this.sums(tx, { ...f, ...prevRange })]);
    const section = (key: string, label: string, types: string[], sign: (t: string) => 1 | -1 = () => 1) => {
      const rows = accounts
        .filter((a) => types.includes(a.type))
        .map((a) => ({
          id: a.id,
          code: a.code,
          name: a.name,
          systemKey: a.systemKey,
          amount: sign(a.type) * this.bal(a, cur),
          prev: sign(a.type) * this.bal(a, prev),
        }))
        .filter((r) => r.amount !== 0 || r.prev !== 0);
      return { key, label, accounts: rows, total: rows.reduce((s, r) => s + r.amount, 0), prev: rows.reduce((s, r) => s + r.prev, 0) };
    };
    const revenue = section('revenue', 'Pendapatan', ['revenue']);
    const cogs = section('cogs', 'HPP & persediaan', ['cogs']);
    const expense = section('expense', 'Beban operasional', ['expense']);
    const other = section('other', 'Pendapatan & beban lain', ['other_income', 'other_expense'], (t) => (t === 'other_expense' ? -1 : 1));
    const line = (label: string, amount: number, p: number) => ({ label, amount, prev: p });
    const gross = line('Laba kotor', revenue.total - cogs.total, revenue.prev - cogs.prev);
    const operating = line('Laba usaha', gross.amount - expense.total, gross.prev - expense.prev);
    const net = line('Laba bersih', operating.amount + other.total, operating.prev + other.prev);
    const sumKeys = (keys: string[], s: Sums) =>
      accounts.filter((a) => a.systemKey && keys.includes(a.systemKey)).reduce((x, a) => x + this.bal(a, s), 0);
    const salesNet = sumKeys(['SALES', 'DISCOUNT', 'RETURNS'], cur);

    // daily figures for the trend strip
    const days =
      daysBetween(f.from, f.to) <= 92
        ? await tx.$queryRaw<{ day: Date; type: string; d: bigint; c: bigint }[]>`
            SELECT e.entry_date AS day, a.type, SUM(l.debit) AS d, SUM(l.credit) AS c
            FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id
            WHERE e.entry_date BETWEEN ${f.from}::date AND ${f.to}::date AND a.type IN ('revenue', 'cogs', 'expense', 'other_income', 'other_expense')
              ${f.outletId ? Prisma.sql`AND l.outlet_id = ${f.outletId}::uuid` : Prisma.empty}
            GROUP BY e.entry_date, a.type`
        : [];
    const series: { date: string; revenue: number; cogs: number; expense: number; net: number }[] = [];
    if (days.length || daysBetween(f.from, f.to) <= 92)
      for (let d = f.from; d <= f.to; d = addDays(d, 1)) {
        const of = (t: string) => {
          const r = days.find((x) => ymd(x.day) === d && x.type === t);
          return r ? naturalBalance(t as AccountKind, Number(r.d), Number(r.c)) : 0;
        };
        const rev = of('revenue');
        const cg = of('cogs');
        const ex = of('expense');
        series.push({ date: d, revenue: rev, cogs: cg, expense: ex, net: rev - cg - ex + of('other_income') - of('other_expense') });
      }
    return {
      period: { from: f.from, to: f.to, outletId: f.outletId ?? null },
      previous: prevRange,
      sections: [revenue, cogs, expense, other],
      gross,
      operating,
      net,
      salesNet,
      foodCostPct: salesNet > 0 ? Math.round((cogs.total / salesNet) * 1000) / 10 : null,
      series,
    };
  }

  // ================================================================ balance sheet

  async balanceSheet(tx: Tx, tenantId: string, asOf: string) {
    const accounts = await this.journals.accounts(tx);
    const s = await this.sums(tx, { to: asOf });
    const group = (types: string[]) =>
      accounts
        .filter((a) => types.includes(a.type))
        .map((a) => ({ id: a.id, code: a.code, name: a.name, systemKey: a.systemKey, isCash: a.isCash, amount: this.bal(a, s) }))
        .filter((r) => r.amount !== 0);
    const assets = group(['asset']);
    const liabilities = group(['liability']);
    const equity = group(['equity']);
    const earnings = accounts
      .filter((a) => ['revenue', 'other_income', 'cogs', 'expense', 'other_expense'].includes(a.type))
      .reduce((x, a) => x + (['revenue', 'other_income'].includes(a.type) ? 1 : -1) * this.bal(a, s), 0);
    const total = (r: { amount: number }[]) => r.reduce((x, y) => x + y.amount, 0);
    const totalAssets = total(assets);
    const totalLiabilities = total(liabilities);
    const totalEquity = total(equity) + earnings;

    // the journal must agree with the stock ledger and the open bills
    const today = await this.payables.today(tx, tenantId);
    const key = (k: string) => accounts.find((a) => a.systemKey === k)!;
    const checks: { key: string; label: string; journal: number; source: number; ok: boolean }[] = [];
    if (asOf >= today) {
      const [inv] = await tx.$queryRaw<{ v: bigint | null }[]>`SELECT SUM(value) AS v FROM stock_movements`;
      // sent minus received minus what went missing on the way
      const [transit] = await tx.$queryRaw<{ v: bigint | null }[]>`
        SELECT -COALESCE((SELECT SUM(value) FROM stock_movements WHERE kind IN ('transfer_out', 'transfer_in')), 0)
               - COALESCE((SELECT SUM(value) FROM waste_records WHERE source_type = 'transfer'), 0) AS v`;
      const [ap] = await tx.$queryRaw<{ v: bigint | null }[]>`
        SELECT SUM(total - paid - credited) AS v FROM supplier_bills WHERE status IN ('open', 'partially_paid')`;
      const add = (k: string, label: string, sys: string, src: number) => {
        const j = this.bal(key(sys), s);
        checks.push({ key: k, label, journal: j, source: src, ok: j === src });
      };
      add('inventory', 'Persediaan = nilai buku stok', 'INVENTORY', Number(inv?.v ?? 0));
      add('transit', 'Barang dalam perjalanan = transfer belum diterima', 'INVENTORY_TRANSIT', Number(transit?.v ?? 0));
      add('ap', 'Hutang usaha = sisa tagihan pemasok', 'AP', Number(ap?.v ?? 0));
    }
    return {
      asOf,
      assets: { items: assets, total: totalAssets },
      liabilities: { items: liabilities, total: totalLiabilities },
      equity: { items: equity, earnings, total: totalEquity },
      balanced: totalAssets === totalLiabilities + totalEquity,
      checks,
    };
  }

  async trialBalance(tx: Tx, asOf: string) {
    const accounts = await this.journals.accounts(tx);
    const s = await this.sums(tx, { to: asOf });
    const rows = accounts
      .map((a) => {
        const x = s.get(a.id) ?? { d: 0, c: 0 };
        const net = x.d - x.c;
        return { id: a.id, code: a.code, name: a.name, type: a.type, debit: net > 0 ? net : 0, credit: net < 0 ? -net : 0 };
      })
      .filter((r) => r.debit || r.credit);
    const debit = rows.reduce((a, r) => a + r.debit, 0);
    const credit = rows.reduce((a, r) => a + r.credit, 0);
    return { asOf, rows, debit, credit, balanced: debit === credit };
  }

  // ================================================================ cash flow (direct method)

  async cashFlow(tx: Tx, f: { from: string; to: string; outletId?: string }) {
    const accounts = await this.journals.accounts(tx);
    const byId = new Map(accounts.map((a) => [a.id, a]));
    const cashIds = accounts.filter((a) => a.isCash).map((a) => a.id);
    const rows = await tx.$queryRaw<{ entry_id: string; source_type: string; entry_date: Date; account_id: string; outlet_id: string | null; d: bigint; c: bigint }[]>`
      SELECT e.id AS entry_id, e.source_type, e.entry_date, l.account_id, l.outlet_id, l.debit AS d, l.credit AS c
      FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
      WHERE e.entry_date BETWEEN ${f.from}::date AND ${f.to}::date
        AND EXISTS (SELECT 1 FROM journal_lines x WHERE x.entry_id = e.id AND x.account_id = ANY(${cashIds}::uuid[]))`;
    const entries = new Map<string, typeof rows>();
    for (const r of rows) entries.set(r.entry_id, [...(entries.get(r.entry_id) ?? []), r]);
    const cats = new Map<string, { inflow: number; outflow: number; count: number }>();
    const perAccount = new Map<string, { inflow: number; outflow: number }>();
    const daily = new Map<string, number>();
    for (const [, lines] of entries) {
      const cashLines = lines.filter((l) => cashIds.includes(l.account_id) && (!f.outletId || l.outlet_id === f.outletId));
      const delta = cashLines.reduce((a, l) => a + Number(l.d) - Number(l.c), 0);
      for (const l of cashLines) {
        const p = perAccount.get(l.account_id) ?? { inflow: 0, outflow: 0 };
        p.inflow += Number(l.d);
        p.outflow += Number(l.c);
        perAccount.set(l.account_id, p);
      }
      if (delta === 0) continue; // money moved between our own cash and bank accounts
      const cat = this.classify(lines[0]!.source_type, lines.filter((l) => !cashIds.includes(l.account_id)), byId);
      const c = cats.get(cat) ?? { inflow: 0, outflow: 0, count: 0 };
      if (delta > 0) c.inflow += delta;
      else c.outflow += -delta;
      c.count++;
      cats.set(cat, c);
      const day = ymd(lines[0]!.entry_date);
      daily.set(day, (daily.get(day) ?? 0) + delta);
    }
    const opening = await this.cashBalance(tx, cashIds, addDays(f.from, -1), f.outletId);
    const closing = await this.cashBalance(tx, cashIds, f.to, f.outletId);
    const openingBy = await this.cashBalanceBy(tx, cashIds, addDays(f.from, -1), f.outletId);
    const lines = Object.entries(CASH_FLOW)
      .map(([key, def]) => {
        const c = cats.get(key) ?? { inflow: 0, outflow: 0, count: 0 };
        return { key, label: def.label, group: def.group, inflow: c.inflow, outflow: c.outflow, net: c.inflow - c.outflow, count: c.count };
      })
      .filter((l) => l.count > 0);
    const groupNet = (g: string) => lines.filter((l) => l.group === g).reduce((a, l) => a + l.net, 0);
    const net = lines.reduce((a, l) => a + l.net, 0);
    return {
      period: { from: f.from, to: f.to, outletId: f.outletId ?? null },
      opening,
      lines,
      operating: groupNet('operating'),
      investing: groupNet('investing'),
      financing: groupNet('financing'),
      net,
      closing,
      reconciles: opening + net === closing,
      accounts: accounts
        .filter((a) => a.isCash)
        .map((a) => {
          const p = perAccount.get(a.id) ?? { inflow: 0, outflow: 0 };
          const o = openingBy.get(a.id) ?? 0;
          return { id: a.id, code: a.code, name: a.name, opening: o, inflow: p.inflow, outflow: p.outflow, closing: o + p.inflow - p.outflow };
        })
        .filter((a) => a.opening || a.inflow || a.outflow),
      daily: [...daily].sort(([a], [b]) => (a < b ? -1 : 1)).map(([date, v]) => ({ date, net: v })),
    };
  }

  private classify(sourceType: string, other: { account_id: string; d: bigint; c: bigint }[], byId: Map<string, AccountRow>): string {
    switch (sourceType) {
      case 'order':
        return 'sales';
      case 'refund':
        return 'refunds';
      case 'supplier_payment':
      case 'stock':
        return 'suppliers';
      case 'expense':
      case 'expense_void':
        return 'expenses';
    }
    const top = [...other].sort((a, b) => Number(b.d + b.c) - Number(a.d + a.c))[0];
    const a = top ? byId.get(top.account_id) : undefined;
    if (!a) return 'other';
    if (a.systemKey === 'TAX') return 'taxes';
    if (a.systemKey === 'GATEWAY_FEE') return 'fees';
    if (a.systemKey === 'AP') return 'suppliers';
    if (a.type === 'equity') return 'financing';
    if (a.type === 'asset' && !a.systemKey?.startsWith('INVENTORY')) return 'investing';
    if (a.type === 'expense' || a.type === 'cogs' || a.type === 'other_expense') return 'expenses';
    return 'other';
  }

  private async cashBalance(tx: Tx, cashIds: string[], to: string, outletId?: string) {
    const m = await this.cashBalanceBy(tx, cashIds, to, outletId);
    return [...m.values()].reduce((a, b) => a + b, 0);
  }

  private async cashBalanceBy(tx: Tx, cashIds: string[], to: string, outletId?: string) {
    const rows = await tx.$queryRaw<{ account_id: string; b: bigint }[]>`
      SELECT l.account_id, SUM(l.debit - l.credit) AS b FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
      WHERE e.entry_date <= ${to}::date AND l.account_id = ANY(${cashIds}::uuid[])
        ${outletId ? Prisma.sql`AND l.outlet_id = ${outletId}::uuid` : Prisma.empty}
      GROUP BY l.account_id`;
    return new Map(rows.map((r) => [r.account_id, Number(r.b)]));
  }

  // ================================================================ journals and ledgers

  async journalList(tx: Tx, f: { from?: string; to?: string; sourceType?: string; accountId?: string; q?: string; page: number; pageSize: number }) {
    const q = f.q?.trim();
    const num = q && /^(JU-?)?\d+$/i.test(q) ? Number(q.replace(/\D/g, '')) : null;
    const where: Prisma.JournalEntryWhereInput = {
      ...(f.from || f.to ? { entryDate: { ...(f.from ? { gte: new Date(`${f.from}T00:00:00Z`) } : {}), ...(f.to ? { lte: new Date(`${f.to}T00:00:00Z`) } : {}) } } : {}),
      ...(f.sourceType ? { sourceType: f.sourceType } : {}),
      ...(f.accountId ? { lines: { some: { accountId: f.accountId } } } : {}),
      ...(q ? (num !== null ? { number: num } : { description: { contains: q, mode: 'insensitive' } }) : {}),
    };
    const [total, rows] = await Promise.all([
      tx.journalEntry.count({ where }),
      tx.journalEntry.findMany({
        where,
        include: { lines: { orderBy: { position: 'asc' } } },
        orderBy: [{ entryDate: 'desc' }, { number: 'desc' }],
        skip: (f.page - 1) * f.pageSize,
        take: f.pageSize,
      }),
    ]);
    const accounts = new Map((await this.journals.accounts(tx)).map((a) => [a.id, a]));
    const reversed = new Set(
      (await tx.journalEntry.findMany({ where: { reversalOf: { in: rows.map((r) => r.id) } }, select: { reversalOf: true } })).map((r) => r.reversalOf),
    );
    return {
      total,
      page: f.page,
      pageSize: f.pageSize,
      items: rows.map((r) => ({
        id: r.id,
        number: r.number,
        date: ymd(r.entryDate),
        originalDate: r.originalDate ? ymd(r.originalDate) : null,
        description: r.description,
        sourceType: r.sourceType,
        sourceLabel: SOURCE_LABEL[r.sourceType] ?? r.sourceType,
        amount: r.lines.reduce((a, l) => a + Number(l.debit), 0),
        reversed: reversed.has(r.id),
        isReversal: !!r.reversalOf,
        lines: r.lines.map((l) => ({ account: { code: accounts.get(l.accountId)?.code ?? '', name: accounts.get(l.accountId)?.name ?? '' }, debit: Number(l.debit), credit: Number(l.credit) })),
      })),
    };
  }

  async journal(tx: Tx, id: string) {
    const r = await tx.journalEntry.findUnique({ where: { id }, include: { lines: { orderBy: { position: 'asc' } } } });
    if (!r) throw notFound('Jurnal');
    const accounts = new Map((await this.journals.accounts(tx)).map((a) => [a.id, a]));
    const outlets = new Map((await tx.outlet.findMany({ select: { id: true, name: true } })).map((o) => [o.id, o.name]));
    const reversal = await tx.journalEntry.findUnique({ where: { reversalOf: id }, select: { id: true, number: true, entryDate: true } });
    const orig = r.reversalOf ? await tx.journalEntry.findUnique({ where: { id: r.reversalOf }, select: { id: true, number: true } }) : null;
    const by = r.createdBy ? await tx.$queryRaw<{ name: string }[]>`SELECT name FROM users WHERE id = ${r.createdBy}::uuid` : [];
    return {
      id: r.id,
      number: r.number,
      date: ymd(r.entryDate),
      originalDate: r.originalDate ? ymd(r.originalDate) : null,
      description: r.description,
      sourceType: r.sourceType,
      sourceLabel: SOURCE_LABEL[r.sourceType] ?? r.sourceType,
      source: await this.sourceRef(tx, r.sourceType, r.sourceKey, r.sourceId),
      createdBy: by[0]?.name ?? (r.createdBy ? null : 'Otomatis'),
      createdAt: r.createdAt,
      reversedBy: reversal ? { id: reversal.id, number: reversal.number, date: ymd(reversal.entryDate) } : null,
      reversalOf: orig,
      canReverse: !reversal && !r.reversalOf && ['manual', 'cash_transfer'].includes(r.sourceType),
      lines: r.lines.map((l) => ({
        account: { id: l.accountId, code: accounts.get(l.accountId)?.code ?? '', name: accounts.get(l.accountId)?.name ?? '' },
        outlet: l.outletId ? { id: l.outletId, name: outlets.get(l.outletId) ?? '—' } : null,
        debit: Number(l.debit),
        credit: Number(l.credit),
        memo: l.memo,
      })),
    };
  }

  /** Where an automatic journal came from, for a link back to the document. */
  private async sourceRef(tx: Tx, type: string, key: string, id: string | null): Promise<{ kind: string; id: string; label: string } | null> {
    if (!id) return null;
    if (type === 'order') {
      const o = await tx.order.findUnique({ where: { id }, select: { number: true } });
      return { kind: 'order', id, label: `Pesanan #${pad(o?.number ?? 0)}` };
    }
    if (type === 'refund') {
      const r = await tx.refund.findUnique({ where: { id }, select: { orderId: true, order: { select: { number: true } } } });
      return r ? { kind: 'order', id: r.orderId, label: `Refund pesanan #${pad(r.order.number)}` } : null;
    }
    if (type === 'stock') {
      const doc = key.split(':')[0];
      if (doc === 'order') {
        const o = await tx.order.findUnique({ where: { id }, select: { number: true } });
        return { kind: 'order', id, label: `Pesanan #${pad(o?.number ?? 0)}` };
      }
      if (doc === 'receipt') {
        const g = await tx.goodsReceipt.findUnique({ where: { id }, select: { purchaseOrderId: true, locationId: true } });
        if (g?.purchaseOrderId) {
          const po = await tx.purchaseOrder.findUnique({ where: { id: g.purchaseOrderId }, select: { number: true } });
          return { kind: 'purchase_order', id: g.purchaseOrderId, label: docNo('PO', po?.number ?? 0) };
        }
        return { kind: 'receipt', id: g?.locationId ?? id, label: 'Penerimaan barang' };
      }
      if (doc === 'transfer') {
        const t = await tx.stockTransfer.findUnique({ where: { id }, select: { number: true } });
        return { kind: 'transfer', id, label: `TRF-${pad(t?.number ?? 0)}` };
      }
      if (doc === 'count') {
        const c = await tx.stockCount.findUnique({ where: { id }, select: { number: true } });
        return { kind: 'count', id, label: `Opname #${c?.number ?? ''}` };
      }
      if (doc === 'purchase_return') {
        const r = await tx.purchaseReturn.findUnique({ where: { id }, select: { number: true } });
        return { kind: 'purchase_return', id, label: docNo('RTR', r?.number ?? 0) };
      }
      return { kind: 'stock', id, label: 'Pergerakan stok' };
    }
    if (type === 'supplier_payment') {
      const b = await tx.supplierBill.findUnique({ where: { id }, select: { number: true } });
      return { kind: 'bill', id, label: docNo('TGH', b?.number ?? 0) };
    }
    if (type === 'expense' || type === 'expense_void') {
      const e = await tx.expense.findUnique({ where: { id }, select: { number: true } });
      return { kind: 'expense', id, label: docNo('BYA', e?.number ?? 0) };
    }
    if (type === 'reversal') {
      const j = await tx.journalEntry.findUnique({ where: { id }, select: { number: true } });
      return { kind: 'journal', id, label: `JU-${pad(j?.number ?? 0)}` };
    }
    return null;
  }

  async ledger(tx: Tx, accountId: string, f: { from: string; to: string; outletId?: string }) {
    const a = await tx.account.findUnique({ where: { id: accountId } });
    if (!a) throw notFound('Akun');
    const outletSql = f.outletId ? Prisma.sql`AND l.outlet_id = ${f.outletId}::uuid` : Prisma.empty;
    const [open] = await tx.$queryRaw<{ d: bigint | null; c: bigint | null }[]>`
      SELECT SUM(l.debit) AS d, SUM(l.credit) AS c FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
      WHERE l.account_id = ${accountId}::uuid AND e.entry_date < ${f.from}::date ${outletSql}`;
    const rows = await tx.$queryRaw<{ id: string; number: number; entry_date: Date; description: string; source_type: string; debit: bigint; credit: bigint; memo: string | null; outlet_id: string | null }[]>`
      SELECT e.id, e.number, e.entry_date, e.description, e.source_type, l.debit, l.credit, l.memo, l.outlet_id
      FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
      WHERE l.account_id = ${accountId}::uuid AND e.entry_date BETWEEN ${f.from}::date AND ${f.to}::date ${outletSql}
      ORDER BY e.entry_date, e.number, l.position LIMIT 2000`;
    const type = a.type as AccountKind;
    const opening = naturalBalance(type, Number(open?.d ?? 0), Number(open?.c ?? 0));
    const outlets = new Map((await tx.outlet.findMany({ select: { id: true, name: true } })).map((o) => [o.id, o.name]));
    let running = opening;
    const lines = rows.map((r) => {
      running += naturalBalance(type, Number(r.debit), Number(r.credit));
      return {
        journalId: r.id,
        number: r.number,
        date: ymd(r.entry_date),
        description: r.description,
        sourceLabel: SOURCE_LABEL[r.source_type] ?? r.source_type,
        memo: r.memo,
        outlet: r.outlet_id ? (outlets.get(r.outlet_id) ?? null) : null,
        debit: Number(r.debit),
        credit: Number(r.credit),
        balance: running,
      };
    });
    return {
      account: { id: a.id, code: a.code, name: a.name, type: a.type, isCash: a.isCash, systemKey: a.systemKey },
      period: { from: f.from, to: f.to },
      opening,
      debit: lines.reduce((x, l) => x + l.debit, 0),
      credit: lines.reduce((x, l) => x + l.credit, 0),
      closing: running,
      lines,
      truncated: rows.length === 2000,
    };
  }
}
