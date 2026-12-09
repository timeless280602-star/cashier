'use client';
import { useQuery } from '@tanstack/react-query';
import {
  BarChart3,
  Clock,
  Contact,
  SlidersHorizontal,
  Store,
  TicketPercent,
  TrendingUp,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api } from '@/lib/api';
import { addDays, periodLabel, today } from '@/lib/finance';
import { can, useMe } from '@/lib/hooks';
import { CHANNELS, METHODS, ORDER_TYPES, type InsightFilter, type InsightOptions } from '@/lib/insight';
import { Segmented, Workspace } from '@/components/money/tabs';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/input';
import { EmptyState } from '@/components/ui/misc';
import { ExportMenu } from '@/components/insight/export-menu';
import { cn } from '@/lib/utils';

export type InsightPreset = 'today' | '7d' | '30d' | 'month' | 'last_month' | '90d';
export const INSIGHT_PRESETS: [InsightPreset, string][] = [
  ['today', 'Hari ini'],
  ['7d', '7 hari'],
  ['30d', '30 hari'],
  ['month', 'Bulan ini'],
  ['last_month', 'Bulan lalu'],
  ['90d', '90 hari'],
];
export function insightRange(p: InsightPreset, t = today()): { from: string; to: string } {
  const first = `${t.slice(0, 8)}01`;
  switch (p) {
    case 'today':
      return { from: t, to: t };
    case '7d':
      return { from: addDays(t, -6), to: t };
    case '30d':
      return { from: addDays(t, -29), to: t };
    case 'month':
      return { from: first, to: t };
    case 'last_month': {
      const end = addDays(first, -1);
      return { from: `${end.slice(0, 8)}01`, to: end };
    }
    case '90d':
      return { from: addDays(t, -89), to: t };
  }
}

type Extra = Omit<InsightFilter, 'from' | 'to' | 'outletId'>;
interface Ctx {
  preset: InsightPreset | 'custom';
  filter: InsightFilter;
  options?: InsightOptions;
  setPreset: (p: InsightPreset) => void;
  setRange: (from: string, to: string) => void;
  setOutletId: (id: string) => void;
  setExtra: (k: keyof Extra, v: string) => void;
  clearExtra: () => void;
}
const InsightCtx = createContext<Ctx | null>(null);
export const useInsight = () => useContext(InsightCtx)!;

type ExportParams = Record<string, string | number | undefined>;
const ExportCtx = createContext<(v: { params: ExportParams; disabled: boolean } | null) => void>(() => {});

/** The open tab says what "Ekspor" in the workspace header downloads: its report, with the same filters as the screen. */
export function useInsightExport(params: ExportParams, disabled: boolean) {
  const set = useContext(ExportCtx);
  const key = JSON.stringify(params);
  useEffect(() => set({ params: JSON.parse(key) as ExportParams, disabled }), [key, disabled, set]);
  useEffect(() => () => set(null), [set]);
}

export const useInsightOptions = (enabled = true) =>
  useQuery({
    queryKey: ['insight-options'],
    queryFn: () => api.get<InsightOptions>('/insight/options'),
    enabled,
    staleTime: 60_000,
    // a category, cashier or tier added a moment ago must be in the filter lists the next time Analitik opens
    refetchOnMount: 'always',
  });

/** Analitik workspace: one period and one set of filters, shared by every tab and by its exports. */
export function InsightShell({ children }: { children: ReactNode }) {
  const me = useMe();
  const allowed = can(me.data, 'insight.read');
  const options = useInsightOptions(allowed);
  const [preset, setP] = useState<InsightPreset | 'custom'>('30d');
  const [range, setR] = useState(insightRange('30d'));
  const [outletId, setOutletId] = useState('');
  const [extra, setX] = useState<Extra>({});
  const [exp, setExp] = useState<{ params: ExportParams; disabled: boolean } | null>(null);
  const ctx = useMemo<Ctx>(
    () => ({
      preset,
      filter: { ...range, outletId: outletId || undefined, ...extra },
      options: options.data,
      setPreset: (p) => {
        setP(p);
        setR(insightRange(p, options.data?.today));
      },
      setRange: (from, to) => {
        setP('custom');
        setR({ from, to });
      },
      setOutletId,
      setExtra: (k, v) => setX((x) => ({ ...x, [k]: v || undefined })),
      clearExtra: () => setX({}),
    }),
    [preset, range, outletId, extra, options.data],
  );
  if (me.data && !allowed)
    return (
      <EmptyState
        title="Tidak ada akses analitik"
        body="Minta owner menambahkan izin lihat analitik ke role Anda."
      />
    );
  return (
    <InsightCtx.Provider value={ctx}>
      <ExportCtx.Provider value={setExp}>
        <Workspace
          title="Analitik"
          label="Bagian analitik"
          aside={exp && <ExportMenu params={exp.params} disabled={exp.disabled} />}
          description="Penjualan, menu, jam sibuk, outlet, promo, dan pelanggan dari pesanan yang sudah dibayar. Angka penjualan bersih dicocokkan dengan jurnal."
          tabs={[
            { href: '/app/insight', label: 'Penjualan', icon: BarChart3 },
            { href: '/app/insight/menu', label: 'Menu', icon: UtensilsCrossed },
            { href: '/app/insight/hours', label: 'Jam sibuk', icon: Clock },
            {
              href: '/app/insight/outlets',
              label: 'Outlet',
              icon: Store,
              show: (options.data?.outlets.length ?? 0) > 1,
            },
            { href: '/app/insight/promotions', label: 'Promo', icon: TicketPercent },
            { href: '/app/insight/customers', label: 'Pelanggan', icon: Contact },
            { href: '/app/insight/forecast', label: 'Prakiraan', icon: TrendingUp },
          ]}
        >
          {children}
        </Workspace>
      </ExportCtx.Provider>
    </InsightCtx.Provider>
  );
}

const SEGMENTS = (o?: InsightOptions): [string, string][] => [
  ['member', 'Member'],
  ['guest', 'Bukan member'],
  ...(o?.tiers.map((t) => [`tier:${t.id}`, `Member ${t.name}`] as [string, string]) ?? []),
];

/** Period, outlet and the other filters in one row above the report; active filters stay visible as chips. */
export function FilterBar({
  period = true,
  more = true,
  children,
}: {
  period?: boolean;
  more?: boolean;
  children?: ReactNode;
}) {
  const c = useInsight();
  const [open, setOpen] = useState(false);
  const o = c.options;
  const f = c.filter;
  const fields: { key: keyof Extra; label: string; options: [string, string][] }[] = [
    { key: 'channel', label: 'Kanal', options: CHANNELS },
    { key: 'type', label: 'Jenis pesanan', options: ORDER_TYPES },
    { key: 'method', label: 'Metode bayar', options: METHODS },
    { key: 'segment', label: 'Pelanggan', options: SEGMENTS(o) },
    {
      key: 'employeeId',
      label: 'Kasir',
      options: o?.employees.map((e) => [e.id, e.name] as [string, string]) ?? [],
    },
    {
      key: 'categoryId',
      label: 'Kategori menu',
      options: o?.categories.map((x) => [x.id, x.name] as [string, string]) ?? [],
    },
  ];
  const active = fields.filter((x) => f[x.key]);
  return (
    <div className="mb-5">
      <div className="flex flex-wrap items-center gap-2.5">
        {period && (
          <>
            <Segmented<InsightPreset | 'custom'>
              label="Periode"
              value={c.preset}
              onChange={(p) => p !== 'custom' && c.setPreset(p)}
              options={INSIGHT_PRESETS}
            />
            <div className="flex items-center gap-1.5">
              <Input
                type="date"
                aria-label="Dari tanggal"
                className="h-10 w-36"
                value={f.from}
                max={f.to}
                onChange={(e) => e.target.value && c.setRange(e.target.value, f.to)}
              />
              <span className="text-muted">–</span>
              <Input
                type="date"
                aria-label="Sampai tanggal"
                className="h-10 w-36"
                value={f.to}
                min={f.from}
                max={o?.today ?? today()}
                onChange={(e) => e.target.value && c.setRange(f.from, e.target.value)}
              />
            </div>
          </>
        )}
        {(o?.outlets.length ?? 0) > 1 && (
          <Select
            aria-label="Outlet"
            className="h-10 w-auto min-w-40"
            value={f.outletId ?? ''}
            onChange={(e) => c.setOutletId(e.target.value)}
          >
            {o?.allOutlets ? (
              <option value="">Semua outlet</option>
            ) : (
              <option value="">Semua outlet saya</option>
            )}
            {o?.outlets.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </Select>
        )}
        {more && (
          <Button
            size="sm"
            variant={open || active.length ? 'secondary' : 'ghost'}
            aria-expanded={open}
            aria-controls="insight-more"
            onClick={() => setOpen((v) => !v)}
            className="h-10"
          >
            <SlidersHorizontal className="h-4 w-4" aria-hidden /> Filter
            {active.length ? ` (${active.length})` : ''}
          </Button>
        )}
        {children && <div className="ml-auto flex flex-wrap items-center gap-2">{children}</div>}
      </div>
      {more && open && (
        <div
          id="insight-more"
          className="mt-3 grid gap-3 rounded-lg border border-border bg-surface p-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6"
        >
          {fields.map((x) => (
            <label key={x.key} className="grid gap-1 text-xs font-semibold text-muted">
              {x.label}
              <Select
                className="h-10 text-sm font-normal text-text"
                value={(f[x.key] as string | undefined) ?? ''}
                onChange={(e) => c.setExtra(x.key, e.target.value)}
              >
                <option value="">Semua</option>
                {x.options.map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </Select>
            </label>
          ))}
        </div>
      )}
      {more && active.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2" aria-label="Filter aktif">
          {active.map((x) => (
            <span
              key={x.key}
              className="inline-flex items-center gap-1 rounded-full border border-border bg-raised py-1 pl-3 pr-1 text-xs"
            >
              <span className="text-muted">{x.label}:</span>
              <b className="font-semibold">{x.options.find(([k]) => k === f[x.key])?.[1] ?? '…'}</b>
              <button
                type="button"
                aria-label={`Hapus filter ${x.label}`}
                className="grid h-5 w-5 place-items-center rounded-full hover:bg-surface-2"
                onClick={() => c.setExtra(x.key, '')}
              >
                <X className="h-3 w-3" aria-hidden />
              </button>
            </span>
          ))}
          <button
            type="button"
            className="text-xs font-semibold text-primary-text hover:underline"
            onClick={c.clearExtra}
          >
            Hapus semua
          </button>
          <span className="text-xs text-muted">
            · Laba dan kecocokan jurnal hanya untuk filter periode dan outlet.
          </span>
        </div>
      )}
    </div>
  );
}

export const insightTitle = (f: InsightFilter) => periodLabel(f.from, f.to);

/** Panel used across the insight pages: a titled surface with an optional action on the right. */
export function Panel({
  title,
  sub,
  action,
  children,
  className,
  id,
}: {
  title: ReactNode;
  sub?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <section aria-labelledby={id} className={cn('rounded-lg border border-border bg-surface', className)}>
      <header className="flex flex-wrap items-start justify-between gap-3 px-5 pb-1 pt-4">
        <div className="min-w-0">
          <h2 id={id} className="text-[15px] font-bold">
            {title}
          </h2>
          {sub && <p className="mt-0.5 text-xs text-muted">{sub}</p>}
        </div>
        {action}
      </header>
      <div className="px-5 pb-5 pt-3">{children}</div>
    </section>
  );
}
