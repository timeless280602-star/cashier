'use client';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import type { InsightDimension } from '@tenant-os/contracts';
import { api } from '@/lib/api';
import {
  DIMENSIONS,
  filterQuery,
  num,
  pctPlain,
  rowLabel,
  type Breakdown,
  type BreakdownRow,
} from '@/lib/insight';
import { rp } from '@/lib/sales';
import { DailyBars } from '@/components/money/charts';
import { Columns, ShareBars } from '@/components/insight/charts';
import { FilterBar, Panel, useInsight, useInsightExport } from '@/components/insight/insight-shell';
import { Select } from '@/components/ui/input';
import { ErrorState, Skeleton } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

const TIME: InsightDimension[] = ['day', 'week', 'month', 'hour', 'weekday'];
/** Penjualan: one dimension at a time, a chart that suits it, and the full table (the same rows as the export). */
export default function SalesBreakdownPage() {
  const { filter } = useInsight();
  const [by, setBy] = useState<InsightDimension>('day');
  const q = useQuery({
    queryKey: ['insight-breakdown', filter, by],
    queryFn: () => api.get<Breakdown>(`/insight/breakdown?${filterQuery({ ...filter, by })}`),
    placeholderData: (p) => (p?.by === by ? p : undefined),
  });
  const b = q.data;
  useInsightExport({ ...filter, report: 'breakdown', by }, !b);
  return (
    <>
      <FilterBar />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <label htmlFor="by" className="text-sm font-semibold">
          Rincian per
        </label>
        <Select
          id="by"
          className="h-10 w-auto min-w-48"
          value={by}
          onChange={(e) => setBy(e.target.value as InsightDimension)}
        >
          {DIMENSIONS.map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </Select>
        {b?.note && <p className="text-xs text-muted">{b.note}</p>}
      </div>
      {q.isLoading || !b ? (
        q.error ? (
          <ErrorState message={q.error.message} onRetry={() => q.refetch()} />
        ) : (
          <Skeleton className="h-[520px] w-full" />
        )
      ) : (
        <div className={cn('grid gap-5', q.isFetching && 'opacity-70 transition-opacity')}>
          <Totals b={b} />
          <Panel
            title={chartTitle(by)}
            sub={
              by === 'payment'
                ? 'Uang yang diterima per metode, sudah termasuk pajak dan service.'
                : 'Penjualan setelah diskon, sebelum pajak dan service.'
            }
          >
            <Chart b={b} />
          </Panel>
          <BreakdownTable b={b} />
        </div>
      )}
    </>
  );
}

const chartTitle = (by: InsightDimension) =>
  TIME.includes(by)
    ? `Penjualan per ${DIMENSIONS.find(([k]) => k === by)![1].toLowerCase()}`
    : `Peringkat ${DIMENSIONS.find(([k]) => k === by)![1].toLowerCase()}`;

function Totals({ b }: { b: Breakdown }) {
  const t = b.totals;
  const pay = b.by === 'payment';
  const cells: [string, string][] = pay
    ? [
        ['Pesanan', num(t.orders)],
        ['Uang diterima', rp(t.sales)],
        ['Refund dibayar', rp(t.refunds ?? 0)],
        ['Bersih', rp(t.netSales ?? t.sales)],
      ]
    : [
        ['Pesanan', num(t.orders)],
        ...(t.qty !== null ? ([['Porsi', num(t.qty)]] as [string, string][]) : []),
        ['Penjualan kotor', rp(t.gross)],
        ['Diskon', rp(t.discounts)],
        ['Penjualan', rp(t.sales)],
        ...(t.netSales !== null ? ([['Setelah refund', rp(t.netSales)]] as [string, string][]) : []),
        ...(t.margin !== null ? ([['Laba kotor', rp(t.margin)]] as [string, string][]) : []),
      ];
  return (
    <dl className="grid grid-cols-2 overflow-hidden rounded-lg border border-border bg-surface sm:grid-cols-3 lg:grid-cols-[repeat(auto-fit,minmax(150px,1fr))]">
      {cells.map(([l, v]) => (
        <div key={l} className="border-b border-r border-border px-4 py-3 last:border-r-0">
          <dt className="text-xs text-muted">{l}</dt>
          <dd className="num mt-0.5 font-[family-name:var(--font-display)] text-lg font-bold">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function Chart({ b }: { b: Breakdown }) {
  if (!b.rows.length)
    return (
      <p className="py-10 text-center text-sm text-muted">Belum ada penjualan di periode dan filter ini.</p>
    );
  if (b.by === 'day')
    return (
      <DailyBars
        label="Penjualan per hari"
        height={180}
        points={b.rows.map((r) => ({
          date: r.key,
          value: r.sales,
          detail: [
            ['Pesanan', r.orders],
            ...(r.refunds ? ([['Refund', r.refunds]] as [string, number][]) : []),
          ],
        }))}
      />
    );
  if (TIME.includes(b.by))
    return (
      <Columns
        label={chartTitle(b.by)}
        height={170}
        points={b.rows.map((r) => ({
          key: r.key,
          label: rowLabel(b.by, r),
          value: r.sales,
          detail: `${r.orders} pesanan`,
        }))}
      />
    );
  const rows = b.rows.slice(0, 12);
  return (
    <>
      <ShareBars
        label={chartTitle(b.by)}
        items={rows.map((r) => ({
          key: r.key,
          label: rowLabel(b.by, r),
          value: r.sales,
          sub: `${pctPlain(r.share === null ? null : r.share * 100)} · ${r.orders} pesanan${r.qty !== null ? ` · ${r.qty} porsi` : ''}`,
        }))}
      />
      {b.rows.length > 12 && (
        <p className="mt-3 text-xs text-muted">
          12 teratas dari {b.rows.length}. Semua ada di tabel di bawah.
        </p>
      )}
    </>
  );
}

function BreakdownTable({ b }: { b: Breakdown }) {
  const item = b.by === 'product' || b.by === 'category';
  const pay = b.by === 'payment';
  const refunds = !item && b.rows.some((r) => r.refunds !== null);
  const head = DIMENSIONS.find(([k]) => k === b.by)![1];
  const Row = ({ r, total }: { r: BreakdownRow; total?: boolean }) => (
    <tr
      className={cn(
        'border-b border-border last:border-0',
        total && 'border-t-2 border-t-edge bg-surface-2 font-bold',
      )}
    >
      <th scope="row" className="px-4 py-2.5 text-left font-medium">
        {total ? 'Total' : rowLabel(b.by, r)}
        {!total &&
          item &&
          r.costCoverage !== undefined &&
          r.costCoverage !== null &&
          r.costCoverage < 1 &&
          r.cost !== null && (
            <span
              className="ml-1.5 text-[11px] font-normal text-muted"
              title="Sebagian porsi belum punya HPP; sisanya diperkirakan dengan HPP rata-rata porsi yang ada."
            >
              HPP {Math.round(r.costCoverage * 100)}% tercatat
            </span>
          )}
      </th>
      <td className="px-3 py-2.5 text-right tabular-nums">{num(r.orders)}</td>
      {item && <td className="px-3 py-2.5 text-right tabular-nums">{num(r.qty)}</td>}
      {pay ? (
        <>
          <td className="px-3 py-2.5 text-right tabular-nums">{rp(r.sales)}</td>
          <td className="px-3 py-2.5 text-right tabular-nums">{r.refunds ? `−${rp(r.refunds)}` : '—'}</td>
          <td className="px-3 py-2.5 text-right tabular-nums">{rp(r.netSales ?? r.sales)}</td>
        </>
      ) : (
        <>
          <td className="px-3 py-2.5 text-right tabular-nums">{rp(r.gross)}</td>
          <td className="px-3 py-2.5 text-right tabular-nums">{r.discounts ? `−${rp(r.discounts)}` : '—'}</td>
          <td className="px-3 py-2.5 text-right font-semibold tabular-nums">{rp(r.sales)}</td>
          {refunds && (
            <>
              <td className="px-3 py-2.5 text-right tabular-nums">{r.refunds ? `−${rp(r.refunds)}` : '—'}</td>
              <td className="px-3 py-2.5 text-right tabular-nums">
                {r.netSales === null ? '—' : rp(r.netSales)}
              </td>
            </>
          )}
          {item && (
            <>
              <td className="px-3 py-2.5 text-right tabular-nums">{r.cost === null ? '—' : rp(r.cost)}</td>
              <td className="px-3 py-2.5 text-right tabular-nums">
                {r.margin === null ? '—' : rp(r.margin)}
              </td>
            </>
          )}
        </>
      )}
      <td className="px-4 py-2.5 text-right tabular-nums text-muted">
        {total ? '100%' : pctPlain(r.share === null ? null : r.share * 100)}
      </td>
    </tr>
  );
  return (
    <div className="overflow-x-auto rounded-lg border border-border bg-surface">
      <table className="w-full min-w-[720px] text-sm">
        <caption className="sr-only">Rincian penjualan per {head.toLowerCase()}</caption>
        <thead>
          <tr className="border-b border-border bg-surface-2 text-xs text-muted">
            <th scope="col" className="px-4 py-2.5 text-left font-semibold">
              {head}
            </th>
            <th scope="col" className="px-3 py-2.5 text-right font-semibold">
              Pesanan
            </th>
            {item && (
              <th scope="col" className="px-3 py-2.5 text-right font-semibold">
                Porsi
              </th>
            )}
            {pay ? (
              <>
                <th scope="col" className="px-3 py-2.5 text-right font-semibold">
                  Diterima
                </th>
                <th scope="col" className="px-3 py-2.5 text-right font-semibold">
                  Refund
                </th>
                <th scope="col" className="px-3 py-2.5 text-right font-semibold">
                  Bersih
                </th>
              </>
            ) : (
              <>
                <th scope="col" className="px-3 py-2.5 text-right font-semibold">
                  Kotor
                </th>
                <th scope="col" className="px-3 py-2.5 text-right font-semibold">
                  Diskon
                </th>
                <th scope="col" className="px-3 py-2.5 text-right font-semibold">
                  Penjualan
                </th>
                {refunds && (
                  <>
                    <th scope="col" className="px-3 py-2.5 text-right font-semibold">
                      Refund
                    </th>
                    <th scope="col" className="px-3 py-2.5 text-right font-semibold">
                      Bersih
                    </th>
                  </>
                )}
                {item && (
                  <>
                    <th scope="col" className="px-3 py-2.5 text-right font-semibold">
                      HPP
                    </th>
                    <th scope="col" className="px-3 py-2.5 text-right font-semibold">
                      Laba kotor
                    </th>
                  </>
                )}
              </>
            )}
            <th scope="col" className="px-4 py-2.5 text-right font-semibold">
              Bagian
            </th>
          </tr>
        </thead>
        <tbody>
          {b.rows.map((r) => (
            <Row key={r.key} r={r} />
          ))}
          {!b.rows.length && (
            <tr>
              <td colSpan={12} className="px-4 py-10 text-center text-muted">
                Tidak ada data.
              </td>
            </tr>
          )}
        </tbody>
        {b.rows.length > 1 && (
          <tfoot>
            <Row r={b.totals} total />
          </tfoot>
        )}
      </table>
    </div>
  );
}
