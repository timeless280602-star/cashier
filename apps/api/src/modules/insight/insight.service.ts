import { Injectable } from '@nestjs/common';
import type { InsightDimension, InsightFilter } from '@tenant-os/contracts';
import { Prisma, type Tx } from '@tenant-os/db';
import {
  addDays,
  daysBetween,
  forecast,
  localDate,
  MENU_CLASS_ADVICE,
  MENU_CLASS_LABEL,
  menuEngineering,
  naturalBalance,
  pct,
  pctChange,
  previousPeriod,
  splitRefund,
  type AccountKind,
} from '@tenant-os/domain';
import { forbidden } from '../../common/errors';

/**
 * Analytics over paid orders. Definitions (shown in the app under "Cara menghitung"):
 *  - an order counts on its business day once it is paid (paid, partially refunded or refunded), like the journal;
 *  - penjualan kotor = Σ gross; diskon = item + promo/voucher/poin + order discounts; penjualan = kotor − diskon;
 *  - refund counts on the day it was made (business time zone), net of service and tax, like the journal;
 *  - penjualan bersih = penjualan − refund. With only period and outlet filters this equals the journal's
 *    sales − discounts − returns, which the overview checks and shows.
 *  - profit figures (laba kotor, laba usaha, food cost) come from the journal, so they always match Keuangan.
 */
export interface Scope {
  tenantId: string;
  /** outlets the caller may see; null = all */
  outlets: string[] | null;
  timezone: string;
}
export interface Filter extends InsightFilter {
  /** outlets to include after applying the caller's scope; null = all */
  outletIds: string[] | null;
}

const PAID = Prisma.sql`o.payment_status IN ('paid', 'partially_refunded', 'refunded')`;
const n = (v: bigint | number | null | undefined) => Number(v ?? 0);

export const DIMENSION_LABEL: Record<InsightDimension, string> = {
  day: 'Hari',
  week: 'Minggu',
  month: 'Bulan',
  hour: 'Jam',
  weekday: 'Hari dalam minggu',
  outlet: 'Outlet',
  category: 'Kategori',
  product: 'Menu',
  employee: 'Kasir',
  payment: 'Metode bayar',
  channel: 'Kanal',
  type: 'Jenis pesanan',
  segment: 'Segmen pelanggan',
};
export const WEEKDAY = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
export const CHANNEL_LABEL: Record<string, string> = { pos: 'Kasir', self_order: 'QR self-order' };
export const TYPE_LABEL: Record<string, string> = {
  dine_in: 'Dine-in',
  takeaway: 'Takeaway',
  delivery: 'Delivery',
  pickup: 'Pickup',
};
export const METHOD_LABEL: Record<string, string> = {
  cash: 'Tunai',
  qris: 'QRIS',
  card: 'Kartu',
  ewallet: 'E-wallet',
  va: 'Virtual account',
};

export interface Kpis {
  orders: number;
  itemsSold: number;
  gross: number;
  discounts: number;
  sales: number;
  refunds: number;
  refundOrders: number;
  netSales: number;
  service: number;
  tax: number;
  aov: number;
  refundRate: number | null;
  memberOrders: number;
  memberSales: number;
  members: number;
}

export interface BreakdownRow {
  key: string;
  label: string;
  orders: number;
  qty: number | null;
  gross: number;
  discounts: number;
  sales: number;
  refunds: number | null;
  netSales: number | null;
  /** cost of goods; when only part of the portions has a cost, the rest is estimated at the same unit cost */
  cost: number | null;
  margin: number | null;
  share: number | null;
  /** share of portions (0–1) whose cost is known; absent when the row has no portions */
  costCoverage?: number | null;
}

@Injectable()
export class InsightService {
  // ================================================================ scope and filters

  /** Applies the caller's outlet scope; an outlet outside it is refused, not silently ignored. */
  filter(scope: Scope, q: InsightFilter): Filter {
    if (q.outletId) {
      if (scope.outlets && !scope.outlets.includes(q.outletId))
        throw forbidden('Anda tidak punya akses ke outlet ini');
      return { ...q, outletIds: [q.outletId] };
    }
    return { ...q, outletIds: scope.outlets };
  }

  /** true when only period and outlet narrow the data, so totals can be compared with the journal */
  plain(f: Filter) {
    return !f.channel && !f.type && !f.employeeId && !f.method && !f.segment;
  }

  private conds(f: Filter, opts: { dates?: { from: string; to: string } | null } = {}) {
    const d = opts.dates === undefined ? { from: f.from, to: f.to } : opts.dates;
    const parts: Prisma.Sql[] = [PAID];
    if (d) parts.push(Prisma.sql`o.business_date BETWEEN ${d.from}::date AND ${d.to}::date`);
    if (f.outletIds) parts.push(Prisma.sql`o.outlet_id = ANY(${f.outletIds}::uuid[])`);
    if (f.channel) parts.push(Prisma.sql`o.channel::text = ${f.channel}`);
    if (f.type) parts.push(Prisma.sql`o.type::text = ${f.type}`);
    if (f.employeeId) parts.push(Prisma.sql`o.created_by = ${f.employeeId}::uuid`);
    if (f.method)
      parts.push(
        Prisma.sql`EXISTS (SELECT 1 FROM payments pm WHERE pm.order_id = o.id AND pm.status = 'succeeded' AND pm.method::text = ${f.method})`,
      );
    if (f.segment === 'member') parts.push(Prisma.sql`o.customer_id IS NOT NULL`);
    else if (f.segment === 'guest') parts.push(Prisma.sql`o.customer_id IS NULL`);
    else if (f.segment?.startsWith('tier:'))
      parts.push(
        Prisma.sql`EXISTS (SELECT 1 FROM customers cs WHERE cs.id = o.customer_id AND cs.tier_id = ${f.segment.slice(5)}::uuid)`,
      );
    return Prisma.join(parts, ' AND ');
  }

  // ================================================================ KPIs

  private async refundRows(tx: Tx, f: Filter, tz: string, from: string, to: string) {
    const rows = await tx.$queryRaw<
      {
        amount: bigint;
        net: bigint;
        service: bigint;
        tax: bigint;
        total: bigint;
        order_id: string;
        day: Date;
        method: string;
        outlet_id: string;
        channel: string;
        type: string;
        created_by: string | null;
        customer_id: string | null;
        tier_id: string | null;
      }[]
    >`
      SELECT r.amount, o.net, o.service, o.tax, o.total, o.id AS order_id, (r.created_at AT TIME ZONE ${tz})::date AS day, r.method::text AS method,
             o.outlet_id, o.channel::text AS channel, o.type::text AS type, o.created_by, o.customer_id, cs.tier_id
      FROM refunds r JOIN orders o ON o.id = r.order_id LEFT JOIN customers cs ON cs.id = o.customer_id
      WHERE (r.created_at AT TIME ZONE ${tz})::date BETWEEN ${from}::date AND ${to}::date AND ${this.conds(f, { dates: null })}`;
    return rows.map((r) => ({
      ...r,
      day: ymd(r.day),
      amount: n(r.amount),
      split: splitRefund(
        { net: n(r.net), service: n(r.service), tax: n(r.tax), total: n(r.total) },
        n(r.amount),
      ),
    }));
  }

  async kpis(tx: Tx, f: Filter, tz: string, range = { from: f.from, to: f.to }): Promise<Kpis> {
    const g = { ...f, ...range };
    const [[o], [it], refunds] = await Promise.all([
      tx.$queryRaw<
        {
          orders: number;
          gross: bigint;
          discounts: bigint;
          net: bigint;
          service: bigint;
          tax: bigint;
          members: number;
          member_orders: number;
          member_net: bigint;
        }[]
      >`
        SELECT count(*)::int AS orders, coalesce(sum(o.gross), 0)::bigint AS gross,
               coalesce(sum(o.item_discount + o.promo_discount + o.order_discount), 0)::bigint AS discounts,
               coalesce(sum(o.net), 0)::bigint AS net, coalesce(sum(o.service), 0)::bigint AS service, coalesce(sum(o.tax), 0)::bigint AS tax,
               count(DISTINCT o.customer_id)::int AS members, count(*) FILTER (WHERE o.customer_id IS NOT NULL)::int AS member_orders,
               coalesce(sum(o.net) FILTER (WHERE o.customer_id IS NOT NULL), 0)::bigint AS member_net
        FROM orders o WHERE ${this.conds(g)}`,
      tx.$queryRaw<
        { qty: bigint }[]
      >`SELECT coalesce(sum(i.qty), 0)::bigint AS qty FROM order_items i JOIN orders o ON o.id = i.order_id WHERE ${this.conds(g)}`,
      this.refundRows(tx, g, tz, range.from, range.to),
    ]);
    const gross = n(o!.gross);
    const discounts = n(o!.discounts);
    const sales = n(o!.net);
    const refundNet = refunds.reduce((s, r) => s + r.split.net, 0);
    return {
      orders: o!.orders,
      itemsSold: n(it!.qty),
      gross,
      discounts,
      sales,
      refunds: refundNet,
      refundOrders: new Set(refunds.map((r) => r.order_id)).size,
      netSales: sales - refundNet,
      service: n(o!.service) - refunds.reduce((s, r) => s + r.split.service, 0),
      tax: n(o!.tax) - refunds.reduce((s, r) => s + r.split.tax, 0),
      aov: o!.orders ? Math.round(sales / o!.orders) : 0,
      refundRate: pct(refundNet, sales),
      memberOrders: o!.member_orders,
      memberSales: n(o!.member_net),
      members: o!.members,
    };
  }

  /** Journal totals by account type for the outlets in the filter (company-level lines only without an outlet filter). */
  async journal(tx: Tx, f: Filter, range = { from: f.from, to: f.to }) {
    const rows = await tx.$queryRaw<{ type: string; system_key: string | null; d: bigint; c: bigint }[]>`
      SELECT a.type::text AS type, a.system_key, coalesce(sum(l.debit), 0)::bigint AS d, coalesce(sum(l.credit), 0)::bigint AS c
      FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id
      WHERE e.entry_date BETWEEN ${range.from}::date AND ${range.to}::date
        AND a.type::text IN ('revenue', 'cogs', 'expense', 'other_income', 'other_expense')
        ${f.outletIds ? Prisma.sql`AND l.outlet_id = ANY(${f.outletIds}::uuid[])` : Prisma.empty}
      GROUP BY a.type, a.system_key`;
    const sum = (pred: (r: (typeof rows)[number]) => boolean) =>
      rows.filter(pred).reduce((s, r) => s + naturalBalance(r.type as AccountKind, n(r.d), n(r.c)), 0);
    const revenue = sum((r) => r.type === 'revenue');
    const cogs = sum((r) => r.type === 'cogs');
    const expense = sum((r) => r.type === 'expense');
    const other = sum((r) => r.type === 'other_income') - sum((r) => r.type === 'other_expense');
    const salesNet = sum((r) => ['SALES', 'DISCOUNT', 'RETURNS'].includes(r.system_key ?? ''));
    return {
      revenue,
      cogs,
      expense,
      salesNet,
      grossProfit: revenue - cogs,
      operatingProfit: revenue - cogs - expense,
      netProfit: revenue - cogs - expense + other,
      foodCostPct: salesNet > 0 ? pct(cogs, salesNet) : null,
    };
  }

  /** Waste share and inventory turnover from the stock ledger of the outlets' stock locations. */
  async stock(tx: Tx, f: Filter, tz: string) {
    const locs = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM stock_locations ${f.outletIds ? Prisma.sql`WHERE outlet_id = ANY(${f.outletIds}::uuid[])` : Prisma.empty}`;
    const ids = locs.map((l) => l.id);
    if (!ids.length)
      return {
        saleCost: 0,
        manualWaste: 0,
        wasteValue: 0,
        wastePct: null,
        avgInventory: 0,
        turnover: null,
        daysOnHand: null,
      };
    const [[m], [w], [inv]] = await Promise.all([
      tx.$queryRaw<{ sale: bigint; waste: bigint }[]>`
        SELECT coalesce(-sum(value) FILTER (WHERE kind = 'sale'), 0)::bigint AS sale, coalesce(-sum(value) FILTER (WHERE kind = 'waste'), 0)::bigint AS waste
        FROM stock_movements WHERE location_id = ANY(${ids}::uuid[]) AND (created_at AT TIME ZONE ${tz})::date BETWEEN ${f.from}::date AND ${f.to}::date`,
      tx.$queryRaw<{ v: bigint }[]>`
        SELECT coalesce(sum(value), 0)::bigint AS v FROM waste_records
        WHERE location_id = ANY(${ids}::uuid[]) AND (created_at AT TIME ZONE ${tz})::date BETWEEN ${f.from}::date AND ${f.to}::date`,
      tx.$queryRaw<{ open: bigint; close: bigint }[]>`
        SELECT coalesce(sum(value) FILTER (WHERE (created_at AT TIME ZONE ${tz})::date < ${f.from}::date), 0)::bigint AS open,
               coalesce(sum(value) FILTER (WHERE (created_at AT TIME ZONE ${tz})::date <= ${f.to}::date), 0)::bigint AS close
        FROM stock_movements WHERE location_id = ANY(${ids}::uuid[])`,
    ]);
    const saleCost = n(m!.sale);
    const manualWaste = n(m!.waste);
    const wasteValue = n(w!.v);
    const avgInventory = Math.round((n(inv!.open) + n(inv!.close)) / 2);
    const days = daysBetween(f.from, f.to) + 1;
    const turnover = avgInventory > 0 ? Math.round((saleCost / avgInventory) * 100) / 100 : null;
    return {
      saleCost,
      manualWaste,
      wasteValue,
      wastePct: pct(wasteValue, saleCost + manualWaste),
      avgInventory,
      turnover,
      daysOnHand: turnover && turnover > 0 ? Math.round((days / turnover) * 10) / 10 : null,
    };
  }

  // ================================================================ overview

  async overview(tx: Tx, scope: Scope, f: Filter, posting: { pending: number; failing: number }) {
    const prev = previousPeriod(f.from, f.to);
    const days = daysBetween(f.from, f.to) + 1;
    const [cur, before, journal, journalPrev, stock, series, hours, products, payments, channels] =
      await Promise.all([
        this.kpis(tx, f, scope.timezone),
        this.kpis(tx, f, scope.timezone, prev),
        this.journal(tx, f),
        this.journal(tx, f, prev),
        this.stock(tx, f, scope.timezone),
        this.series(tx, f, scope.timezone, days > 62 ? 'week' : 'day'),
        this.hours(tx, f),
        this.items(tx, f, 'product'),
        this.breakdown(tx, scope, f, 'payment'),
        this.breakdown(tx, scope, f, 'channel'),
      ]);
    const plain = this.plain(f);
    const change = <K extends keyof Kpis>(k: K) => pctChange(cur[k] as number, before[k] as number);
    const sold = products.filter((p) => p.qty! > 0);
    // menus sold without any known cost: the journal has no HPP for them, so food cost and margin look better than they are
    const uncosted = sold.filter((p) => p.cost === null && p.sales > 0).sort((a, b) => b.sales - a.sales);
    const uncostedSales = uncosted.reduce((s, p) => s + p.sales, 0);
    const costGap = uncosted.length
      ? { products: uncosted.length, names: uncosted.slice(0, 3).map((p) => p.label), sales: uncostedSales, share: pct(uncostedSales, cur.sales) }
      : null;
    const notSold = await tx.$queryRaw<{ id: string; name: string }[]>`
      SELECT p.id, p.name FROM products p
      WHERE p.status = 'active' AND p.id <> ALL(${sold.map((p) => p.key)}::uuid[]) AND p.created_at::date <= ${f.from}::date
      ORDER BY p.name LIMIT 50`;
    return {
      period: { from: f.from, to: f.to, days },
      previous: prev,
      filtered: !plain,
      kpis: cur,
      previousKpis: before,
      change: {
        netSales: change('netSales'),
        orders: change('orders'),
        aov: change('aov'),
        itemsSold: change('itemsSold'),
        refunds: change('refunds'),
        gross: change('gross'),
      },
      finance: plain
        ? {
            grossProfit: journal.grossProfit,
            operatingProfit: journal.operatingProfit,
            foodCostPct: journal.foodCostPct,
            grossMarginPct: pct(journal.grossProfit, journal.revenue),
            previous: {
              grossProfit: journalPrev.grossProfit,
              operatingProfit: journalPrev.operatingProfit,
              foodCostPct: journalPrev.foodCostPct,
            },
            change: {
              grossProfit: pctChange(journal.grossProfit, journalPrev.grossProfit),
              operatingProfit: pctChange(journal.operatingProfit, journalPrev.operatingProfit),
            },
            companyLines: f.outletIds === null,
            costGap,
          }
        : null,
      stock,
      reconciliation: plain
        ? {
            orders: cur.netSales,
            journal: journal.salesNet,
            diff: cur.netSales - journal.salesNet,
            matches: cur.netSales === journal.salesNet,
            pending: posting.pending,
            failing: posting.failing,
          }
        : null,
      series,
      hours,
      top: [...sold].sort((a, b) => b.sales - a.sales).slice(0, 5),
      low: [...sold].sort((a, b) => a.qty! - b.qty! || a.sales - b.sales).slice(0, 5),
      notSold: notSold.map((p) => ({ id: p.id, name: p.name })),
      payments: payments.rows,
      channels: channels.rows,
      highlights: await this.highlights(tx, scope, f, {
        cur,
        before,
        journal,
        journalPrev,
        hours,
        sold,
        notSold: notSold.length,
        plain,
        costGap,
      }),
    };
  }

  /** Revenue per day (or week) after refunds on their own day, so the bars add up to penjualan bersih. */
  async series(tx: Tx, f: Filter, tz: string, unit: 'day' | 'week') {
    const key =
      unit === 'week' ? Prisma.sql`date_trunc('week', o.business_date)::date` : Prisma.sql`o.business_date`;
    const rows = await tx.$queryRaw<{ k: Date; orders: number; sales: bigint }[]>`
      SELECT ${key} AS k, count(*)::int AS orders, coalesce(sum(o.net), 0)::bigint AS sales FROM orders o WHERE ${this.conds(f)} GROUP BY 1`;
    const refunds = await this.refundRows(tx, f, tz, f.from, f.to);
    const bucket = (d: string) => (unit === 'week' ? mondayOf(d) : d);
    const out: { date: string; orders: number; sales: number; refunds: number; netSales: number }[] = [];
    const start = unit === 'week' ? mondayOf(f.from) : f.from;
    for (let d = start; d <= f.to; d = addDays(d, unit === 'week' ? 7 : 1)) {
      const r = rows.find((x) => ymd(x.k) === d);
      const ref = refunds.filter((x) => bucket(x.day) === d).reduce((s, x) => s + x.split.net, 0);
      out.push({
        date: d,
        orders: r?.orders ?? 0,
        sales: n(r?.sales),
        refunds: ref,
        netSales: n(r?.sales) - ref,
      });
    }
    return { unit, points: out };
  }

  /** Orders and sales by local weekday (0 = Sunday) and hour of the outlet. */
  async hours(tx: Tx, f: Filter) {
    const rows = await tx.$queryRaw<{ dow: number; h: number; orders: number; sales: bigint }[]>`
      SELECT extract(dow FROM (o.created_at AT TIME ZONE ot.timezone))::int AS dow, extract(hour FROM (o.created_at AT TIME ZONE ot.timezone))::int AS h,
             count(*)::int AS orders, coalesce(sum(o.net), 0)::bigint AS sales
      FROM orders o JOIN outlets ot ON ot.id = o.outlet_id WHERE ${this.conds(f)} GROUP BY 1, 2`;
    return rows
      .map((r) => ({ weekday: r.dow, hour: r.h, orders: r.orders, sales: n(r.sales) }))
      .sort((a, b) => a.weekday - b.weekday || a.hour - b.hour);
  }

  // ================================================================ breakdowns

  /** Item-level rows for products or categories (the category is the product's current one). */
  async items(
    tx: Tx,
    f: Filter,
    by: 'product' | 'category',
    range = { from: f.from, to: f.to },
  ): Promise<BreakdownRow[]> {
    const g = { ...f, ...range };
    const cat = f.categoryId ? Prisma.sql`AND p.category_id = ${f.categoryId}::uuid` : Prisma.empty;
    const rows =
      by === 'product'
        ? await tx.$queryRaw<
            {
              key: string;
              label: string;
              orders: number;
              qty: bigint;
              gross: bigint;
              discounts: bigint;
              net: bigint;
              cost: bigint;
              known_qty: bigint;
            }[]
          >`
            SELECT i.product_id::text AS key, coalesce(max(p.name), max(i.name)) AS label, count(DISTINCT o.id)::int AS orders, sum(i.qty)::bigint AS qty,
                   sum(i.gross)::bigint AS gross, sum(i.item_discount + i.promo_discount + i.order_discount)::bigint AS discounts, sum(i.net)::bigint AS net,
                   coalesce(sum(coalesce(i.cost, i.cost_estimate)), 0)::bigint AS cost, coalesce(sum(i.qty) FILTER (WHERE coalesce(i.cost, i.cost_estimate) IS NOT NULL), 0)::bigint AS known_qty
            FROM order_items i JOIN orders o ON o.id = i.order_id LEFT JOIN products p ON p.id = i.product_id
            WHERE ${this.conds(g)} ${cat} GROUP BY i.product_id`
        : await tx.$queryRaw<
            {
              key: string;
              label: string;
              orders: number;
              qty: bigint;
              gross: bigint;
              discounts: bigint;
              net: bigint;
              cost: bigint;
              known_qty: bigint;
            }[]
          >`
            SELECT coalesce(p.category_id::text, 'none') AS key, coalesce(max(c.name), 'Tanpa kategori') AS label, count(DISTINCT o.id)::int AS orders, sum(i.qty)::bigint AS qty,
                   sum(i.gross)::bigint AS gross, sum(i.item_discount + i.promo_discount + i.order_discount)::bigint AS discounts, sum(i.net)::bigint AS net,
                   coalesce(sum(coalesce(i.cost, i.cost_estimate)), 0)::bigint AS cost, coalesce(sum(i.qty) FILTER (WHERE coalesce(i.cost, i.cost_estimate) IS NOT NULL), 0)::bigint AS known_qty
            FROM order_items i JOIN orders o ON o.id = i.order_id LEFT JOIN products p ON p.id = i.product_id LEFT JOIN categories c ON c.id = p.category_id
            WHERE ${this.conds(g)} ${cat} GROUP BY 1`;
    const total = rows.reduce((s, r) => s + n(r.net), 0);
    return rows
      .map((r) => {
        const qty = n(r.qty);
        const knownQty = n(r.known_qty);
        const cost =
          knownQty > 0 ? (knownQty === qty ? n(r.cost) : Math.round((n(r.cost) / knownQty) * qty)) : null;
        return {
          key: r.key,
          label: r.label,
          orders: r.orders,
          qty: n(r.qty),
          gross: n(r.gross),
          discounts: n(r.discounts),
          sales: n(r.net),
          refunds: null,
          netSales: null,
          cost,
          margin: cost === null ? null : n(r.net) - cost,
          share: total ? n(r.net) / total : null,
          costCoverage: qty > 0 ? knownQty / qty : null,
        };
      })
      .sort((a, b) => b.sales - a.sales);
  }

  async breakdown(
    tx: Tx,
    scope: Scope,
    f: Filter,
    by: InsightDimension,
  ): Promise<{ by: InsightDimension; rows: BreakdownRow[]; totals: BreakdownRow; note: string | null }> {
    let rows: BreakdownRow[];
    let note: string | null = null;
    if (by === 'product' || by === 'category') {
      rows = await this.items(tx, f, by);
      note = 'Refund tidak dibagi per menu; lihat refund di total pesanan.';
    } else if (by === 'payment') {
      const [paid, refunds] = await Promise.all([
        tx.$queryRaw<{ key: string; orders: number; amount: bigint }[]>`
          SELECT pm.method::text AS key, count(DISTINCT o.id)::int AS orders, coalesce(sum(pm.amount), 0)::bigint AS amount
          FROM payments pm JOIN orders o ON o.id = pm.order_id WHERE pm.status = 'succeeded' AND ${this.conds(f)} GROUP BY 1`,
        this.refundRows(tx, f, scope.timezone, f.from, f.to),
      ]);
      const keys = [...new Set([...paid.map((p) => p.key), ...refunds.map((r) => r.method)])];
      const total = paid.reduce((s, p) => s + n(p.amount), 0);
      rows = keys.map((k) => {
        const p = paid.find((x) => x.key === k);
        const ref = refunds.filter((r) => r.method === k).reduce((s, r) => s + r.amount, 0);
        return {
          key: k,
          label: METHOD_LABEL[k] ?? k,
          orders: p?.orders ?? 0,
          qty: null,
          gross: n(p?.amount),
          discounts: 0,
          sales: n(p?.amount),
          refunds: ref,
          netSales: n(p?.amount) - ref,
          cost: null,
          margin: null,
          share: total ? n(p?.amount) / total : null,
        };
      });
      rows.sort((a, b) => b.sales - a.sales);
      note = 'Uang diterima termasuk pajak dan service. Satu pesanan bisa dibayar dengan beberapa metode.';
    } else {
      const key: Record<string, Prisma.Sql> = {
        day: Prisma.sql`o.business_date::text`,
        week: Prisma.sql`date_trunc('week', o.business_date)::date::text`,
        month: Prisma.sql`to_char(o.business_date, 'YYYY-MM')`,
        hour: Prisma.sql`extract(hour FROM (o.created_at AT TIME ZONE ot.timezone))::int::text`,
        weekday: Prisma.sql`extract(dow FROM (o.created_at AT TIME ZONE ot.timezone))::int::text`,
        outlet: Prisma.sql`o.outlet_id::text`,
        employee: Prisma.sql`coalesce(o.created_by::text, 'none')`,
        channel: Prisma.sql`o.channel::text`,
        type: Prisma.sql`o.type::text`,
        segment: Prisma.sql`CASE WHEN o.customer_id IS NULL THEN 'guest' ELSE coalesce('tier:' || cs.tier_id::text, 'member') END`,
      };
      const res = await tx.$queryRaw<
        { key: string; orders: number; gross: bigint; discounts: bigint; net: bigint }[]
      >`
        SELECT ${key[by]!} AS key, count(*)::int AS orders, sum(o.gross)::bigint AS gross,
               sum(o.item_discount + o.promo_discount + o.order_discount)::bigint AS discounts, sum(o.net)::bigint AS net
        FROM orders o JOIN outlets ot ON ot.id = o.outlet_id LEFT JOIN customers cs ON cs.id = o.customer_id
        WHERE ${this.conds(f)} GROUP BY 1`;
      // refunds on the same key: by refund day for time buckets, by the order's attribute otherwise
      const refunds =
        by === 'hour' || by === 'weekday' ? null : await this.refundRows(tx, f, scope.timezone, f.from, f.to);
      const refundKey = (r: NonNullable<typeof refunds>[number]) =>
        ({
          day: r.day,
          week: mondayOf(r.day),
          month: r.day.slice(0, 7),
          outlet: r.outlet_id,
          employee: r.created_by ?? 'none',
          channel: r.channel,
          type: r.type,
          segment: r.customer_id ? (r.tier_id ? `tier:${r.tier_id}` : 'member') : 'guest',
        })[by as 'day'];
      const labels = await this.labels(tx, by, [...res.map((r) => r.key), ...(refunds ?? []).map(refundKey)]);
      const keys = [...new Set([...res.map((r) => r.key), ...(refunds ?? []).map(refundKey)])];
      const total = res.reduce((s, r) => s + n(r.net), 0);
      rows = keys.map((k) => {
        const r = res.find((x) => x.key === k);
        const ref = refunds
          ? refunds.filter((x) => refundKey(x) === k).reduce((s, x) => s + x.split.net, 0)
          : null;
        return {
          key: k,
          label: labels.get(k) ?? k,
          orders: r?.orders ?? 0,
          qty: null,
          gross: n(r?.gross),
          discounts: n(r?.discounts),
          sales: n(r?.net),
          refunds: ref,
          netSales: ref === null ? null : n(r?.net) - ref,
          cost: null,
          margin: null,
          share: total ? n(r?.net) / total : null,
        };
      });
      const time = ['day', 'week', 'month', 'hour', 'weekday'].includes(by);
      rows.sort(
        time
          ? (a, b) =>
              by === 'hour' || by === 'weekday' ? Number(a.key) - Number(b.key) : a.key.localeCompare(b.key)
          : (a, b) => b.sales - a.sales,
      );
      if (by === 'hour' || by === 'weekday')
        note = 'Jam dan hari menurut jam lokal outlet saat pesanan dibuat. Refund tidak dibagi per jam.';
      if (by === 'employee')
        note = 'Kasir yang membuat pesanan; pesanan QR tanpa kasir tercatat sebagai Self-order.';
    }
    const sum = (k: keyof BreakdownRow) =>
      rows.some((r) => r[k] !== null) ? rows.reduce((s, r) => s + ((r[k] as number | null) ?? 0), 0) : null;
    const totals: BreakdownRow = {
      key: 'total',
      label: 'Total',
      orders:
        by === 'product' || by === 'category' || by === 'payment'
          ? (await this.kpis(tx, f, scope.timezone)).orders
          : rows.reduce((s, r) => s + r.orders, 0),
      qty: sum('qty'),
      gross: rows.reduce((s, r) => s + r.gross, 0),
      discounts: rows.reduce((s, r) => s + r.discounts, 0),
      sales: rows.reduce((s, r) => s + r.sales, 0),
      refunds: sum('refunds'),
      netSales: sum('netSales'),
      cost:
        rows.every((r) => r.cost !== null) && rows.length
          ? rows.reduce((s, r) => s + (r.cost ?? 0), 0)
          : null,
      margin:
        rows.every((r) => r.margin !== null) && rows.length
          ? rows.reduce((s, r) => s + (r.margin ?? 0), 0)
          : null,
      share: rows.length ? 1 : null,
    };
    return { by, rows, totals, note };
  }

  /** Names for the keys of a breakdown. */
  async labels(tx: Tx, by: InsightDimension, keys: string[]): Promise<Map<string, string>> {
    const m = new Map<string, string>();
    const ids = [...new Set(keys.filter((k) => /^[0-9a-f-]{36}$/.test(k)))];
    if (by === 'outlet' && ids.length)
      for (const o of await tx.outlet.findMany({
        where: { id: { in: ids } },
        select: { id: true, name: true },
      }))
        m.set(o.id, o.name);
    if (by === 'employee') {
      if (ids.length)
        for (const u of await tx.$queryRaw<
          { id: string; name: string }[]
        >`SELECT id, name FROM users WHERE id = ANY(${ids}::uuid[])`)
          m.set(u.id, u.name);
      m.set('none', 'Self-order (tamu)');
    }
    if (by === 'segment') {
      m.set('guest', 'Bukan member');
      m.set('member', 'Member tanpa tier');
      const tiers = keys.filter((k) => k.startsWith('tier:')).map((k) => k.slice(5));
      if (tiers.length)
        for (const t of await tx.membershipTier.findMany({
          where: { id: { in: tiers } },
          select: { id: true, name: true },
        }))
          m.set(`tier:${t.id}`, `Member ${t.name}`);
    }
    if (by === 'channel') for (const [k, v] of Object.entries(CHANNEL_LABEL)) m.set(k, v);
    if (by === 'type') for (const [k, v] of Object.entries(TYPE_LABEL)) m.set(k, v);
    if (by === 'weekday') WEEKDAY.forEach((d, i) => m.set(String(i), d));
    if (by === 'hour')
      for (let h = 0; h < 24; h++)
        m.set(String(h), `${String(h).padStart(2, '0')}.00–${String(h).padStart(2, '0')}.59`);
    return m;
  }

  // ================================================================ menu

  async menu(tx: Tx, f: Filter) {
    const prev = previousPeriod(f.from, f.to);
    const [rows, before, products] = await Promise.all([
      this.items(tx, f, 'product'),
      this.items(tx, f, 'product', prev),
      tx.$queryRaw<
        {
          id: string;
          name: string;
          sku: string;
          base_price: bigint;
          category: string | null;
          status: string;
          has_recipe: boolean;
        }[]
      >`
        SELECT p.id, p.name, p.sku, p.base_price, c.name AS category, p.status::text AS status,
               EXISTS (SELECT 1 FROM recipe_versions rv WHERE rv.product_id = p.id) AS has_recipe
        FROM products p LEFT JOIN categories c ON c.id = p.category_id
        ${f.categoryId ? Prisma.sql`WHERE p.category_id = ${f.categoryId}::uuid` : Prisma.empty}`,
    ]);
    const me = menuEngineering(
      rows.map((r) => ({ id: r.key, qty: r.qty ?? 0, revenue: r.sales, cost: r.cost })),
    );
    const info = new Map(products.map((p) => [p.id, p]));
    const prevQty = new Map(before.map((r) => [r.key, r.qty ?? 0]));
    const items = rows.map((r) => {
      const e = me.rows.find((x) => x.id === r.key);
      const p = info.get(r.key);
      return {
        productId: r.key,
        name: r.label,
        sku: p?.sku ?? null,
        category: p?.category ?? null,
        price: p ? n(p.base_price) : null,
        hasRecipe: p?.has_recipe ?? false,
        qty: r.qty ?? 0,
        prevQty: prevQty.get(r.key) ?? 0,
        qtyChange: pctChange(r.qty ?? 0, prevQty.get(r.key) ?? 0),
        orders: r.orders,
        gross: r.gross,
        discounts: r.discounts,
        sales: r.sales,
        cost: r.cost,
        costCoverage: r.costCoverage ?? null,
        margin: r.margin,
        marginPct: e?.marginPct ?? null,
        unitMargin: e?.unitMargin ?? null,
        share: e?.share ?? 0,
        class: e?.class ?? null,
        classLabel: e?.class ? MENU_CLASS_LABEL[e.class] : null,
        advice: e?.class ? MENU_CLASS_ADVICE[e.class] : null,
      };
    });
    const sold = new Set(items.map((i) => i.productId));
    const unsold = products
      .filter((p) => p.status === 'active' && !sold.has(p.id))
      .map((p) => ({ productId: p.id, name: p.name, category: p.category, price: n(p.base_price) }));
    return {
      period: { from: f.from, to: f.to },
      previous: prev,
      popularityThreshold: me.popularityThreshold,
      marginThreshold: me.marginThreshold,
      items,
      unsold,
      counts: {
        star: items.filter((i) => i.class === 'star').length,
        plowhorse: items.filter((i) => i.class === 'plowhorse').length,
        puzzle: items.filter((i) => i.class === 'puzzle').length,
        dog: items.filter((i) => i.class === 'dog').length,
        noCost: items.filter((i) => i.class === null).length,
      },
      totals: {
        qty: items.reduce((s, i) => s + i.qty, 0),
        sales: items.reduce((s, i) => s + i.sales, 0),
        cost: items.every((i) => i.cost !== null) ? items.reduce((s, i) => s + (i.cost ?? 0), 0) : null,
        margin: items.every((i) => i.margin !== null) ? items.reduce((s, i) => s + (i.margin ?? 0), 0) : null,
      },
    };
  }

  // ================================================================ outlets

  async outlets(tx: Tx, scope: Scope, f: Filter) {
    const outlets = await tx.outlet.findMany({
      where: { status: 'active', ...(f.outletIds ? { id: { in: f.outletIds } } : {}) },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });
    const prev = previousPeriod(f.from, f.to);
    const rows = await Promise.all(
      outlets.map(async (o) => {
        const g = { ...f, outletIds: [o.id] };
        const [k, kp, j, h, rating] = await Promise.all([
          this.kpis(tx, g, scope.timezone),
          this.kpis(tx, g, scope.timezone, prev),
          this.plain(f) ? this.journal(tx, g) : Promise.resolve(null),
          this.hours(tx, g),
          tx.$queryRaw<{ avg: number | null; count: number }[]>`
            SELECT avg(pr.rating)::float AS avg, count(*)::int AS count FROM product_reviews pr JOIN order_items i ON i.id = pr.order_item_id JOIN orders o ON o.id = i.order_id
            WHERE o.outlet_id = ${o.id}::uuid AND pr.hidden_at IS NULL AND o.business_date BETWEEN ${f.from}::date AND ${f.to}::date`,
        ]);
        const byHour = new Map<number, number>();
        for (const x of h) byHour.set(x.hour, (byHour.get(x.hour) ?? 0) + x.orders);
        const peak = [...byHour.entries()].sort((a, b) => b[1] - a[1])[0];
        return {
          outletId: o.id,
          name: o.name,
          kpis: k,
          change: {
            netSales: pctChange(k.netSales, kp.netSales),
            orders: pctChange(k.orders, kp.orders),
            aov: pctChange(k.aov, kp.aov),
          },
          grossProfit: j?.grossProfit ?? null,
          foodCostPct: j?.foodCostPct ?? null,
          peakHour: peak ? peak[0] : null,
          rating: rating[0]?.count ? Math.round(rating[0].avg! * 10) / 10 : null,
          ratingCount: rating[0]?.count ?? 0,
        };
      }),
    );
    const total = rows.reduce((s, r) => s + r.kpis.netSales, 0);
    return {
      period: { from: f.from, to: f.to },
      previous: prev,
      rows: rows.map((r) => ({ ...r, share: total ? r.kpis.netSales / total : null })),
      total,
    };
  }

  // ================================================================ promotions

  async promotions(tx: Tx, f: Filter) {
    const [rows, split] = await Promise.all([
      tx.$queryRaw<
        {
          key: string;
          source: string;
          name: string;
          kind: string | null;
          vouchers: number;
          orders: number;
          discount: bigint;
          gross: bigint;
          sales: bigint;
        }[]
      >`
        WITH used AS (
          SELECT op.order_id, coalesce(op.promotion_id, op.reward_id)::text AS key, op.source, max(op.name) AS name,
                 count(op.voucher_id)::int AS vouchers, sum(op.amount)::bigint AS discount
          FROM order_promotions op GROUP BY 1, 2, 3)
        SELECT u.key, u.source, max(u.name) AS name, max(pr.kind::text) AS kind, sum(u.vouchers)::int AS vouchers, count(*)::int AS orders,
               sum(u.discount)::bigint AS discount, sum(o.gross)::bigint AS gross, sum(o.net)::bigint AS sales
        FROM used u JOIN orders o ON o.id = u.order_id LEFT JOIN promotions pr ON pr.id::text = u.key
        WHERE ${this.conds(f)} GROUP BY u.key, u.source ORDER BY sum(u.discount) DESC`,
      tx.$queryRaw<{ with_promo: boolean; orders: number; gross: bigint; discounts: bigint; net: bigint }[]>`
        SELECT EXISTS (SELECT 1 FROM order_promotions op WHERE op.order_id = o.id) AS with_promo, count(*)::int AS orders,
               sum(o.gross)::bigint AS gross, sum(o.item_discount + o.promo_discount + o.order_discount)::bigint AS discounts, sum(o.net)::bigint AS net
        FROM orders o WHERE ${this.conds(f)} GROUP BY 1`,
    ]);
    const part = (w: boolean) => {
      const r = split.find((x) => x.with_promo === w);
      return {
        orders: r?.orders ?? 0,
        gross: n(r?.gross),
        discounts: n(r?.discounts),
        sales: n(r?.net),
        aov: r?.orders ? Math.round(n(r.net) / r.orders) : 0,
        grossAov: r?.orders ? Math.round(n(r.gross) / r.orders) : 0,
      };
    };
    const withPromo = part(true);
    const without = part(false);
    return {
      period: { from: f.from, to: f.to },
      rows: rows.map((r) => ({
        key: r.key,
        source: r.source as 'promotion' | 'reward',
        name: r.name,
        kind: r.kind,
        vouchers: r.vouchers,
        orders: r.orders,
        discount: n(r.discount),
        gross: n(r.gross),
        sales: n(r.sales),
        aov: r.orders ? Math.round(n(r.sales) / r.orders) : 0,
        discountRate: pct(n(r.discount), n(r.gross)),
      })),
      withPromo,
      without,
      promoShare: pct(withPromo.orders, withPromo.orders + without.orders),
      totalDiscount: rows.reduce((s, r) => s + n(r.discount), 0),
    };
  }

  // ================================================================ customers

  async customers(tx: Tx, f: Filter, opts: { names: boolean }) {
    const prev = previousPeriod(f.from, f.to);
    const scopeSql = f.outletIds ? Prisma.sql`AND o.outlet_id = ANY(${f.outletIds}::uuid[])` : Prisma.empty;
    const [per, firsts, prevActive, guests, top] = await Promise.all([
      tx.$queryRaw<{ customer_id: string; orders: number; net: bigint }[]>`
        SELECT o.customer_id, count(*)::int AS orders, sum(o.net)::bigint AS net FROM orders o
        WHERE ${this.conds(f)} AND o.customer_id IS NOT NULL GROUP BY 1`,
      tx.$queryRaw<{ customer_id: string; first: Date }[]>`
        SELECT o.customer_id, min(o.business_date) AS first FROM orders o WHERE ${PAID} AND o.customer_id IS NOT NULL ${scopeSql} GROUP BY 1`,
      tx.$queryRaw<{ customer_id: string }[]>`
        SELECT DISTINCT o.customer_id FROM orders o WHERE ${this.conds({ ...f, ...prev })} AND o.customer_id IS NOT NULL`,
      tx.$queryRaw<{ orders: number; net: bigint }[]>`
        SELECT count(*)::int AS orders, coalesce(sum(o.net), 0)::bigint AS net FROM orders o WHERE ${this.conds(f)} AND o.customer_id IS NULL`,
      tx.$queryRaw<
        {
          id: string;
          name: string | null;
          phone: string | null;
          tier: string | null;
          orders: number;
          net: bigint;
        }[]
      >`
        SELECT c.id, c.name, c.phone, t.name AS tier, count(*)::int AS orders, sum(o.net)::bigint AS net
        FROM orders o JOIN customers c ON c.id = o.customer_id LEFT JOIN membership_tiers t ON t.id = c.tier_id
        WHERE ${this.conds(f)} GROUP BY c.id, c.name, c.phone, t.name ORDER BY sum(o.net) DESC LIMIT 10`,
    ]);
    const first = new Map(firsts.map((x) => [x.customer_id, ymd(x.first)]));
    const active = per.length;
    const fresh = per.filter((p) => (first.get(p.customer_id) ?? '') >= f.from).length;
    const prevSet = new Set(prevActive.map((p) => p.customer_id));
    const kept = per.filter((p) => prevSet.has(p.customer_id)).length;
    const memberOrders = per.reduce((s, p) => s + p.orders, 0);
    const memberSales = per.reduce((s, p) => s + n(p.net), 0);
    const guest = guests[0]!;
    const bands: [string, (o: number) => boolean][] = [
      ['1 kali', (o) => o === 1],
      ['2–3 kali', (o) => o >= 2 && o <= 3],
      ['4–9 kali', (o) => o >= 4 && o <= 9],
      ['10 kali atau lebih', (o) => o >= 10],
    ];
    return {
      period: { from: f.from, to: f.to },
      previous: prev,
      active,
      newMembers: fresh,
      returning: active - fresh,
      retention: { previousActive: prevSet.size, kept, rate: pct(kept, prevSet.size) },
      repeatRate: pct(per.filter((p) => p.orders >= 2).length, active),
      memberOrders,
      memberSales,
      memberShare: pct(memberSales, memberSales + n(guest.net)),
      memberAov: memberOrders ? Math.round(memberSales / memberOrders) : 0,
      guestOrders: guest.orders,
      guestAov: guest.orders ? Math.round(n(guest.net) / guest.orders) : 0,
      frequency: bands.map(([label, test]) => ({ label, members: per.filter((p) => test(p.orders)).length })),
      top: top.map((t) => ({
        customerId: t.id,
        name: opts.names ? (t.name ?? 'Data dihapus') : maskName(t.name),
        phone: t.phone ? maskPhoneLocal(t.phone) : null,
        tier: t.tier,
        orders: t.orders,
        sales: n(t.net),
      })),
    };
  }

  // ================================================================ forecast

  async forecast(tx: Tx, scope: Scope, outletIds: string[] | null, horizon: number) {
    const today = localDate(new Date(), scope.timezone);
    const yesterday = addDays(today, -1);
    const from = addDays(yesterday, -83);
    const f: Filter = { from, to: today, outletIds };
    const rows = await tx.$queryRaw<{ d: Date; orders: number; net: bigint }[]>`
      SELECT o.business_date AS d, count(*)::int AS orders, coalesce(sum(o.net), 0)::bigint AS net FROM orders o WHERE ${this.conds(f)} GROUP BY 1`;
    const firstSale = await tx.$queryRaw<{ d: Date | null }[]>`
      SELECT min(o.business_date) AS d FROM orders o WHERE ${PAID} ${outletIds ? Prisma.sql`AND o.outlet_id = ANY(${outletIds}::uuid[])` : Prisma.empty}`;
    const start = firstSale[0]?.d ? (ymd(firstSale[0].d) > from ? ymd(firstSale[0].d) : from) : yesterday;
    const histSales: { date: string; value: number }[] = [];
    const histOrders: { date: string; value: number }[] = [];
    for (let d = start; d <= yesterday; d = addDays(d, 1)) {
      const r = rows.find((x) => ymd(x.d) === d);
      histSales.push({ date: d, value: n(r?.net) });
      histOrders.push({ date: d, value: r?.orders ?? 0 });
    }
    const sales = forecast(histSales, yesterday, horizon);
    const orders = forecast(histOrders, yesterday, horizon);
    const todayRow = rows.find((x) => ymd(x.d) === today);
    const assumptions: string[] = [
      `Setiap hari diperkirakan dari rata-rata hari yang sama (mis. semua Sabtu) dalam ${sales.weeks || 4} minggu terakhir.`,
      sales.trendRaw === null
        ? 'Tren belum dipakai: butuh 8 minggu data penjualan.'
        : `Tren: 28 hari terakhir ${fmtPct((sales.trendRaw - 1) * 100)} dibanding 28 hari sebelumnya; yang dipakai ${fmtPct((sales.trend - 1) * 100)} (dibatasi ±20%).`,
      'Rentang = hari terendah sampai tertinggi dari minggu-minggu itu, dikali tren.',
      sales.backtestError === null
        ? 'Uji ketepatan belum bisa: butuh 4 minggu data.'
        : `Diuji ke 14 hari terakhir dengan data sebelum itu: rata-rata meleset ${sales.backtestError.toLocaleString('id-ID')}%.`,
      'Tidak memperhitungkan libur nasional, Ramadan, cuaca, acara, promo baru, atau perubahan harga.',
      'Angka = penjualan setelah diskon, sebelum refund, pajak, dan service.',
    ];
    return {
      today,
      historyFrom: start,
      history: histSales.map((h, i) => ({ date: h.date, sales: h.value, orders: histOrders[i]!.value })),
      todaySoFar: { sales: n(todayRow?.net), orders: todayRow?.orders ?? 0 },
      days: sales.days.map((d, i) => ({ ...d, orders: orders.days[i]!.value })),
      totals: {
        sales: sales.days.reduce((s, d) => s + d.value, 0),
        orders: orders.days.reduce((s, d) => s + d.value, 0),
      },
      method: {
        weeks: sales.weeks,
        trend: sales.trend,
        trendRaw: sales.trendRaw,
        backtestError: sales.backtestError,
        historyDays: sales.historyDays,
        enough: sales.enough,
      },
      assumptions,
    };
  }

  // ================================================================ highlights (rule based, no AI)

  private async highlights(
    tx: Tx,
    scope: Scope,
    f: Filter,
    x: {
      cur: Kpis;
      before: Kpis;
      journal: Awaited<ReturnType<InsightService['journal']>>;
      journalPrev: Awaited<ReturnType<InsightService['journal']>>;
      hours: Awaited<ReturnType<InsightService['hours']>>;
      sold: BreakdownRow[];
      notSold: number;
      plain: boolean;
      costGap: { products: number; names: string[]; sales: number; share: number | null } | null;
    },
  ) {
    const out: { kind: 'up' | 'down' | 'info' | 'warn'; title: string; body: string; href?: string }[] = [];
    const rp = (v: number) => `Rp${Math.abs(v).toLocaleString('id-ID')}`;
    // Phase 8: offline cash sales the server flagged, whatever the period: someone has to look at them
    const outletIn = f.outletIds;
    const flagged = await tx.order.count({ where: { syncReviewedAt: null, NOT: { syncFlags: { isEmpty: true } }, ...(outletIn ? { outletId: { in: outletIn } } : {}) } });
    if (flagged)
      out.push({
        kind: 'warn',
        title: `${flagged} transaksi offline perlu ditinjau`,
        body: 'Kasir mencatatnya saat koneksi putus dan server menemukan perbedaan (harga, stok, promo, izin atau waktu). Penjualan sudah masuk laporan; tinjau dan beri catatan di Pesanan.',
        href: '/app/orders?offline=flagged',
      });
    const ch = pctChange(x.cur.netSales, x.before.netSales);
    if (ch !== null && Math.abs(ch) >= 5)
      out.push({
        kind: ch > 0 ? 'up' : 'down',
        title: `Penjualan bersih ${ch > 0 ? 'naik' : 'turun'} ${Math.abs(ch).toLocaleString('id-ID')}%`,
        body: `${rp(x.cur.netSales)} dibanding ${rp(x.before.netSales)} pada periode sebelumnya. Pesanan ${x.cur.orders.toLocaleString('id-ID')} (${fmtPct(pctChange(x.cur.orders, x.before.orders) ?? 0)}), rata-rata ${rp(x.cur.aov)} (${fmtPct(pctChange(x.cur.aov, x.before.aov) ?? 0)}).`,
      });
    // busiest hour and weekday by orders, like the heatmap; the weekday only once orders came on three or more weekdays
    if (x.hours.length) {
      const byDay = new Map<number, number>();
      for (const h of x.hours) byDay.set(h.weekday, (byDay.get(h.weekday) ?? 0) + h.orders);
      const [day] = [...byDay.entries()].sort((a, b) => b[1] - a[1])[0]!;
      const byHour = new Map<number, number>();
      for (const h of x.hours) byHour.set(h.hour, (byHour.get(h.hour) ?? 0) + h.orders);
      const [hour, orders] = [...byHour.entries()].sort((a, b) => b[1] - a[1])[0]!;
      const slot = `${String(hour).padStart(2, '0')}.00–${String(hour + 1).padStart(2, '0')}.00`;
      const weekdays = daysBetween(f.from, f.to) >= 6 && byDay.size >= 3;
      out.push({
        kind: 'info',
        title: weekdays ? `${WEEKDAY[day]} adalah hari tersibuk` : `Paling ramai jam ${slot}`,
        body: `${weekdays ? `Jam paling ramai ${slot} dengan` : 'Jam itu mencatat'} ${orders.toLocaleString('id-ID')} pesanan di periode ini. Siapkan staf dan stok sebelum jam itu.`,
        href: '/app/insight/hours',
      });
    }
    // food cost moved, with the ingredients whose purchase price rose most
    if (x.plain && x.journal.foodCostPct !== null && x.journalPrev.foodCostPct !== null) {
      const diff = Math.round((x.journal.foodCostPct - x.journalPrev.foodCostPct) * 10) / 10;
      if (Math.abs(diff) >= 1) {
        const rises = await tx.$queryRaw<{ name: string; before: number; after: number; products: number }[]>`
          WITH ranked AS (
            SELECT gl.item_id, gl.unit_cost::float AS cost, (gr.created_at AT TIME ZONE ${scope.timezone})::date AS day,
                   row_number() OVER (PARTITION BY gl.item_id ORDER BY gr.created_at DESC) AS rn
            FROM goods_receipt_lines gl JOIN goods_receipts gr ON gr.id = gl.receipt_id
            WHERE (gr.created_at AT TIME ZONE ${scope.timezone})::date <= ${f.to}::date AND gl.unit_cost > 0)
          SELECT it.name, b.cost AS before, a.cost AS after,
                 (SELECT count(DISTINCT rv.product_id)::int FROM recipe_lines rl JOIN recipe_versions rv ON rv.id = rl.version_id
                   WHERE rl.item_id = it.id AND rv.product_id IS NOT NULL) AS products
          FROM ranked a JOIN ranked b ON b.item_id = a.item_id AND b.rn = 2 JOIN inventory_items it ON it.id = a.item_id
          WHERE a.rn = 1 AND a.day >= ${f.from}::date AND a.cost > b.cost * 1.03
          ORDER BY (a.cost - b.cost) / b.cost DESC LIMIT 2`;
        const cause = rises.length
          ? ` Harga beli naik: ${rises.map((r) => `${r.name} ${fmtPct(((r.after - r.before) / r.before) * 100)}${r.products ? ` (${r.products} menu)` : ''}`).join(', ')}.`
          : '';
        out.push({
          kind: diff > 0 ? 'warn' : 'up',
          title: `Food cost ${diff > 0 ? 'naik' : 'turun'} ${Math.abs(diff).toLocaleString('id-ID')} poin`,
          body: `${x.journal.foodCostPct.toLocaleString('id-ID')}% dari penjualan bersih, sebelumnya ${x.journalPrev.foodCostPct.toLocaleString('id-ID')}%.${cause}`,
          href: '/app/recipes',
        });
      }
    }
    // sold without a recipe or purchase cost
    if (x.plain && x.costGap)
      out.push({
        kind: 'warn',
        title: `HPP belum lengkap: ${x.costGap.products} menu tanpa resep`,
        body: `${x.costGap.names.join(', ')}${x.costGap.products > x.costGap.names.length ? ', dan lainnya' : ''} terjual ${rp(x.costGap.sales)}${x.costGap.share !== null ? ` (${x.costGap.share.toLocaleString('id-ID')}% dari penjualan)` : ''} tanpa HPP, jadi food cost dan laba kotor terlihat lebih baik dari sebenarnya. Tambahkan resepnya.`,
        href: '/app/recipes',
      });
    // refunds high
    if (x.cur.refundRate !== null && x.cur.refundRate >= 3)
      out.push({
        kind: 'warn',
        title: `Refund ${x.cur.refundRate.toLocaleString('id-ID')}% dari penjualan`,
        body: `${x.cur.refundOrders} pesanan direfund senilai ${rp(x.cur.refunds)}. Cek alasannya di Pesanan.`,
        href: '/app/orders',
      });
    // the best seller
    const best = [...x.sold].sort((a, b) => b.sales - a.sales)[0];
    if (best && x.cur.sales > 0)
      out.push({
        kind: 'info',
        title: `${best.label} paling laku`,
        body: `${(best.qty ?? 0).toLocaleString('id-ID')} porsi, ${rp(best.sales)} atau ${Math.round((best.sales / x.cur.sales) * 100)}% dari penjualan menu.`,
        href: '/app/insight/menu',
      });
    if (x.notSold > 0)
      out.push({
        kind: 'info',
        title: `${x.notSold} menu aktif tidak terjual`,
        body: 'Tidak ada yang memesan di periode ini. Tinjau di Analitik › Menu.',
        href: '/app/insight/menu',
      });
    // stock that needs action today
    const locs = f.outletIds
      ? Prisma.sql`AND location_id IN (SELECT id FROM stock_locations WHERE outlet_id = ANY(${f.outletIds}::uuid[]))`
      : Prisma.empty;
    const low = await tx.$queryRaw<{ low: number; expiring: number }[]>`
      SELECT (SELECT count(*)::int FROM reorder_rules rr JOIN stock_balances sb ON sb.location_id = rr.location_id AND sb.item_id = rr.item_id
              WHERE sb.qty <= rr.reorder_point ${f.outletIds ? Prisma.sql`AND rr.location_id IN (SELECT id FROM stock_locations WHERE outlet_id = ANY(${f.outletIds}::uuid[]))` : Prisma.empty}) AS low,
             (SELECT count(*)::int FROM stock_batches WHERE qty_remaining > 0 AND expires_on IS NOT NULL
              AND expires_on <= (now() AT TIME ZONE ${scope.timezone})::date + 3 ${locs}) AS expiring`;
    if (low[0] && (low[0].low || low[0].expiring))
      out.push({
        kind: 'warn',
        title: [
          low[0].low ? `${low[0].low} bahan di bawah batas` : '',
          low[0].expiring ? `${low[0].expiring} batch hampir kedaluwarsa` : '',
        ]
          .filter(Boolean)
          .join(' · '),
        body: 'Stok saat ini, bukan periode laporan. Buat PO dari saran restock atau pakai bahan yang hampir kedaluwarsa lebih dulu.',
        href: '/app/stock',
      });
    return out.slice(0, 6);
  }
}

export function ymd(d: Date | string): string {
  return typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10);
}
export function mondayOf(d: string): string {
  const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
  return addDays(d, -((dow + 6) % 7));
}
const fmtPct = (v: number) =>
  `${v >= 0 ? '+' : '−'}${Math.abs(Math.round(v * 10) / 10).toLocaleString('id-ID')}%`;
const maskName = (s: string | null) =>
  s
    ? s
        .split(/\s+/)
        .map((w) => `${w[0]}${'•'.repeat(Math.max(1, Math.min(4, w.length - 1)))}`)
        .join(' ')
    : 'Data dihapus';
const maskPhoneLocal = (p: string) => {
  const local = p.startsWith('+62') ? `0${p.slice(3)}` : p;
  return `${local.slice(0, 4)}••••${local.slice(-3)}`;
};
