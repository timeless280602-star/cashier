'use client';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '@/lib/api';
import { filterQuery, hourLabel, WEEKDAYS, type HoursReport } from '@/lib/insight';
import { Columns, HourHeatmap } from '@/components/insight/charts';
import { FilterBar, Panel, useInsight, useInsightExport } from '@/components/insight/insight-shell';
import { Segmented } from '@/components/money/tabs';
import { ErrorState, Skeleton } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

/** Jam sibuk: when orders come in, by weekday and hour in the outlet's own time, to plan staff and prep. */
export default function HoursPage() {
  const { filter } = useInsight();
  const [metric, setMetric] = useState<'orders' | 'sales'>('orders');
  const q = useQuery({
    queryKey: ['insight-hours', filter],
    queryFn: () => api.get<HoursReport>(`/insight/hours?${filterQuery(filter)}`),
    placeholderData: (p) => p,
  });
  const h = q.data;
  const weekdays = h
    ? [1, 2, 3, 4, 5, 6, 0].map(
        (d) =>
          h.byWeekday.find((r) => Number(r.key) === d) ?? {
            key: String(d),
            label: WEEKDAYS[d]!,
            orders: 0,
            sales: 0,
          },
      )
    : [];
  useInsightExport({ ...filter, report: 'hours' }, !h);
  return (
    <>
      <FilterBar />
      {q.isLoading || !h ? (
        q.error ? (
          <ErrorState message={q.error.message} onRetry={() => q.refetch()} />
        ) : (
          <Skeleton className="h-[560px] w-full" />
        )
      ) : (
        <div className={cn('grid gap-5', q.isFetching && 'opacity-70 transition-opacity')}>
          <Panel
            id="heat-h"
            title="Peta jam sibuk"
            sub="Total di periode ini menurut jam lokal outlet saat pesanan dibuat. Kotak lebih gelap = lebih ramai."
            action={
              <Segmented
                label="Ukuran"
                value={metric}
                onChange={setMetric}
                options={[
                  ['orders', 'Pesanan'],
                  ['sales', 'Penjualan'],
                ]}
              />
            }
          >
            {h.cells.length ? (
              <HourHeatmap cells={h.cells} metric={metric} />
            ) : (
              <p className="py-10 text-center text-sm text-muted">Belum ada pesanan di periode ini.</p>
            )}
          </Panel>
          <div className="grid gap-5 lg:grid-cols-2">
            <Panel id="byhour-h" title="Per jam" sub="Semua hari digabung.">
              <Columns
                label="Penjualan per jam"
                height={150}
                format={metric === 'orders' ? (n) => `${n.toLocaleString('id-ID')} pesanan` : undefined}
                points={h.byHour.map((r) => ({
                  key: r.key,
                  label: hourLabel(Number(r.key)).slice(0, 2),
                  value: metric === 'orders' ? r.orders : r.sales,
                  detail: `${hourLabel(Number(r.key))}–${r.key.padStart(2, '0')}.59`,
                }))}
              />
            </Panel>
            <Panel id="bywd-h" title="Per hari" sub="Senin sampai Minggu.">
              <Columns
                label="Penjualan per hari dalam minggu"
                height={150}
                format={metric === 'orders' ? (n) => `${n.toLocaleString('id-ID')} pesanan` : undefined}
                points={weekdays.map((r) => ({
                  key: r.key,
                  label: WEEKDAYS[Number(r.key)]!.slice(0, 3),
                  value: metric === 'orders' ? r.orders : r.sales,
                  detail: WEEKDAYS[Number(r.key)],
                }))}
              />
            </Panel>
          </div>
        </div>
      )}
    </>
  );
}
