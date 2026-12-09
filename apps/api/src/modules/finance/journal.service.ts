import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import type { Tx } from '@tenant-os/db';
import { addDays, journalTotals, localDate, splitRefund } from '@tenant-os/domain';
import { CONFIG, type AppConfig } from '../../config';
import { conflict } from '../../common/errors';
import { DbService } from '../../infra/db.service';
import { RedisService } from '../../infra/redis.service';

/** System accounts that automatic journals post to (seeded for every business by the database). */
export type SystemAccount =
  | 'CASH'
  | 'PETTY_CASH'
  | 'BANK'
  | 'GATEWAY'
  | 'INVENTORY'
  | 'INVENTORY_TRANSIT'
  | 'AP'
  | 'TAX'
  | 'CAPITAL'
  | 'OPENING_EQUITY'
  | 'DRAWINGS'
  | 'RETAINED'
  | 'SALES'
  | 'SERVICE'
  | 'DISCOUNT'
  | 'RETURNS'
  | 'COGS'
  | 'PURCHASE_VARIANCE'
  | 'WASTE'
  | 'INV_VARIANCE'
  | 'GATEWAY_FEE'
  | 'OTHER_INCOME'
  | 'OTHER_EXPENSE';

export interface DraftLine {
  /** a system account key, or an account id */
  account: SystemAccount | { id: string };
  outletId?: string | null;
  /** signed: positive = debit, negative = credit */
  amount: number;
  memo?: string | null;
}

export interface DraftEntry {
  date: string;
  description: string;
  sourceType: string;
  sourceKey: string;
  sourceId?: string | null;
  reversalOf?: string | null;
  createdBy?: string | null;
  lines: DraftLine[];
  /** automatic postings dated inside a closed period move to the first open day; manual ones are refused */
  shiftIfClosed?: boolean;
}

export interface AccountRow {
  id: string;
  code: string;
  name: string;
  type: string;
  systemKey: string | null;
  isCash: boolean;
  status: string;
}

const ymd = (d: Date) => d.toISOString().slice(0, 10);
const asDate = (s: string) => new Date(`${s}T00:00:00Z`);
const pad = (n: number) => String(n).padStart(4, '0');

/** Writes journals. Every automatic and manual posting goes through `post`. */
@Injectable()
export class Journals {
  /** Next running number of a document kind (po, bill, pay, ret, exp, je) for this business. */
  async nextNumber(tx: Tx, tenantId: string, kind: string): Promise<number> {
    const [row] = await tx.$queryRaw<{ last_no: number }[]>`
      INSERT INTO doc_counters (tenant_id, kind, last_no) VALUES (${tenantId}::uuid, ${kind}, 1)
      ON CONFLICT (tenant_id, kind) DO UPDATE SET last_no = doc_counters.last_no + 1
      RETURNING last_no`;
    return row!.last_no;
  }

  async accounts(tx: Tx): Promise<AccountRow[]> {
    return tx.account.findMany({
      select: { id: true, code: true, name: true, type: true, systemKey: true, isCash: true, status: true },
      orderBy: { code: 'asc' },
    });
  }

  async closedThrough(tx: Tx): Promise<string | null> {
    const s = await tx.financeSettings.findFirst({ select: { closedThrough: true } });
    return s?.closedThrough ? ymd(s.closedThrough) : null;
  }

  async timezone(tx: Tx, tenantId: string): Promise<string> {
    const t = await tx.tenant.findUnique({ where: { id: tenantId }, select: { timezone: true } });
    return t?.timezone ?? 'Asia/Jakarta';
  }

  /**
   * Posts one balanced entry. Lines on the same account and outlet are merged, zero lines dropped; an entry
   * that nets to nothing is not written (returns null). The database re-checks balance and the closed period.
   */
  async post(
    tx: Tx,
    tenantId: string,
    e: DraftEntry,
    cache?: { accounts?: AccountRow[]; closedThrough?: string | null },
  ): Promise<{ id: string; number: number; date: string } | null> {
    const accounts = cache?.accounts ?? (await this.accounts(tx));
    const byKey = new Map(accounts.filter((a) => a.systemKey).map((a) => [a.systemKey!, a]));
    const byId = new Map(accounts.map((a) => [a.id, a]));
    const merged = new Map<string, { accountId: string; outletId: string | null; amount: number; memo: string | null }>();
    for (const l of e.lines) {
      if (!Number.isSafeInteger(l.amount)) throw new Error(`journal amount must be an integer: ${l.amount}`);
      const acc = typeof l.account === 'string' ? byKey.get(l.account) : byId.get(l.account.id);
      if (!acc) throw new Error(`unknown account ${JSON.stringify(l.account)}`);
      const key = `${acc.id}:${l.outletId ?? ''}:${l.memo ?? ''}`;
      const cur = merged.get(key);
      if (cur) cur.amount += l.amount;
      else merged.set(key, { accountId: acc.id, outletId: l.outletId ?? null, amount: l.amount, memo: l.memo ?? null });
    }
    const lines = [...merged.values()].filter((l) => l.amount !== 0);
    const totals = journalTotals(
      lines.map((l) => ({ debit: Math.max(l.amount, 0), credit: Math.max(-l.amount, 0) })),
    );
    if (totals.debit === 0 && totals.credit === 0) return null;
    if (!totals.balanced) throw new Error(`unbalanced journal ${e.sourceType}:${e.sourceKey} (${totals.debit} / ${totals.credit})`);

    let date = e.date;
    let originalDate: string | null = null;
    const closed = cache && 'closedThrough' in cache ? cache.closedThrough : await this.closedThrough(tx);
    if (closed && date <= closed) {
      if (!e.shiftIfClosed) throw conflict('PERIOD_CLOSED', `Buku sudah ditutup sampai ${closed}. Pilih tanggal sesudahnya.`);
      originalDate = date;
      date = addDays(closed, 1);
    }
    const number = await this.nextNumber(tx, tenantId, 'je');
    // debits first, then credits: the order accountants read an entry in
    lines.sort((a, b) => (a.amount > 0 === b.amount > 0 ? 0 : a.amount > 0 ? -1 : 1));
    const entry = await tx.journalEntry.create({
      data: {
        tenantId,
        number,
        entryDate: asDate(date),
        originalDate: originalDate ? asDate(originalDate) : null,
        description: e.description.slice(0, 200),
        sourceType: e.sourceType,
        sourceKey: e.sourceKey,
        sourceId: e.sourceId ?? null,
        reversalOf: e.reversalOf ?? null,
        createdBy: e.createdBy ?? null,
        lines: {
          create: lines.map((l, i) => ({
            position: i,
            accountId: l.accountId,
            outletId: l.outletId,
            debit: BigInt(Math.max(l.amount, 0)),
            credit: BigInt(Math.max(-l.amount, 0)),
            memo: l.memo,
          })),
        },
      },
      select: { id: true },
    });
    // run the deferred balance check now, so a bad entry fails here and not at commit
    await tx.$executeRawUnsafe('SET CONSTRAINTS journal_entries_balanced, journal_lines_balanced IMMEDIATE');
    await tx.$executeRawUnsafe('SET CONSTRAINTS journal_entries_balanced, journal_lines_balanced DEFERRED');
    return { id: entry.id, number, date };
  }

  /** Mirror entry of a posted journal (debits become credits). A journal is reversed at most once. */
  async reverse(tx: Tx, tenantId: string, entryId: string, input: { date: string; reason: string; userId: string; sourceType?: string }) {
    const orig = await tx.journalEntry.findUnique({ where: { id: entryId }, include: { lines: true } });
    if (!orig) return null;
    if (orig.reversalOf) throw conflict('JOURNAL_IS_REVERSAL', 'Jurnal pembalik tidak bisa dibalik lagi');
    if (await tx.journalEntry.findUnique({ where: { reversalOf: entryId }, select: { id: true } }))
      throw conflict('JOURNAL_ALREADY_REVERSED', `Jurnal JU-${pad(orig.number)} sudah dibalik`);
    return this.post(tx, tenantId, {
      date: input.date,
      description: `Pembalik JU-${pad(orig.number)}: ${input.reason}`,
      sourceType: input.sourceType ?? 'reversal',
      sourceKey: entryId,
      sourceId: entryId,
      reversalOf: entryId,
      createdBy: input.userId,
      lines: orig.lines.map((l) => ({
        account: { id: l.accountId },
        outletId: l.outletId,
        amount: Number(l.credit) - Number(l.debit),
        memo: l.memo,
      })),
    });
  }
}

interface QueueRow {
  id: bigint;
  source_type: string;
  source_key: string;
  attempts: number;
}

interface Ctx {
  tenantId: string;
  tz: string;
  accounts: AccountRow[];
  closedThrough: string | null;
  outletOf: Map<string, string | null>;
}

const BATCH = 200;

/**
 * Turns operational events into journals, asynchronously. Database triggers queue every stock movement,
 * every order that becomes paid, every refund and every order/transfer waste record in `finance_queue`;
 * this poster drains the queue per business (one poster per business at a time, by Redis lock) and deletes
 * each queue row in the same transaction as its journal, so each event posts exactly once.
 */
@Injectable()
export class FinancePoster implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger('FinancePoster');
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly db: DbService,
    private readonly redis: RedisService,
    private readonly journals: Journals,
    @Inject(CONFIG) private readonly cfg: AppConfig,
  ) {}

  onApplicationBootstrap() {
    if (!this.cfg.FINANCE_POST_MS) return;
    this.timer = setInterval(() => void this.tick().catch((e) => this.log.error(e)), this.cfg.FINANCE_POST_MS);
    this.timer.unref();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Background run: every business with due work. */
  async tick(): Promise<number> {
    const rows = await this.db.system.$queryRaw<{ tenant_id: string }[]>`
      SELECT DISTINCT tenant_id FROM finance_queue WHERE next_at <= now() LIMIT 50`;
    let n = 0;
    for (const r of rows) n += (await this.drain(r.tenant_id, { wait: false })).posted;
    return n;
  }

  /** Pending and failed work of one business (shown on the finance pages). */
  async status(tx: Tx) {
    const [row] = await tx.$queryRaw<{ pending: bigint; failing: bigint; last_error: string | null }[]>`
      SELECT count(*) FILTER (WHERE attempts = 0) AS pending, count(*) FILTER (WHERE attempts > 0) AS failing,
             (SELECT last_error FROM finance_queue WHERE attempts > 0 ORDER BY id LIMIT 1) AS last_error
      FROM finance_queue`;
    return { pending: Number(row?.pending ?? 0), failing: Number(row?.failing ?? 0), lastError: row?.last_error ?? null };
  }

  /**
   * Posts everything due for one business. Reports call this first so they always include the latest sales.
   * `wait`: wait up to ~3 s for a running poster of the same business instead of skipping.
   */
  async drain(tenantId: string, opts: { wait?: boolean; max?: number } = {}): Promise<{ posted: number; failed: number }> {
    const token = randomUUID();
    const key = `lock:finance-post:${tenantId}`;
    let got = await this.redis.client.set(key, token, 'PX', 120_000, 'NX');
    for (let i = 0; !got && opts.wait !== false && i < 15; i++) {
      await new Promise((r) => setTimeout(r, 200));
      got = await this.redis.client.set(key, token, 'PX', 120_000, 'NX');
    }
    if (!got) return { posted: 0, failed: 0 };
    let posted = 0;
    let failed = 0;
    try {
      const max = opts.max ?? 5_000;
      for (let done = 0; done < max; ) {
        const r = await this.db.tenant({ tenantId }, (tx) => this.batch(tx, tenantId));
        posted += r.posted;
        failed += r.failed;
        done += r.rows;
        if (r.rows < BATCH) break;
      }
    } finally {
      await this.redis.client.eval(
        "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
        1,
        key,
        token,
      );
    }
    return { posted, failed };
  }

  private async batch(tx: Tx, tenantId: string): Promise<{ rows: number; posted: number; failed: number }> {
    const rows = await tx.$queryRaw<QueueRow[]>`
      SELECT id, source_type, source_key, attempts FROM finance_queue WHERE next_at <= now()
      ORDER BY id LIMIT ${BATCH} FOR UPDATE SKIP LOCKED`;
    if (!rows.length) return { rows: 0, posted: 0, failed: 0 };
    const locs = await tx.stockLocation.findMany({ select: { id: true, outletId: true } });
    const ctx: Ctx = {
      tenantId,
      tz: await this.journals.timezone(tx, tenantId),
      accounts: await this.journals.accounts(tx),
      closedThrough: await this.journals.closedThrough(tx),
      outletOf: new Map(locs.map((l) => [l.id, l.outletId])),
    };

    // units of work: stock movements grouped by their source document, every other row on its own
    const units: { rows: QueueRow[]; run: () => Promise<number> }[] = [];
    const moveRows = rows.filter((r) => r.source_type === 'stock_movement');
    if (moveRows.length) units.push(...(await this.stockUnits(tx, ctx, moveRows)));
    for (const r of rows) {
      if (r.source_type === 'order') units.push({ rows: [r], run: () => this.postOrder(tx, ctx, r.source_key) });
      else if (r.source_type === 'refund') units.push({ rows: [r], run: () => this.postRefund(tx, ctx, r.source_key) });
      else if (r.source_type === 'waste') units.push({ rows: [r], run: () => this.postWaste(tx, ctx, r.source_key) });
    }
    // queue order: the earliest event first (a refund never posts before its sale)
    units.sort((a, b) => Number(a.rows[0]!.id - b.rows[0]!.id));

    let posted = 0;
    let failed = 0;
    for (const u of units) {
      await tx.$executeRawUnsafe('SAVEPOINT post_unit');
      try {
        posted += await u.run();
        await tx.$executeRawUnsafe('RELEASE SAVEPOINT post_unit');
        await tx.financeQueue.deleteMany({ where: { id: { in: u.rows.map((r) => r.id) } } });
      } catch (e) {
        await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT post_unit');
        failed++;
        const full = e instanceof Error ? e.message : String(e);
        const msg = full.length > 600 ? `…${full.slice(-600)}` : full;
        this.log.warn(`posting ${u.rows[0]!.source_type}:${u.rows[0]!.source_key} failed: ${msg}`);
        for (const r of u.rows)
          await tx.$executeRaw`UPDATE finance_queue SET attempts = attempts + 1, last_error = ${msg},
            next_at = now() + make_interval(mins => LEAST(power(2, attempts)::int, 360)) WHERE id = ${r.id}`;
      }
    }
    // rows whose movement no longer belongs to a unit (already posted with its document) are simply done
    const handled = new Set(units.flatMap((u) => u.rows.map((r) => r.id)));
    const orphan = rows.filter((r) => !handled.has(r.id)).map((r) => r.id);
    if (orphan.length) await tx.financeQueue.deleteMany({ where: { id: { in: orphan } } });
    return { rows: rows.length, posted, failed };
  }

  private post(tx: Tx, ctx: Ctx, e: DraftEntry) {
    return this.journals.post(tx, ctx.tenantId, { ...e, shiftIfClosed: true }, ctx);
  }

  // ================================================================ stock

  /**
   * Groups the batch's movements by source document. A document's movements are all written in one
   * transaction, but a batch boundary may cut through them: each group pulls in the rest of its rows.
   */
  private async stockUnits(tx: Tx, ctx: Ctx, rows: QueueRow[]) {
    const ids = rows.map((r) => BigInt(r.source_key));
    const moves = await tx.stockMovement.findMany({ where: { id: { in: ids } } });
    const groups = new Map<string, { sourceType: string; sourceId: string; kind: string }>();
    for (const m of moves) {
      const key = `${m.sourceType}:${m.sourceId}:${m.kind}`;
      if (!groups.has(key)) groups.set(key, { sourceType: m.sourceType, sourceId: m.sourceId, kind: m.kind });
    }
    // sales: one cost-of-goods entry per order rather than per order line
    const saleItemIds = [...groups.values()].filter((g) => g.kind === 'sale' && g.sourceType === 'order_item').map((g) => g.sourceId);
    const orderOfItem = new Map<string, string>();
    if (saleItemIds.length)
      for (const i of await tx.orderItem.findMany({ where: { id: { in: saleItemIds } }, select: { id: true, orderId: true } }))
        orderOfItem.set(i.id, i.orderId);

    const units = new Map<string, { kind: string; sourceType: string; sourceId: string; itemIds?: string[] }>();
    for (const g of groups.values()) {
      if (g.kind === 'sale' && g.sourceType === 'order_item') {
        const orderId = orderOfItem.get(g.sourceId) ?? g.sourceId;
        const u = units.get(`sale:${orderId}`) ?? { kind: 'sale', sourceType: 'order', sourceId: orderId, itemIds: [] };
        u.itemIds!.push(g.sourceId);
        units.set(`sale:${orderId}`, u);
      } else units.set(`${g.sourceType}:${g.sourceId}:${g.kind}`, g);
    }

    const out: { rows: QueueRow[]; run: () => Promise<number> }[] = [];
    for (const u of units.values()) {
      // every still-queued movement of this document (also outside this batch)
      const all = await tx.stockMovement.findMany({
        where:
          u.kind === 'sale' && u.itemIds
            ? { sourceType: 'order_item', sourceId: { in: u.itemIds }, kind: 'sale' }
            : { sourceType: u.sourceType, sourceId: u.sourceId, kind: u.kind as never },
        orderBy: { id: 'asc' },
      });
      const keys = all.map((m) => m.id.toString());
      const queued = await tx.$queryRaw<QueueRow[]>`
        SELECT id, source_type, source_key, attempts FROM finance_queue
        WHERE source_type = 'stock_movement' AND source_key = ANY(${keys}::text[]) ORDER BY id FOR UPDATE`;
      if (!queued.length) continue;
      const mine = new Set(queued.map((q) => q.source_key));
      const movesToPost = all.filter((m) => mine.has(m.id.toString()));
      out.push({ rows: queued, run: () => this.postStock(tx, ctx, u, movesToPost) });
    }
    return out;
  }

  private async postStock(
    tx: Tx,
    ctx: Ctx,
    u: { kind: string; sourceType: string; sourceId: string },
    moves: { id: bigint; locationId: string; value: bigint; createdAt: Date; sourceType: string }[],
  ): Promise<number> {
    if (!moves.length) return 0;
    const first = moves[0]!;
    const sourceKey = `${u.sourceType}:${u.sourceId}:${u.kind}:${first.id}`;
    let date = localDate(first.createdAt, ctx.tz);
    // per outlet (warehouses have none)
    const byOutlet = new Map<string | null, number>();
    for (const m of moves) {
      const o = ctx.outletOf.get(m.locationId) ?? null;
      byOutlet.set(o, (byOutlet.get(o) ?? 0) + Number(m.value));
    }
    const inv = (sign: 1 | -1, account: SystemAccount = 'INVENTORY'): DraftLine[] =>
      [...byOutlet].map(([outletId, v]) => ({ account, outletId, amount: sign * v }));
    const total = [...byOutlet.values()].reduce((a, b) => a + b, 0);
    const lines: DraftLine[] = [];
    let description = '';

    switch (u.kind) {
      case 'opening':
        description = 'Saldo awal persediaan';
        lines.push(...inv(1), ...inv(-1, 'OPENING_EQUITY'));
        break;
      case 'receipt': {
        const g = await tx.goodsReceipt.findUnique({ where: { id: u.sourceId } });
        const po = g?.purchaseOrderId ? await tx.purchaseOrder.findUnique({ where: { id: g.purchaseOrderId }, select: { number: true } }) : null;
        const supplier = g?.supplierId ? await tx.supplier.findUnique({ where: { id: g.supplierId }, select: { name: true } }) : null;
        description = ['Penerimaan barang', supplier?.name ?? g?.supplierName, po ? `PO-${pad(po.number)}` : null, g?.reference]
          .filter(Boolean)
          .join(' · ');
        const paid = g ? Number(g.total) : total;
        const credit: DraftLine['account'] =
          g?.payment === 'payable' ? 'AP' : g?.payAccountId ? { id: g.payAccountId } : g?.payment === 'bank' ? 'BANK' : 'CASH';
        const outletId = g ? (ctx.outletOf.get(g.locationId) ?? null) : null;
        lines.push(...inv(1), { account: credit, outletId, amount: -paid });
        // the invoice and the stock value differ by rounding (or a free item): price variance
        if (paid !== total) lines.push({ account: 'PURCHASE_VARIANCE', outletId, amount: paid - total });
        break;
      }
      case 'sale': {
        const o = await tx.order.findUnique({ where: { id: u.sourceId }, select: { number: true, businessDate: true } });
        if (o) date = ymd(o.businessDate);
        description = `HPP pesanan #${pad(o?.number ?? 0)}`;
        lines.push(...inv(-1, 'COGS'), ...inv(1));
        break;
      }
      case 'waste':
        description = 'Waste bahan';
        lines.push(...inv(-1, 'WASTE'), ...inv(1));
        break;
      case 'transfer_out':
      case 'transfer_in': {
        const t = await tx.stockTransfer.findUnique({ where: { id: u.sourceId }, select: { number: true } });
        description = `Transfer TRF-${pad(t?.number ?? 0)} ${u.kind === 'transfer_out' ? 'dikirim' : 'diterima'}`;
        lines.push(...inv(1), { account: 'INVENTORY_TRANSIT', outletId: null, amount: -total });
        break;
      }
      case 'count': {
        const c = await tx.stockCount.findUnique({ where: { id: u.sourceId }, select: { number: true } });
        description = `Selisih opname #${c?.number ?? ''}`;
        lines.push(...inv(1), ...inv(-1, 'INV_VARIANCE'));
        break;
      }
      case 'adjustment':
        description = 'Koreksi stok';
        lines.push(...inv(1), ...inv(-1, 'INV_VARIANCE'));
        break;
      case 'purchase_return': {
        const r = await tx.purchaseReturn.findUnique({ where: { id: u.sourceId } });
        description = `Retur pembelian RTR-${pad(r?.number ?? 0)}`;
        const credit = r ? Number(r.total) : -total;
        const outletId = r ? (ctx.outletOf.get(r.locationId) ?? null) : null;
        const account: DraftLine['account'] = !r || r.settlement === 'credit' ? 'AP' : { id: r.accountId! };
        lines.push(...inv(1), { account, outletId, amount: credit });
        // goods leave at average cost; the supplier credits the agreed price
        if (credit !== -total) lines.push({ account: 'PURCHASE_VARIANCE', outletId, amount: -total - credit });
        break;
      }
      default:
        throw new Error(`no posting rule for stock movement kind ${u.kind}`);
    }
    const r = await this.post(tx, ctx, { date, description, sourceType: 'stock', sourceKey, sourceId: u.sourceId, lines });
    return r ? 1 : 0;
  }

  // ================================================================ sales

  private async postOrder(tx: Tx, ctx: Ctx, orderId: string): Promise<number> {
    if (await tx.journalEntry.findUnique({ where: { tenantId_sourceType_sourceKey: { tenantId: ctx.tenantId, sourceType: 'order', sourceKey: orderId } } }))
      return 0;
    const o = await tx.order.findUnique({ where: { id: orderId }, include: { payments: { where: { status: 'succeeded' } } } });
    if (!o || !['paid', 'partially_refunded', 'refunded'].includes(o.paymentStatus)) return 0;
    const outletId = o.outletId;
    const lines: DraftLine[] = [
      { account: 'SALES', outletId, amount: -Number(o.gross) },
      { account: 'DISCOUNT', outletId, amount: Number(o.itemDiscount) + Number(o.promoDiscount) + Number(o.orderDiscount) },
      { account: 'SERVICE', outletId, amount: -Number(o.service) },
      { account: 'TAX', outletId, amount: -Number(o.tax) },
    ];
    let received = 0;
    for (const p of o.payments) {
      received += Number(p.amount);
      lines.push({ account: payAccount(p.method, p.provider), outletId, amount: Number(p.amount), memo: methodLabel(p.method) });
    }
    const gap = Number(o.total) - received;
    if (gap > 0) lines.push({ account: 'OTHER_EXPENSE', outletId, amount: gap, memo: 'Selisih pembayaran' });
    if (gap < 0) lines.push({ account: 'OTHER_INCOME', outletId, amount: gap, memo: 'Selisih pembayaran' });
    const r = await this.post(tx, ctx, {
      date: ymd(o.businessDate),
      description: `Penjualan #${pad(o.number)}${o.tableLabel ? ` · ${o.tableLabel}` : ''}`,
      sourceType: 'order',
      sourceKey: orderId,
      sourceId: orderId,
      lines,
    });
    return r ? 1 : 0;
  }

  private async postRefund(tx: Tx, ctx: Ctx, refundId: string): Promise<number> {
    if (await tx.journalEntry.findUnique({ where: { tenantId_sourceType_sourceKey: { tenantId: ctx.tenantId, sourceType: 'refund', sourceKey: refundId } } }))
      return 0;
    const r = await tx.refund.findUnique({ where: { id: refundId }, include: { order: true, payment: { select: { provider: true } } } });
    if (!r) return 0;
    const o = r.order;
    const split = splitRefund({ net: Number(o.net), service: Number(o.service), tax: Number(o.tax), total: Number(o.total) }, Number(r.amount));
    const outletId = o.outletId;
    const res = await this.post(tx, ctx, {
      date: localDate(r.createdAt, ctx.tz),
      description: `Refund pesanan #${pad(o.number)}: ${r.reason}`,
      sourceType: 'refund',
      sourceKey: refundId,
      sourceId: refundId,
      lines: [
        { account: 'RETURNS', outletId, amount: split.net },
        { account: 'SERVICE', outletId, amount: split.service },
        { account: 'TAX', outletId, amount: split.tax },
        { account: payAccount(r.method, r.payment.provider), outletId, amount: -Number(r.amount), memo: methodLabel(r.method) },
      ],
    });
    return res ? 1 : 0;
  }

  /** Ingredients of refunded/cancelled orders and transfer losses: no stock moves now, the cost is reclassified. */
  private async postWaste(tx: Tx, ctx: Ctx, wasteId: string): Promise<number> {
    const w = await tx.wasteRecord.findUnique({ where: { id: wasteId } });
    if (!w || w.sourceType === 'manual' || w.value === 0n) return 0;
    const outletId = ctx.outletOf.get(w.locationId) ?? null;
    const v = Number(w.value);
    const from: SystemAccount = w.sourceType === 'transfer' ? 'INVENTORY_TRANSIT' : 'COGS';
    const r = await this.post(tx, ctx, {
      date: localDate(w.createdAt, ctx.tz),
      description: w.sourceType === 'transfer' ? 'Susut transfer stok' : w.reason === 'voided' ? 'Bahan pesanan batal (sudah dibuat)' : 'Bahan pesanan refund (sudah dibuat)',
      sourceType: 'waste',
      sourceKey: wasteId,
      sourceId: wasteId,
      lines: [
        { account: 'WASTE', outletId, amount: v },
        { account: from, outletId: from === 'COGS' ? outletId : null, amount: -v },
      ],
    });
    return r ? 1 : 0;
  }
}

/** Cash in the drawer; gateway payments wait in the gateway balance until settled; card/QRIS on the bank's own EDC go to the bank. */
export function payAccount(method: string, provider: string | null): SystemAccount {
  if (method === 'cash') return 'CASH';
  return provider ? 'GATEWAY' : 'BANK';
}

const METHOD_LABEL: Record<string, string> = { cash: 'Tunai', qris: 'QRIS', card: 'Kartu', ewallet: 'E-wallet', va: 'Virtual account' };
const methodLabel = (m: string) => METHOD_LABEL[m] ?? m;

