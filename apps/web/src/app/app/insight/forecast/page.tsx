'use client';
import { useQuery } from '@tanstack/react-query';
import { Info } from 'lucide-react';
import { useState } from 'react';
import { api } from '@/lib/api';
import { dayShort, filterQuery, num, WEEKDAYS, type ForecastReport } from '@/lib/insight';
import { rp } from '@/lib/sales';
import { ForecastChart } from '@/components/insight/charts';
import { FilterBar, Panel, useInsight, useInsightExport } from '@/components/insight/insight-shell';
import { Segmented } from '@/components/money/tabs';
import { ErrorState, Skeleton } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

/** Prakiraan: the coming days from the same weekday of recent weeks, with its range and its assumptions in words. */
export default function ForecastPage() {
  const { filter } = useInsight();
  const [horizon, setHorizon] = useState<'7' | '14' | '28'>('14');
  const q = useQuery({
    queryKey: ['insight-forecast', filter.outletId, horizon],
    queryFn: () =>
      api.get<ForecastReport>(`/insight/forecast?${filterQuery({ outletId: filter.outletId, horizon })}`),
    placeholderData: (p) => p,
  });
  const f = q.data;
  const recent = f ? f.history.slice(-28) : [];
  const week = f?.days.slice(0, 7) ?? [];
  useInsightExport({ outletId: filter.outletId, report: 'forecast', horizon }, !f);
  return (
    <>
      <FilterBar period={false} more={false}>
        <Segmented
          label="Lama prakiraan"
          value={horizon}
          onChange={setHorizon}
          options={[
            ['7', '7 hari'],
            ['14', '14 hari'],
            ['28', '28 hari'],
          ]}
        />
      </FilterBar>
      {q.isLoading || !f ? (
        q.error ? (
          <ErrorState message={q.error.message} onRetry={() => q.refetch()} />
        ) : (
          <Skeleton className="h-[520px] w-full" />
        )
      ) : (
        <div className={cn('grid gap-5', q.isFetching && 'opacity-70 transition-opacity')}>
          {!f.method.enough && (
            <p
              className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning-bg px-4 py-3 text-sm text-warning-text"
              role="note"
            >
              <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              Data penjualan baru {f.method.historyDays} hari. Prakiraan makin bisa dipegang setelah 4 minggu,
              dan tren baru dipakai setelah 8 minggu.
            </p>
          )}
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Tile
              label={`Perkiraan ${f.days.length} hari ke depan`}
              value={rp(f.totals.sales)}
              sub={`± ${num(f.totals.orders)} pesanan`}
            />
            <Tile
              label="Hari ini sejauh ini"
              value={rp(f.todaySoFar.sales)}
              sub={`${num(f.todaySoFar.orders)} pesanan · perkiraan ${rp(f.days[0]?.value ?? 0)}`}
            />
            <Tile
              label="Tren dipakai"
              value={
                f.method.trendRaw === null
                  ? 'Belum'
                  : `${f.method.trend >= 1 ? '+' : '−'}${Math.abs(Math.round((f.method.trend - 1) * 1000) / 10).toLocaleString('id-ID')}%`
              }
              sub={
                f.method.trendRaw === null
                  ? 'Butuh 8 minggu data'
                  : '28 hari terakhir vs 28 hari sebelumnya, maks ±20%'
              }
            />
            <Tile
              label="Ketepatan (uji 14 hari terakhir)"
              value={
                f.method.backtestError === null
                  ? '—'
                  : `meleset ${f.method.backtestError.toLocaleString('id-ID')}%`
              }
              sub="Rata-rata selisih harian bila metode ini dipakai 2 minggu lalu"
            />
          </div>
          <Panel
            id="fc-h"
            title="Penjualan harian"
            sub="4 minggu terakhir, lalu prakiraan. Angka = penjualan setelah diskon, sebelum pajak dan service."
          >
            <ForecastChart history={recent} days={f.days} />
          </Panel>
          <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
            <Panel id="fc-week" title="7 hari ke depan" sub="Pakai untuk rencana staf dan belanja bahan.">
              <table className="w-full text-sm">
                <caption className="sr-only">Prakiraan 7 hari ke depan</caption>
                <thead>
                  <tr className="border-b border-border text-xs text-muted">
                    <th scope="col" className="py-2 text-left font-semibold">
                      Hari
                    </th>
                    <th scope="col" className="py-2 text-right font-semibold">
                      Pesanan
                    </th>
                    <th scope="col" className="py-2 text-right font-semibold">
                      Penjualan
                    </th>
                    <th scope="col" className="py-2 text-right font-semibold">
                      Rentang
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {week.map((d) => (
                    <tr key={d.date} className="border-b border-border last:border-0">
                      <th scope="row" className="py-2 text-left font-medium">
                        {WEEKDAYS[d.weekday]}{' '}
                        <span className="font-normal text-muted">{dayShort(d.date)}</span>
                      </th>
                      <td className="py-2 text-right tabular-nums">{num(d.orders)}</td>
                      <td className="py-2 text-right font-semibold tabular-nums">{rp(d.value)}</td>
                      <td className="py-2 text-right text-xs tabular-nums text-muted">
                        {rp(d.low)} – {rp(d.high)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Panel>
            <Panel id="fc-how" title="Asumsi" sub="Cara angka ini dihitung, tanpa AI.">
              <ol className="list-decimal space-y-2 pl-5 text-sm">
                {f.assumptions.map((a) => (
                  <li key={a}>{a}</li>
                ))}
              </ol>
            </Panel>
          </div>
        </div>
      )}
    </>
  );
}

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-lg border border-border bg-surface px-4 py-3">
      <p className="text-xs text-muted">{label}</p>
      <p className="num mt-1 font-[family-name:var(--font-display)] text-2xl font-bold">{value}</p>
      {sub && <p className="mt-1 text-xs text-muted">{sub}</p>}
    </div>
  );
}
