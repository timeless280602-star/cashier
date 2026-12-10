import { Controller, Get, Logger, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  insightBreakdownSchema,
  insightExportSchema,
  insightFilterSchema,
  insightForecastSchema,
  type InsightExportQuery,
  type InsightFilter,
} from '@tenant-os/contracts';
import { Prisma, type Tx } from '@tenant-os/db';
import { localDate } from '@tenant-os/domain';
import type { Request, Response } from 'express';
import { z } from 'zod';
import {
  clientIp,
  outletScope,
  RequirePermissions,
  TenantAuthParam,
  TenantRequired,
  type TenantAuth,
} from '../../common/auth-context';
import { badRequest, forbidden } from '../../common/errors';
import { ZQuery } from '../../common/zod';
import { DbService } from '../../infra/db.service';
import { AuditService } from '../audit/audit.service';
import { FinancePoster } from '../finance/journal.service';
import { ReportsService } from '../finance/reports.service';
import { render, type Column, type ExportDoc, type Sheet } from './export';
import {
  CHANNEL_LABEL,
  DIMENSION_LABEL,
  InsightService,
  METHOD_LABEL,
  TYPE_LABEL,
  WEEKDAY,
  type Filter,
  type Scope,
} from './insight.service';

const ctx = (a: TenantAuth) => ({ tenantId: a.tenant.id, userId: a.user.id });

@ApiTags('insight')
@Controller('insight')
export class InsightController {
  private readonly log = new Logger(InsightController.name);
  constructor(
    private readonly db: DbService,
    private readonly insight: InsightService,
    private readonly poster: FinancePoster,
    private readonly reports: ReportsService,
    private readonly audit: AuditService,
  ) {}

  /** Post what is waiting first, so journal-based figures include today's sales. */
  private async fresh(auth: TenantAuth) {
    try {
      await this.poster.drain(auth.tenant.id);
    } catch (e) {
      this.log.warn(`drain before insight failed: ${e instanceof Error ? e.message : e}`);
    }
  }

  private async scope(tx: Tx, auth: TenantAuth): Promise<Scope> {
    const t = await tx.tenant.findUnique({ where: { id: auth.tenant.id }, select: { timezone: true } });
    return { tenantId: auth.tenant.id, outlets: outletScope(auth), timezone: t?.timezone ?? 'Asia/Jakarta' };
  }

  @Get('options')
  @TenantRequired()
  @RequirePermissions('insight.read')
  options(@TenantAuthParam() auth: TenantAuth) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const s = await this.scope(tx, auth);
      const [outlets, tiers, categories, employees] = await Promise.all([
        tx.outlet.findMany({
          where: { status: 'active', ...(s.outlets ? { id: { in: s.outlets } } : {}) },
          select: { id: true, name: true },
          orderBy: { name: 'asc' },
        }),
        tx.membershipTier.findMany({
          where: { status: 'active' },
          select: { id: true, name: true },
          orderBy: { minSpend: 'asc' },
        }),
        tx.category.findMany({
          where: { status: 'active' },
          select: { id: true, name: true },
          orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        }),
        tx.$queryRaw<{ id: string; name: string }[]>`
          SELECT u.id, u.name FROM users u WHERE u.id IN (SELECT DISTINCT created_by FROM orders WHERE created_by IS NOT NULL
            ${s.outlets ? Prisma.sql`AND outlet_id = ANY(${s.outlets}::uuid[])` : Prisma.empty}) ORDER BY u.name`,
      ]);
      return {
        today: localDate(new Date(), s.timezone),
        timezone: s.timezone,
        outlets,
        tiers,
        categories,
        employees,
        allOutlets: s.outlets === null,
      };
    });
  }

  @Get('overview')
  @TenantRequired()
  @RequirePermissions('insight.read')
  async overview(@TenantAuthParam() auth: TenantAuth, @ZQuery(insightFilterSchema) q: InsightFilter) {
    await this.fresh(auth);
    return this.db.tenant(ctx(auth), async (tx) => {
      const s = await this.scope(tx, auth);
      const posting = await this.poster.status(tx);
      const status = { pending: Number(posting.pending), failing: Number(posting.failing) };
      return { ...(await this.insight.overview(tx, s, this.insight.filter(s, q), status)), posting: status };
    });
  }

  @Get('breakdown')
  @TenantRequired()
  @RequirePermissions('insight.read')
  breakdown(
    @TenantAuthParam() auth: TenantAuth,
    @ZQuery(insightBreakdownSchema) q: z.infer<typeof insightBreakdownSchema>,
  ) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const s = await this.scope(tx, auth);
      return this.insight.breakdown(tx, s, this.insight.filter(s, q), q.by);
    });
  }

  @Get('hours')
  @TenantRequired()
  @RequirePermissions('insight.read')
  hours(@TenantAuthParam() auth: TenantAuth, @ZQuery(insightFilterSchema) q: InsightFilter) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const s = await this.scope(tx, auth);
      const f = this.insight.filter(s, q);
      const [cells, byHour, byWeekday] = await Promise.all([
        this.insight.hours(tx, f),
        this.insight.breakdown(tx, s, f, 'hour'),
        this.insight.breakdown(tx, s, f, 'weekday'),
      ]);
      return { cells, byHour: byHour.rows, byWeekday: byWeekday.rows };
    });
  }

  @Get('menu')
  @TenantRequired()
  @RequirePermissions('insight.read')
  menu(@TenantAuthParam() auth: TenantAuth, @ZQuery(insightFilterSchema) q: InsightFilter) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const s = await this.scope(tx, auth);
      return this.insight.menu(tx, this.insight.filter(s, q));
    });
  }

  @Get('outlets')
  @TenantRequired()
  @RequirePermissions('insight.read')
  async outlets(@TenantAuthParam() auth: TenantAuth, @ZQuery(insightFilterSchema) q: InsightFilter) {
    await this.fresh(auth);
    return this.db.tenant(ctx(auth), async (tx) => {
      const s = await this.scope(tx, auth);
      return this.insight.outlets(tx, s, this.insight.filter(s, q));
    });
  }

  @Get('promotions')
  @TenantRequired()
  @RequirePermissions('insight.read')
  promotions(@TenantAuthParam() auth: TenantAuth, @ZQuery(insightFilterSchema) q: InsightFilter) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const s = await this.scope(tx, auth);
      return this.insight.promotions(tx, this.insight.filter(s, q));
    });
  }

  @Get('customers')
  @TenantRequired()
  @RequirePermissions('insight.read')
  customers(@TenantAuthParam() auth: TenantAuth, @ZQuery(insightFilterSchema) q: InsightFilter) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const s = await this.scope(tx, auth);
      return this.insight.customers(tx, this.insight.filter(s, q), {
        names: auth.tenant.permissions.includes('customers.read'),
      });
    });
  }

  @Get('forecast')
  @TenantRequired()
  @RequirePermissions('insight.read')
  forecast(
    @TenantAuthParam() auth: TenantAuth,
    @ZQuery(insightForecastSchema) q: z.infer<typeof insightForecastSchema>,
  ) {
    return this.db.tenant(ctx(auth), async (tx) => {
      const s = await this.scope(tx, auth);
      const today = localDate(new Date(), s.timezone);
      const f = this.insight.filter(s, { from: today, to: today, outletId: q.outletId });
      return this.insight.forecast(tx, s, f.outletIds, q.horizon);
    });
  }

  // ================================================================ export

  @Get('export')
  @TenantRequired()
  @RequirePermissions('data.export')
  async export(
    @TenantAuthParam() auth: TenantAuth,
    @ZQuery(insightExportSchema) q: InsightExportQuery,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const finance = q.report === 'profit-loss' || q.report === 'balance-sheet' || q.report === 'cash-flow';
    if (!auth.tenant.permissions.includes(finance ? 'finance.read' : 'insight.read')) throw forbidden();
    if (q.report !== 'forecast' && q.report !== 'balance-sheet' && (!q.from || !q.to))
      throw badRequest('VALIDATION', 'Isi periode laporan');
    if (q.report === 'breakdown' && !q.by) throw badRequest('VALIDATION', 'Pilih rincian');
    await this.fresh(auth);
    const doc = await this.db.tenant(ctx(auth), async (tx) => {
      const s = await this.scope(tx, auth);
      const today = localDate(new Date(), s.timezone);
      const range = { from: q.from ?? today, to: q.to ?? today };
      const f = this.insight.filter(s, {
        ...range,
        outletId: q.outletId,
        channel: q.channel,
        type: q.type,
        employeeId: q.employeeId,
        method: q.method,
        segment: q.segment,
        categoryId: q.categoryId,
      });
      if (finance && f.outletIds && !q.outletId && s.outlets)
        throw forbidden('Pilih outlet Anda untuk laporan keuangan');
      const tenant = await tx.tenant.findUniqueOrThrow({
        where: { id: auth.tenant.id },
        select: { name: true },
      });
      const subtitle = await this.describe(tx, q, f, finance);
      const d = await this.build(tx, s, q, f, subtitle);
      const out: ExportDoc = {
        ...d,
        business: tenant.name,
        subtitle,
        generatedAt: new Date(),
        generatedBy: auth.user.name,
        timezone: s.timezone,
      };
      await this.audit.log(tx, {
        tenantId: auth.tenant.id,
        actorUserId: auth.user.id,
        action: 'report.exported',
        entityType: 'report',
        entityId: null,
        data: {
          report: q.report,
          format: q.format,
          filters: subtitle,
          rows: out.sheets.reduce((x, sh) => x + sh.rows.length, 0),
        },
        ip: clientIp(req),
      });
      return out;
    });
    const file = await render(doc, q.format);
    res.setHeader('Content-Type', file.contentType);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${file.filename}"; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
    );
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(file.body);
  }

  /** The filters in words: printed on the file, so a printout always says what it covers. */
  private async describe(tx: Tx, q: InsightExportQuery, f: Filter, finance: boolean) {
    const parts: string[] = [];
    if (q.report === 'balance-sheet') parts.push(`Per ${fmtDay(q.asOf ?? q.to ?? f.to)}`);
    else if (q.report === 'forecast') parts.push(`Prakiraan ${q.horizon ?? 14} hari mulai ${fmtDay(f.to)}`);
    else parts.push(`Periode ${fmtRange(f.from, f.to)}`);
    if (q.outletId) {
      const o = await tx.outlet.findUnique({ where: { id: q.outletId }, select: { name: true } });
      parts.push(`Outlet ${o?.name ?? '?'}`);
    } else parts.push(f.outletIds ? `Outlet yang Anda pegang (${f.outletIds.length})` : 'Semua outlet');
    if (!finance && q.report !== 'forecast') {
      if (q.channel) parts.push(`Kanal ${CHANNEL_LABEL[q.channel]}`);
      if (q.type) parts.push(TYPE_LABEL[q.type]!);
      if (q.method) parts.push(`Dibayar ${METHOD_LABEL[q.method]}`);
      if (q.employeeId) {
        const u = await tx.$queryRaw<
          { name: string }[]
        >`SELECT name FROM users WHERE id = ${q.employeeId}::uuid`;
        parts.push(`Kasir ${u[0]?.name ?? '?'}`);
      }
      if (q.segment) {
        if (q.segment === 'member') parts.push('Member');
        else if (q.segment === 'guest') parts.push('Bukan member');
        else {
          const t = await tx.membershipTier.findUnique({
            where: { id: q.segment.slice(5) },
            select: { name: true },
          });
          parts.push(`Member ${t?.name ?? '?'}`);
        }
      }
      if (q.categoryId) {
        const c = await tx.category.findUnique({ where: { id: q.categoryId }, select: { name: true } });
        parts.push(`Kategori ${c?.name ?? '?'}`);
      }
      if (q.report === 'breakdown' && q.by) parts.push(`Per ${DIMENSION_LABEL[q.by].toLowerCase()}`);
    }
    return parts.join(' · ');
  }

  private async build(
    tx: Tx,
    s: Scope,
    q: InsightExportQuery,
    f: Filter,
    subtitle: string,
  ): Promise<Pick<ExportDoc, 'filename' | 'title' | 'sheets'>> {
    const file = (name: string) =>
      `${name}_${q.report === 'balance-sheet' ? (q.asOf ?? f.to) : `${f.from}_${f.to}`}`;
    const C = (key: string, label: string, kind: Column['kind'], width?: number): Column => ({
      key,
      label,
      kind,
      width,
    });
    const breakdownSheet = (name: string, b: Awaited<ReturnType<InsightService['breakdown']>>): Sheet => {
      const item = b.by === 'product' || b.by === 'category';
      const pay = b.by === 'payment';
      const cols: Column[] = [
        C('label', DIMENSION_LABEL[b.by], b.by === 'day' || b.by === 'week' ? 'date' : 'text', 2),
        C('orders', 'Pesanan', 'int'),
      ];
      if (item) cols.push(C('qty', 'Porsi', 'int'));
      if (pay)
        cols.push(
          C('sales', 'Diterima', 'money'),
          C('refunds', 'Refund', 'money'),
          C('netSales', 'Bersih', 'money'),
        );
      else {
        cols.push(
          C('gross', 'Kotor', 'money'),
          C('discounts', 'Diskon', 'money'),
          C('sales', 'Penjualan', 'money'),
        );
        if (!item && b.rows.some((r) => r.refunds !== null))
          cols.push(C('refunds', 'Refund', 'money'), C('netSales', 'Bersih', 'money'));
        if (item) cols.push(C('cost', 'HPP', 'money'), C('margin', 'Laba kotor', 'money'));
      }
      cols.push(C('share', 'Porsi penjualan', 'pct'));
      const row = (r: (typeof b.rows)[number]) => ({
        ...r,
        label: b.by === 'day' || b.by === 'week' ? r.key : r.label,
        share: r.share === null ? null : Math.round(r.share * 1000) / 10,
      });
      return {
        name,
        columns: cols,
        rows: b.rows.map(row),
        totals: { ...row(b.totals), label: 'Total' },
        notes: b.note ? [b.note] : [],
      };
    };

    switch (q.report) {
      case 'overview': {
        const posting = await this.poster.status(tx);
        const o = await this.insight.overview(tx, s, f, {
          pending: Number(posting.pending),
          failing: Number(posting.failing),
        });
        const k = o.kpis;
        const p = o.previousKpis;
        const kpi: Sheet = {
          name: 'Ringkasan',
          columns: [
            C('label', 'Ukuran', 'text', 3),
            C('value', 'Periode ini', 'money'),
            C('prev', 'Periode sebelumnya', 'money'),
            C('change', 'Perubahan', 'pct'),
          ],
          rows: [
            { label: 'Penjualan kotor', value: k.gross, prev: p.gross, change: o.change.gross },
            {
              label: 'Diskon (item, promo, voucher, poin, pesanan)',
              value: k.discounts,
              prev: p.discounts,
              change: null,
            },
            {
              label: 'Refund (tanpa pajak & service)',
              value: k.refunds,
              prev: p.refunds,
              change: o.change.refunds,
            },
            { label: 'Penjualan bersih', value: k.netSales, prev: p.netSales, change: o.change.netSales },
            { label: 'Rata-rata per pesanan', value: k.aov, prev: p.aov, change: o.change.aov },
            ...(o.finance
              ? [
                  {
                    label: 'Laba kotor (jurnal)',
                    value: o.finance.grossProfit,
                    prev: o.finance.previous.grossProfit,
                    change: o.finance.change.grossProfit,
                  },
                  {
                    label: 'Laba usaha (jurnal)',
                    value: o.finance.operatingProfit,
                    prev: o.finance.previous.operatingProfit,
                    change: o.finance.change.operatingProfit,
                  },
                ]
              : []),
          ],
          notes: [
            `Pesanan ${k.orders} (sebelumnya ${p.orders}), porsi terjual ${k.itemsSold}, refund ${k.refundOrders} pesanan.`,
            o.finance
              ? `Food cost ${o.finance.foodCostPct ?? '–'}% dari penjualan bersih (jurnal).`
              : 'Laba dan food cost hanya tersedia tanpa filter kanal, jenis, kasir, metode bayar, atau segmen.',
            o.reconciliation
              ? `Cek jurnal: penjualan bersih pesanan ${k.netSales} vs jurnal ${o.reconciliation.journal} (selisih ${o.reconciliation.diff}).`
              : '',
            `Waste ${o.stock.wastePct ?? '–'}% · perputaran persediaan ${o.stock.turnover ?? '–'}× (${o.stock.daysOnHand ?? '–'} hari).`,
          ].filter(Boolean),
        };
        const series: Sheet = {
          name: o.series.unit === 'week' ? 'Per minggu' : 'Per hari',
          columns: [
            C('date', o.series.unit === 'week' ? 'Minggu mulai' : 'Tanggal', 'date'),
            C('orders', 'Pesanan', 'int'),
            C('sales', 'Penjualan', 'money'),
            C('refunds', 'Refund', 'money'),
            C('netSales', 'Penjualan bersih', 'money'),
          ],
          rows: o.series.points,
          totals: {
            date: 'Total',
            orders: k.orders,
            sales: k.sales,
            refunds: k.refunds,
            netSales: k.netSales,
          },
        };
        return { filename: file('ringkasan'), title: 'Ringkasan bisnis', sheets: [kpi, series] };
      }
      case 'breakdown': {
        const b = await this.insight.breakdown(tx, s, f, q.by!);
        return {
          filename: file(`penjualan-per-${q.by}`),
          title: `Penjualan per ${DIMENSION_LABEL[q.by!].toLowerCase()}`,
          sheets: [breakdownSheet(DIMENSION_LABEL[q.by!], b)],
        };
      }
      case 'hours': {
        const cells = await this.insight.hours(tx, f);
        const hours = [...new Set(cells.map((c) => c.hour))].sort((a, b) => a - b);
        const rows = hours.map((h) => {
          const r: Record<string, string | number | null> = { hour: `${String(h).padStart(2, '0')}.00` };
          for (let d = 0; d < 7; d++)
            r[`d${d}`] = cells.find((c) => c.hour === h && c.weekday === d)?.orders ?? 0;
          r.total = cells.filter((c) => c.hour === h).reduce((x, c) => x + c.orders, 0);
          return r;
        });
        const order = [1, 2, 3, 4, 5, 6, 0];
        return {
          filename: file('jam-sibuk'),
          title: 'Jam sibuk (jumlah pesanan)',
          sheets: [
            {
              name: 'Jam sibuk',
              columns: [
                C('hour', 'Jam', 'text'),
                ...order.map((d) => C(`d${d}`, WEEKDAY[d]!, 'int')),
                C('total', 'Total', 'int'),
              ],
              rows,
              notes: ['Jam lokal outlet saat pesanan dibuat.'],
            },
          ],
        };
      }
      case 'menu': {
        const m = await this.insight.menu(tx, f);
        return {
          filename: file('menu'),
          title: 'Performa menu & menu engineering',
          sheets: [
            {
              name: 'Menu',
              columns: [
                C('name', 'Menu', 'text', 2.4),
                C('category', 'Kategori', 'text', 1.4),
                C('qty', 'Porsi', 'int', 0.8),
                C('sales', 'Penjualan', 'money'),
                C('cost', 'HPP', 'money'),
                C('margin', 'Laba kotor', 'money'),
                C('marginPct', 'Margin', 'pct', 0.8),
                C('unitMargin', 'Laba/porsi', 'money'),
                C('classLabel', 'Kelas', 'text', 1.6),
              ],
              rows: m.items.map(({ hasRecipe: _h, ...r }) => r),
              totals: {
                name: 'Total',
                qty: m.totals.qty,
                sales: m.totals.sales,
                cost: m.totals.cost,
                margin: m.totals.margin,
              },
              notes: [
                `Laku bila porsinya ≥ ${Math.round(m.popularityThreshold * 1000) / 10}% dari semua porsi (70% dari bagian rata-rata). Untung bila laba per porsi ≥ Rp${m.marginThreshold.toLocaleString('id-ID')} (rata-rata tertimbang).`,
                m.unsold.length ? `Tidak terjual: ${m.unsold.map((u) => u.name).join(', ')}.` : '',
              ].filter(Boolean),
            },
          ],
        };
      }
      case 'outlets': {
        const o = await this.insight.outlets(tx, s, f);
        return {
          filename: file('outlet'),
          title: 'Perbandingan outlet',
          sheets: [
            {
              name: 'Outlet',
              columns: [
                C('name', 'Outlet', 'text', 1.6),
                C('netSales', 'Penjualan bersih', 'money'),
                C('change', 'vs sebelumnya', 'pct', 0.8),
                C('orders', 'Pesanan', 'int', 0.8),
                C('aov', 'Rata-rata', 'money'),
                C('grossProfit', 'Laba kotor', 'money'),
                C('foodCostPct', 'Food cost', 'pct', 0.8),
                C('rating', 'Rating', 'num', 0.6),
                C('share', 'Porsi', 'pct', 0.7),
              ],
              rows: o.rows.map((r) => ({
                name: r.name,
                netSales: r.kpis.netSales,
                change: r.change.netSales,
                orders: r.kpis.orders,
                aov: r.kpis.aov,
                grossProfit: r.grossProfit,
                foodCostPct: r.foodCostPct,
                rating: r.rating,
                share: r.share === null ? null : Math.round(r.share * 1000) / 10,
              })),
              totals: {
                name: 'Total',
                netSales: o.total,
                orders: o.rows.reduce((x, r) => x + r.kpis.orders, 0),
              },
            },
          ],
        };
      }
      case 'promotions': {
        const p = await this.insight.promotions(tx, f);
        return {
          filename: file('promo'),
          title: 'Efektivitas promo, voucher & tukar poin',
          sheets: [
            {
              name: 'Promo',
              columns: [
                C('name', 'Promo / hadiah', 'text', 2.4),
                C('orders', 'Pesanan', 'int', 0.8),
                C('vouchers', 'Pakai voucher', 'int', 0.8),
                C('discount', 'Potongan', 'money'),
                C('sales', 'Penjualan pesanan', 'money'),
                C('aov', 'Rata-rata', 'money'),
                C('discountRate', 'Potongan/kotor', 'pct', 0.9),
              ],
              rows: p.rows.map((r) => ({
                ...r,
                name: r.source === 'reward' ? `Tukar poin · ${r.name}` : r.name,
              })),
              totals: { name: 'Total', discount: p.totalDiscount },
              notes: [
                `Pesanan dengan promo ${p.withPromo.orders} (${p.promoShare ?? 0}%), rata-rata Rp${p.withPromo.aov.toLocaleString('id-ID')}; tanpa promo ${p.without.orders}, rata-rata Rp${p.without.aov.toLocaleString('id-ID')}.`,
                'Perbandingan ini menunjukkan hubungan, bukan sebab: promo bisa menarik pesanan yang memang besar.',
              ],
            },
          ],
        };
      }
      case 'customers': {
        const c = await this.insight.customers(tx, f, { names: false });
        return {
          filename: file('pelanggan'),
          title: 'Pelanggan & retensi',
          sheets: [
            {
              name: 'Ringkasan',
              columns: [C('label', 'Ukuran', 'text', 3), C('value', 'Nilai', 'num')],
              rows: [
                { label: 'Member bertransaksi', value: c.active },
                { label: 'Member baru (transaksi pertama)', value: c.newMembers },
                { label: 'Member kembali', value: c.returning },
                { label: 'Retensi dari periode sebelumnya (%)', value: c.retention.rate },
                { label: 'Belanja ≥ 2 kali (%)', value: c.repeatRate },
                { label: 'Porsi penjualan member (%)', value: c.memberShare },
                { label: 'Rata-rata pesanan member (Rp)', value: c.memberAov },
                { label: 'Rata-rata pesanan bukan member (Rp)', value: c.guestAov },
              ],
            },
            {
              name: 'Frekuensi',
              columns: [C('label', 'Belanja dalam periode', 'text'), C('members', 'Member', 'int')],
              rows: c.frequency,
            },
            {
              name: 'Member teratas',
              columns: [
                C('name', 'Member', 'text'),
                C('tier', 'Tier', 'text'),
                C('orders', 'Pesanan', 'int'),
                C('sales', 'Penjualan', 'money'),
              ],
              rows: c.top,
              notes: ['Nama disamarkan di file ekspor.'],
            },
          ],
        };
      }
      case 'forecast': {
        const fc = await this.insight.forecast(tx, s, f.outletIds, q.horizon ?? 14);
        return {
          filename: `prakiraan_${fc.today}`,
          title: 'Prakiraan penjualan',
          sheets: [
            {
              name: 'Prakiraan',
              columns: [
                C('date', 'Tanggal', 'date'),
                C('day', 'Hari', 'text'),
                C('value', 'Perkiraan', 'money'),
                C('low', 'Terendah', 'money'),
                C('high', 'Tertinggi', 'money'),
                C('orders', 'Pesanan', 'int'),
              ],
              rows: fc.days.map((d) => ({ ...d, day: WEEKDAY[d.weekday]! })),
              totals: { date: 'Total', value: fc.totals.sales, orders: fc.totals.orders },
              notes: fc.assumptions,
            },
          ],
        };
      }
      case 'profit-loss': {
        const r = await this.reports.pnl(tx, { from: f.from, to: f.to, outletId: q.outletId });
        const rows: Record<string, string | number | null>[] = [];
        for (const sec of r.sections) {
          rows.push({ name: sec.label, amount: null, prev: null });
          for (const a of sec.accounts)
            rows.push({ code: a.code, name: `  ${a.name}`, amount: a.amount, prev: a.prev });
          rows.push({ name: `Total ${sec.label.toLowerCase()}`, amount: sec.total, prev: sec.prev });
          if (sec.key === 'cogs')
            rows.push({ name: r.gross.label, amount: r.gross.amount, prev: r.gross.prev });
          if (sec.key === 'expense')
            rows.push({ name: r.operating.label, amount: r.operating.amount, prev: r.operating.prev });
        }
        return {
          filename: file('laba-rugi'),
          title: 'Laba rugi',
          sheets: [
            {
              name: 'Laba rugi',
              columns: [
                C('code', 'Akun', 'text', 0.8),
                C('name', 'Keterangan', 'text', 3),
                C('amount', 'Periode ini', 'money'),
                C('prev', 'Periode sebelumnya', 'money'),
              ],
              rows,
              totals: { name: r.net.label, amount: r.net.amount, prev: r.net.prev },
              notes: [
                `Food cost ${r.foodCostPct ?? '–'}% dari penjualan bersih Rp${r.salesNet.toLocaleString('id-ID')}.`,
              ],
            },
          ],
        };
      }
      case 'balance-sheet': {
        const asOf = q.asOf ?? q.to ?? f.to;
        const r = await this.reports.balanceSheet(tx, s.tenantId, asOf);
        const rows: Record<string, string | number | null>[] = [
          { name: 'Aset' },
          ...r.assets.items.map((a) => ({ code: a.code, name: `  ${a.name}`, amount: a.amount })),
          { name: 'Total aset', amount: r.assets.total },
          { name: 'Kewajiban' },
          ...r.liabilities.items.map((a) => ({ code: a.code, name: `  ${a.name}`, amount: a.amount })),
          { name: 'Total kewajiban', amount: r.liabilities.total },
          { name: 'Ekuitas' },
          ...r.equity.items.map((a) => ({ code: a.code, name: `  ${a.name}`, amount: a.amount })),
          { name: '  Laba berjalan', amount: r.equity.earnings },
          { name: 'Total ekuitas', amount: r.equity.total },
        ];
        return {
          filename: file('neraca'),
          title: 'Neraca',
          sheets: [
            {
              name: 'Neraca',
              columns: [
                C('code', 'Akun', 'text', 0.8),
                C('name', 'Keterangan', 'text', 3),
                C('amount', 'Saldo', 'money'),
              ],
              rows,
              totals: { name: 'Kewajiban + ekuitas', amount: r.liabilities.total + r.equity.total },
              notes: [
                r.balanced ? 'Seimbang: aset = kewajiban + ekuitas.' : 'TIDAK SEIMBANG: periksa jurnal.',
                ...r.checks.map(
                  (c) =>
                    `${c.ok ? 'Cocok' : 'Beda'}: ${c.label} (jurnal Rp${c.journal.toLocaleString('id-ID')}, sumber Rp${c.source.toLocaleString('id-ID')}).`,
                ),
              ],
            },
          ],
        };
      }
      case 'cash-flow': {
        const r = await this.reports.cashFlow(tx, { from: f.from, to: f.to, outletId: q.outletId });
        return {
          filename: file('arus-kas'),
          title: 'Arus kas',
          sheets: [
            {
              name: 'Arus kas',
              columns: [
                C('label', 'Keterangan', 'text', 3),
                C('inflow', 'Masuk', 'money'),
                C('outflow', 'Keluar', 'money'),
                C('net', 'Bersih', 'money'),
              ],
              rows: [
                { label: 'Saldo awal kas & bank', net: r.opening },
                ...r.lines,
                { label: 'Saldo akhir kas & bank', net: r.closing },
              ],
              totals: { label: 'Kenaikan (penurunan) kas', net: r.net },
              notes: [
                r.reconciles ? 'Cocok dengan saldo kas & bank.' : 'Tidak cocok dengan saldo kas & bank.',
              ],
            },
            {
              name: 'Per akun',
              columns: [
                C('name', 'Akun', 'text', 2),
                C('opening', 'Awal', 'money'),
                C('inflow', 'Masuk', 'money'),
                C('outflow', 'Keluar', 'money'),
                C('closing', 'Akhir', 'money'),
              ],
              rows: r.accounts,
            },
          ],
        };
      }
    }
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
export const fmtDay = (d: string) =>
  `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;
export function fmtRange(from: string, to: string) {
  if (from === to) return fmtDay(from);
  if (from.slice(0, 7) === to.slice(0, 7)) return `${Number(from.slice(8, 10))}–${fmtDay(to)}`;
  if (from.slice(0, 4) === to.slice(0, 4))
    return `${Number(from.slice(8, 10))} ${MONTHS[Number(from.slice(5, 7)) - 1]} – ${fmtDay(to)}`;
  return `${fmtDay(from)} – ${fmtDay(to)}`;
}
