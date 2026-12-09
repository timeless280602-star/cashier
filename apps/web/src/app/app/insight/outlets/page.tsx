'use client';
import { useQuery } from '@tanstack/react-query';
import { Star } from 'lucide-react';
import { api } from '@/lib/api';
import { filterQuery, hourLabel, num, pctPlain, type OutletsReport } from '@/lib/insight';
import { rp } from '@/lib/sales';
import { Delta, ShareBars } from '@/components/insight/charts';
import { FilterBar, Panel, useInsight, useInsightExport } from '@/components/insight/insight-shell';
import { ErrorState, Skeleton } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

/** Outlet: the same measures side by side, each against its own previous period. */
export default function OutletsPage() {
  const { filter } = useInsight();
  const q = useQuery({
    queryKey: ['insight-outlets', filter],
    queryFn: () => api.get<OutletsReport>(`/insight/outlets?${filterQuery(filter)}`),
    placeholderData: (p) => p,
  });
  const r = q.data;
  const rows = r ? [...r.rows].sort((a, b) => b.kpis.netSales - a.kpis.netSales) : [];
  useInsightExport({ ...filter, report: 'outlets' }, !r);
  return (
    <>
      <FilterBar />
      {q.isLoading || !r ? (
        q.error ? (
          <ErrorState message={q.error.message} onRetry={() => q.refetch()} />
        ) : (
          <Skeleton className="h-[480px] w-full" />
        )
      ) : (
        <div className={cn('grid gap-5', q.isFetching && 'opacity-70 transition-opacity')}>
          <div className="grid gap-4 md:grid-cols-[repeat(auto-fit,minmax(300px,1fr))]">
            {rows.map((o) => (
              <section
                key={o.outletId}
                aria-label={o.name}
                className="rounded-lg border border-border bg-surface p-5"
              >
                <div className="flex items-baseline justify-between gap-3">
                  <h2 className="text-lg font-bold">{o.name}</h2>
                  <span className="text-xs tabular-nums text-muted">
                    {pctPlain(o.share === null ? null : o.share * 100)} dari total
                  </span>
                </div>
                <p className="num mt-2 font-[family-name:var(--font-display)] text-[28px] font-bold leading-none">
                  {rp(o.kpis.netSales)}
                </p>
                <p className="mt-1 text-xs text-muted">Penjualan bersih</p>
                <Delta value={o.change.netSales} className="mt-2" />
                <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-2 border-t border-border pt-3 text-sm">
                  <dt className="text-muted">Pesanan</dt>
                  <dd className="text-right tabular-nums">{num(o.kpis.orders)}</dd>
                  <dt className="text-muted">Rata-rata/pesanan</dt>
                  <dd className="text-right tabular-nums">{rp(o.kpis.aov)}</dd>
                  <dt className="text-muted">Laba kotor</dt>
                  <dd className="text-right tabular-nums">
                    {o.grossProfit === null ? '—' : rp(o.grossProfit)}
                  </dd>
                  <dt className="text-muted">Food cost</dt>
                  <dd className="text-right tabular-nums">{pctPlain(o.foodCostPct)}</dd>
                  <dt className="text-muted">Refund</dt>
                  <dd className="text-right tabular-nums">{pctPlain(o.kpis.refundRate)}</dd>
                  <dt className="text-muted">Jam tersibuk</dt>
                  <dd className="text-right tabular-nums">
                    {o.peakHour === null ? '—' : hourLabel(o.peakHour)}
                  </dd>
                  <dt className="text-muted">Rating menu</dt>
                  <dd className="text-right tabular-nums">
                    {o.rating === null ? (
                      '—'
                    ) : (
                      <span className="inline-flex items-center gap-1">
                        <Star className="h-3.5 w-3.5 fill-current text-copper" aria-hidden />{' '}
                        {o.rating.toLocaleString('id-ID')}{' '}
                        <span className="text-muted">({o.ratingCount})</span>
                      </span>
                    )}
                  </dd>
                </dl>
              </section>
            ))}
          </div>
          <Panel
            id="cmp-h"
            title="Perbandingan penjualan bersih"
            sub="Setelah diskon dan refund, sebelum pajak dan service."
          >
            <ShareBars
              label="Penjualan bersih per outlet"
              items={rows.map((o) => ({
                key: o.outletId,
                label: o.name,
                value: o.kpis.netSales,
                sub: `${num(o.kpis.orders)} pesanan · ${rp(o.kpis.aov)}/pesanan`,
              }))}
            />
          </Panel>
        </div>
      )}
    </>
  );
}
