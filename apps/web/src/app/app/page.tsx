'use client';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, ArrowRight, CheckCircle2, ChevronRight, Circle, Info, Loader2, TrendingDown, TrendingUp } from 'lucide-react';
import { useState } from 'react';
import { api, type Device, type Member } from '@/lib/api';
import { periodLabel } from '@/lib/finance';
import { can, useMe } from '@/lib/hooks';
import { filterQuery, num, pctPlain, type Highlight, type Overview } from '@/lib/insight';
import { rp } from '@/lib/sales';
import { DailyBars } from '@/components/money/charts';
import { Segmented } from '@/components/money/tabs';
import { Delta, HourHeatmap, ShareBars } from '@/components/insight/charts';
import { ExportMenu } from '@/components/insight/export-menu';
import { insightRange, Panel, useInsightOptions, type InsightPreset } from '@/components/insight/insight-shell';
import { Select } from '@/components/ui/input';
import { ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

interface TenantProfile {
  name: string;
  plan: { name: string; maxOutlets: number; maxMembers: number; maxDevices: number };
  usage: { outlets: number; members: number; devices: number };
}

export default function Overview() {
  const me = useMe();
  if (me.data && can(me.data, 'insight.read')) return <Dashboard />;
  return <SetupOverview />;
}

// ================================================================ dashboard (Phase 7)

const PERIODS: [InsightPreset, string][] = [
  ['today', 'Hari ini'],
  ['7d', '7 hari'],
  ['30d', '30 hari'],
  ['month', 'Bulan ini'],
];

function Dashboard() {
  const me = useMe();
  const options = useInsightOptions();
  const [preset, setPreset] = useState<InsightPreset>('7d');
  const [outletId, setOutletId] = useState('');
  const range = insightRange(preset, options.data?.today);
  const filter = { ...range, outletId: outletId || undefined };
  const q = useQuery({
    queryKey: ['insight-overview', filter],
    queryFn: () => api.get<Overview>(`/insight/overview?${filterQuery(filter)}`),
    placeholderData: (p) => p,
    // while sales are still being posted the badge says so, and checks again until the journal has caught up
    refetchInterval: (query) => {
      const r = query.state.data?.reconciliation;
      if (r && r.pending > 0) return 5_000;
      return preset === 'today' ? 60_000 : false;
    },
  });
  const o = q.data;
  const outlets = options.data?.outlets ?? [];
  return (
    <>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-4 border-b border-border pb-4">
        <div className="min-w-0">
          <h1 className="text-[26px] font-bold leading-tight md:text-[30px]">Ringkasan</h1>
          <p className="mt-1 text-sm text-muted">
            {me.data?.tenant?.name} · {periodLabel(range.from, range.to)}
            {o && preset !== 'today' && <> · dibanding {periodLabel(o.previous.from, o.previous.to)}</>}
            {o && preset === 'today' && <> · dibanding kemarin</>}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Segmented label="Periode" value={preset} onChange={setPreset} options={PERIODS} />
          {outlets.length > 1 && (
            <Select aria-label="Outlet" className="h-10 w-auto min-w-36" value={outletId} onChange={(e) => setOutletId(e.target.value)}>
              <option value="">{options.data?.allOutlets ? 'Semua outlet' : 'Semua outlet saya'}</option>
              {outlets.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </Select>
          )}
          <ExportMenu params={{ ...filter, report: 'overview' }} disabled={!o} />
        </div>
      </div>
      <SetupBanner />
      {q.error && !o ? (
        <ErrorState message={q.error.message} onRetry={() => q.refetch()} />
      ) : !o ? (
        <div className="grid gap-5">
          <Skeleton className="h-64 w-full" />
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-72 w-full" />
        </div>
      ) : (
        <div className={cn('grid gap-5', q.isFetching && 'opacity-80 transition-opacity')}>
          <div className="grid items-stretch gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
            <Hero o={o} preset={preset} />
            <div className="grid content-start gap-4">
              <Reconciliation o={o} />
              <Highlights items={o.highlights} />
            </div>
          </div>
          <KpiRow o={o} />
          <div className="grid items-start gap-5 lg:grid-cols-2 2xl:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)_minmax(0,1fr)]">
            <Panel
              id="peak-h"
              title="Jam sibuk"
              sub="Jumlah pesanan per jam dan hari"
              action={<More href="/app/insight/hours" label="Detail jam sibuk" />}
              className="lg:col-span-2 2xl:col-span-1"
            >
              {o.hours.length ? <HourHeatmap cells={o.hours} compact /> : <p className="py-8 text-center text-sm text-muted">Belum ada pesanan.</p>}
            </Panel>
            <Panel id="top-h" title="Menu terlaris" sub="Menurut penjualan" action={<More href="/app/insight/menu" label="Performa menu" />}>
              <ShareBars label="Menu terlaris" items={o.top.map((r) => ({ key: r.key, label: r.label, value: r.sales, sub: `${num(r.qty)} porsi` }))} />
            </Panel>
            <Panel id="low-h" title="Kurang laku" sub={o.notSold.length ? `Porsi paling sedikit · ${o.notSold.length} menu tidak terjual sama sekali` : 'Porsi paling sedikit'} action={<More href="/app/insight/menu" label="Menu engineering" />}>
              <ShareBars
                label="Menu kurang laku"
                max={Math.max(...o.top.map((t) => t.qty ?? 0), 1)}
                items={o.low.map((r) => ({ key: r.key, label: r.label, value: r.qty ?? 0, text: `${num(r.qty)} porsi`, sub: rp(r.sales) }))}
              />
            </Panel>
          </div>
          <div className="grid items-start gap-5 lg:grid-cols-3">
            <Panel id="pay-h" title="Metode bayar" sub="Uang diterima, termasuk pajak dan service">
              <ShareBars label="Metode bayar" items={o.payments.map((r) => ({ key: r.key, label: r.label, value: r.sales, sub: `${pctPlain(r.share === null ? null : r.share * 100)} · ${num(r.orders)} pesanan` }))} />
            </Panel>
            <Panel id="ch-h" title="Kanal pesanan" sub="Penjualan setelah diskon">
              <ShareBars label="Kanal pesanan" items={o.channels.map((r) => ({ key: r.key, label: r.label, value: r.sales, sub: `${pctPlain(r.share === null ? null : r.share * 100)} · ${num(r.orders)} pesanan` }))} />
            </Panel>
            <StockPanel o={o} />
          </div>
        </div>
      )}
    </>
  );
}

function More({ href, label }: { href: string; label: string }) {
  return (
    <Link href={href} className="inline-flex items-center gap-1 text-xs font-semibold text-primary-text hover:underline">
      {label} <ArrowRight className="h-3.5 w-3.5" aria-hidden />
    </Link>
  );
}

function Hero({ o, preset }: { o: Overview; preset: InsightPreset }) {
  const k = o.kpis;
  const points = o.series.points.map((p) => ({ date: p.date, value: p.netSales, detail: [['Pesanan', p.orders], ['Refund', p.refunds]] as [string, number][] }));
  return (
    <section aria-labelledby="hero-h" className="rounded-lg border border-border bg-surface p-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 id="hero-h" className="text-xs font-bold uppercase tracking-wide text-muted">
            Penjualan bersih
          </h2>
          <p className="num mt-1 font-[family-name:var(--font-display)] text-[40px] font-bold leading-none tracking-tight">{rp(k.netSales)}</p>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
            <Delta value={o.change.netSales} suffix={preset === 'today' ? 'vs kemarin' : 'vs periode sebelumnya'} />
            <span className="text-xs text-muted">
              Setelah diskon {rp(k.discounts)} dan refund {rp(k.refunds)} · sebelum pajak & service
            </span>
          </div>
        </div>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-right text-xs">
          <dt className="text-muted">Penjualan kotor</dt>
          <dd className="tabular-nums">{rp(k.gross)}</dd>
          <dt className="text-muted">Pajak dipungut</dt>
          <dd className="tabular-nums">{rp(k.tax)}</dd>
          <dt className="text-muted">Service</dt>
          <dd className="tabular-nums">{rp(k.service)}</dd>
        </dl>
      </div>
      <div className="mt-5">
        {points.length > 1 ? (
          <DailyBars label={o.series.unit === 'week' ? 'Penjualan bersih per minggu' : 'Penjualan bersih per hari'} points={points} height={150} />
        ) : (
          <p className="rounded-md bg-surface-2 px-4 py-6 text-center text-sm text-muted">Pilih 7 hari atau lebih untuk melihat tren harian.</p>
        )}
      </div>
    </section>
  );
}

function Reconciliation({ o }: { o: Overview }) {
  const r = o.reconciliation;
  if (!r)
    return (
      <p className="flex items-start gap-2 rounded-lg border border-border bg-surface px-4 py-3 text-xs text-muted">
        <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> Filter selain periode dan outlet aktif, jadi angka tidak dicocokkan ke jurnal.
      </p>
    );
  const busy = r.pending > 0 || r.failing > 0;
  return (
    <div
      className={cn(
        'rounded-lg border px-4 py-3',
        r.matches ? 'border-success/30 bg-success-bg' : busy ? 'border-warning/40 bg-warning-bg' : 'border-danger/40 bg-danger-bg',
      )}
      role={!r.matches && !busy ? 'alert' : undefined}
    >
      <p className={cn('flex items-center gap-2 text-sm font-bold', r.matches ? 'text-success-text' : busy ? 'text-warning-text' : 'text-danger-text')}>
        {r.matches ? <CheckCircle2 className="h-4 w-4" aria-hidden /> : busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <AlertTriangle className="h-4 w-4" aria-hidden />}
        {r.matches ? 'Cocok dengan jurnal' : busy ? `${num(r.pending + r.failing)} transaksi sedang dijurnal` : `Selisih ${rp(Math.abs(r.diff))} dengan jurnal`}
      </p>
      <p className="mt-1 text-xs text-text/80">
        Penjualan bersih dari pesanan {rp(r.orders)} · di jurnal {rp(r.journal)}.{' '}
        <Link href="/app/finance" className="font-semibold underline-offset-2 hover:underline">
          Laba rugi
        </Link>
      </p>
    </div>
  );
}

const HL_ICON: Record<Highlight['kind'], typeof Info> = { up: TrendingUp, down: TrendingDown, warn: AlertTriangle, info: Info };
function Highlights({ items }: { items: Highlight[] }) {
  return (
    <section aria-labelledby="hl-h" className="rounded-lg border border-border bg-surface">
      <h2 id="hl-h" className="px-4 pb-1 pt-3 text-xs font-bold uppercase tracking-wide text-muted">
        Sorotan
      </h2>
      {items.length ? (
        <ul>
          {items.map((h) => {
            const Icon = HL_ICON[h.kind];
            const body = (
              <>
                <Icon className={cn('mt-0.5 h-4 w-4 shrink-0', h.kind === 'up' ? 'text-success-text' : h.kind === 'down' || h.kind === 'warn' ? 'text-warning-text' : 'text-info-text')} aria-hidden />
                <span className="min-w-0">
                  <span className="block text-sm font-semibold">{h.title}</span>
                  <span className="block text-xs text-muted">{h.body}</span>
                </span>
              </>
            );
            return (
              <li key={h.title} className="border-t border-border first:border-0">
                {h.href ? (
                  <Link href={h.href} className="flex gap-3 px-4 py-2.5 hover:bg-raised">
                    {body}
                  </Link>
                ) : (
                  <div className="flex gap-3 px-4 py-2.5">{body}</div>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="px-4 pb-4 pt-1 text-sm text-muted">Belum ada yang perlu diperhatikan.</p>
      )}
    </section>
  );
}

function KpiRow({ o }: { o: Overview }) {
  const k = o.kpis;
  const f = o.finance;
  const gap = f?.costGap ? `Tanpa HPP ${f.costGap.products} menu` : null;
  const tiles: { label: string; value: string; delta?: number | null; good?: boolean; note?: string }[] = [
    { label: 'Pesanan', value: num(k.orders), delta: o.change.orders, note: `${num(k.itemsSold)} porsi` },
    { label: 'Rata-rata per pesanan', value: rp(k.aov), delta: o.change.aov },
    f
      ? { label: 'Laba kotor', value: rp(f.grossProfit), delta: f.change.grossProfit, note: gap ? `Margin ${pctPlain(f.grossMarginPct)} · ${gap}` : `Margin ${pctPlain(f.grossMarginPct)}` }
      : { label: 'Laba kotor', value: '—', note: 'Hanya dengan filter periode & outlet' },
    f ? { label: 'Laba usaha', value: rp(f.operatingProfit), delta: f.change.operatingProfit, note: 'Setelah biaya operasional' } : { label: 'Laba usaha', value: '—' },
    f
      ? { label: 'Food cost', value: pctPlain(f.foodCostPct), delta: f.foodCostPct !== null && f.previous.foodCostPct !== null ? Math.round((f.foodCostPct - f.previous.foodCostPct) * 10) / 10 : null, good: false, note: gap ?? 'HPP ÷ penjualan bersih' }
      : { label: 'Food cost', value: '—' },
    { label: 'Refund', value: rp(k.refunds), delta: o.change.refunds, good: false, note: `${pctPlain(k.refundRate)} dari penjualan · ${k.refundOrders} pesanan` },
  ];
  return (
    <dl className="grid grid-cols-2 overflow-hidden rounded-lg border border-border bg-surface md:grid-cols-3 2xl:grid-cols-6">
      {tiles.map((t) => (
        <div key={t.label} className="border-b border-r border-border px-4 py-3.5">
          <dt className="text-xs text-muted">{t.label}</dt>
          <dd className="num mt-1 font-[family-name:var(--font-display)] text-[22px] font-bold leading-tight">{t.value}</dd>
          <dd className="mt-1 min-h-4">
            {t.delta !== undefined && (t.label === 'Food cost' ? <PointDelta value={t.delta} /> : <Delta value={t.delta} goodWhenUp={t.good !== false} suffix={null} />)}
          </dd>
          {t.note && <dd className="mt-0.5 text-[11px] text-muted">{t.note}</dd>}
        </div>
      ))}
    </dl>
  );
}

/** Food cost moves in percentage points, and lower is better. */
function PointDelta({ value }: { value: number | null }) {
  if (value === null) return <span className="text-xs text-muted">Belum ada pembanding</span>;
  const tone = value === 0 ? 'text-muted' : value < 0 ? 'text-success-text' : 'text-danger-text';
  return (
    <span className={cn('text-xs font-semibold tabular-nums', tone)}>
      {value > 0 ? '▲ +' : value < 0 ? '▼ −' : ''}
      {Math.abs(value).toLocaleString('id-ID')} poin
    </span>
  );
}

function StockPanel({ o }: { o: Overview }) {
  const s = o.stock;
  return (
    <Panel id="stock-h" title="Stok" sub="Dari buku stok outlet di periode ini" action={<More href="/app/stock" label="Buka stok" />}>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
        <div>
          <dt className="text-xs text-muted">Bahan terpakai (HPP)</dt>
          <dd className="num mt-0.5 font-semibold">{rp(s.saleCost)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Waste</dt>
          <dd className="num mt-0.5 font-semibold">
            {rp(s.wasteValue)} <span className="text-xs font-normal text-muted">({pctPlain(s.wastePct)})</span>
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Perputaran persediaan</dt>
          <dd className="num mt-0.5 font-semibold">{s.turnover === null ? '—' : `${s.turnover.toLocaleString('id-ID')}×`}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Stok cukup untuk</dt>
          <dd className="num mt-0.5 font-semibold">{s.daysOnHand === null ? '—' : `${s.daysOnHand.toLocaleString('id-ID')} hari`}</dd>
        </div>
      </dl>
      <p className="mt-3 text-[11px] text-muted">Rata-rata nilai stok {rp(s.avgInventory)}. Waste = bahan dibuang ÷ (bahan terpakai + dibuang).</p>
    </Panel>
  );
}

// ================================================================ setup (everyone; the whole page without analytics)

function useSetup() {
  const me = useMe();
  const t = useQuery({ queryKey: ['tenant'], queryFn: () => api.get<TenantProfile>('/tenant') });
  const members = useQuery({ queryKey: ['members', 'overview'], queryFn: () => api.get<{ items: Member[] }>('/members?pageSize=100'), enabled: can(me.data, 'member.read') });
  const devices = useQuery({ queryKey: ['devices'], queryFn: () => api.get<Device[]>('/devices'), enabled: can(me.data, 'device.manage') });
  const u = t.data?.usage;
  const steps = [
    { done: (u?.outlets ?? 0) > 0, label: 'Buat outlet pertama', href: '/app/outlets', show: can(me.data, 'outlet.manage') },
    { done: (u?.members ?? 0) > 1, label: 'Undang staf', href: '/app/staff', show: can(me.data, 'member.manage') },
    { done: !!members.data?.items.some((m) => m.hasPin && !m.isSelf), label: 'Staf kasir memasang PIN', href: '/app/staff', show: can(me.data, 'member.read') },
    { done: !!devices.data?.some((d) => d.status === 'active'), label: 'Aktifkan perangkat POS', href: '/app/devices', show: can(me.data, 'device.manage') },
    { done: !!me.data?.user.mfaEnabled, label: 'Aktifkan verifikasi dua langkah', href: '/app/security', show: true },
  ].filter((s) => s.show);
  return { t, steps, done: steps.filter((s) => s.done).length, ready: t.isSuccess && (!can(me.data, 'member.read') || members.isSuccess) && (!can(me.data, 'device.manage') || devices.isSuccess) };
}

/** Unfinished setup stays one line above the dashboard, and opens into the checklist. */
function SetupBanner() {
  const { steps, done, ready } = useSetup();
  const [open, setOpen] = useState(false);
  if (!ready || done === steps.length) return null;
  return (
    <div className="mb-5 rounded-lg border border-border bg-surface">
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="flex w-full flex-wrap items-center gap-3 px-4 py-3 text-left">
        <span className="flex gap-1" aria-hidden>
          {steps.map((s) => (
            <span key={s.label} className={cn('h-1.5 w-6 rounded-[1px]', s.done ? 'bg-copper' : 'bg-surface-2')} />
          ))}
        </span>
        <span className="text-sm font-semibold">
          Penyiapan {done} dari {steps.length} selesai
        </span>
        <span className="text-sm text-muted">· berikutnya: {steps.find((s) => !s.done)?.label}</span>
        <ChevronRight className={cn('ml-auto h-4 w-4 text-muted transition-transform', open && 'rotate-90')} aria-hidden />
      </button>
      {open && <SetupList steps={steps} />}
    </div>
  );
}

function SetupList({ steps }: { steps: ReturnType<typeof useSetup>['steps'] }) {
  return (
    <ol className="border-t border-border px-2 py-2">
      {steps.map((s, i) => (
        <li key={s.label} className="border-b border-border last:border-0">
          <Link href={s.href} className="grid min-h-14 grid-cols-[28px_minmax(0,1fr)_auto_20px] items-center gap-3 rounded-md px-3 text-sm hover:bg-raised">
            <span className="num font-[family-name:var(--font-display)] font-bold text-muted">{i + 1}</span>
            <span className={s.done ? 'text-muted' : 'font-semibold'}>{s.label}</span>
            {s.done ? (
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-success-text">
                <CheckCircle2 className="h-4 w-4" aria-hidden /> Selesai
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted">
                <Circle className="h-4 w-4" aria-hidden /> Belum
              </span>
            )}
            <ChevronRight className="h-4 w-4 text-muted" aria-hidden />
          </Link>
        </li>
      ))}
    </ol>
  );
}

function SetupOverview() {
  const me = useMe();
  const { t, steps, done } = useSetup();
  if (t.error) return <ErrorState message={t.error.message} onRetry={() => t.refetch()} />;
  const u = t.data?.usage;
  const usage: [string, number | undefined, number | undefined][] = [
    ['Outlet aktif', u?.outlets, t.data?.plan.maxOutlets],
    ['Staf aktif', u?.members, t.data?.plan.maxMembers],
    ['Perangkat', u?.devices, t.data?.plan.maxDevices],
  ];
  return (
    <>
      <PageHeader title="Ringkasan" description={`Masuk sebagai ${me.data?.user.name ?? ''}. Status penyiapan bisnis Anda.`} />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <section aria-labelledby="setup-h" className="rounded-lg border border-border bg-surface">
          <div className="flex items-baseline justify-between gap-4 border-b border-border px-5 py-4">
            <h2 id="setup-h" className="text-lg font-bold">
              Langkah penyiapan
            </h2>
            <span className="num text-sm text-muted">
              {done} dari {steps.length} selesai
            </span>
          </div>
          <div className="flex gap-1 px-5 pt-4" aria-hidden>
            {steps.map((s) => (
              <span key={s.label} className={s.done ? 'h-1.5 flex-1 rounded-[1px] bg-copper' : 'h-1.5 flex-1 rounded-[1px] bg-surface-2'} />
            ))}
          </div>
          <SetupList steps={steps} />
        </section>
        <section aria-labelledby="plan-h" className="self-start rounded-lg border border-border bg-surface">
          <div className="border-b border-border px-5 py-4">
            <h2 id="plan-h" className="text-lg font-bold">
              Kapasitas paket
            </h2>
            <p className="text-sm text-muted">Paket {t.data?.plan.name ?? '…'}</p>
          </div>
          <dl className="px-5 py-2">
            {usage.map(([label, value, max]) => (
              <div key={label} className="border-b border-border py-3 last:border-0">
                <div className="flex items-baseline justify-between gap-3">
                  <dt className="text-sm text-muted">{label}</dt>
                  {t.isLoading ? (
                    <Skeleton className="h-6 w-14" />
                  ) : (
                    <dd className="num font-[family-name:var(--font-display)] text-xl font-bold">
                      {value}
                      <span className="text-sm font-medium text-muted"> / {max}</span>
                    </dd>
                  )}
                </div>
                <div className="mt-2 h-1.5 rounded-[1px] bg-surface-2" aria-hidden>
                  <div className="h-full rounded-[1px] bg-shell" style={{ width: `${max ? Math.min(100, ((value ?? 0) / max) * 100) : 0}%` }} />
                </div>
              </div>
            ))}
          </dl>
        </section>
      </div>
    </>
  );
}
