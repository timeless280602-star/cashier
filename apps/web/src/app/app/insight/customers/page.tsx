'use client';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { api } from '@/lib/api';
import { filterQuery, num, pctPlain, type CustomersReport } from '@/lib/insight';
import { can, useMe } from '@/lib/hooks';
import { rp } from '@/lib/sales';
import { ShareBars } from '@/components/insight/charts';
import { FilterBar, Panel, useInsight, useInsightExport } from '@/components/insight/insight-shell';
import { ErrorState, Skeleton } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

/** Pelanggan: members in the period, who came back, and how members compare with walk-in guests. */
export default function CustomersInsightPage() {
  const me = useMe();
  const { filter } = useInsight();
  const q = useQuery({
    queryKey: ['insight-customers', filter],
    queryFn: () => api.get<CustomersReport>(`/insight/customers?${filterQuery(filter)}`),
    placeholderData: (p) => p,
  });
  const c = q.data;
  const tiles: [string, string, string?][] = c
    ? [
        ['Member aktif', num(c.active), `${num(c.newMembers)} baru · ${num(c.returning)} kembali`],
        [
          'Retensi',
          pctPlain(c.retention.rate),
          c.retention.previousActive
            ? `${num(c.retention.kept)} dari ${num(c.retention.previousActive)} member periode lalu datang lagi`
            : 'Belum ada member di periode sebelumnya',
        ],
        ['Belanja berulang', pctPlain(c.repeatRate), 'Member yang datang 2 kali atau lebih'],
        ['Porsi member', pctPlain(c.memberShare), `${rp(c.memberSales)} dari penjualan`],
        ['Rata-rata member', rp(c.memberAov), `Tamu biasa ${rp(c.guestAov)}`],
      ]
    : [];
  useInsightExport({ ...filter, report: 'customers' }, !c);
  return (
    <>
      <FilterBar />
      {q.isLoading || !c ? (
        q.error ? (
          <ErrorState message={q.error.message} onRetry={() => q.refetch()} />
        ) : (
          <Skeleton className="h-[480px] w-full" />
        )
      ) : (
        <div className={cn('grid gap-5', q.isFetching && 'opacity-70 transition-opacity')}>
          <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
            {tiles.map(([l, v, s]) => (
              <div key={l} className="rounded-lg border border-border bg-surface px-4 py-3">
                <dt className="text-xs text-muted">{l}</dt>
                <dd className="num mt-1 font-[family-name:var(--font-display)] text-2xl font-bold">{v}</dd>
                {s && <dd className="mt-1 text-xs text-muted">{s}</dd>}
              </div>
            ))}
          </dl>
          <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
            <Panel
              id="freq-h"
              title="Seberapa sering member datang"
              sub="Jumlah member menurut kunjungan di periode ini."
            >
              <ShareBars
                label="Frekuensi kunjungan member"
                items={c.frequency.map((f) => ({
                  key: f.label,
                  label: f.label,
                  value: f.members,
                  text: `${num(f.members)} member`,
                }))}
              />
            </Panel>
            <Panel
              id="top-h"
              title="Member dengan belanja terbesar"
              action={
                can(me.data, 'customers.read') ? (
                  <Link
                    href="/app/customers"
                    className="text-xs font-semibold text-primary-text hover:underline"
                  >
                    Semua pelanggan
                  </Link>
                ) : undefined
              }
            >
              {c.top.length ? (
                <table className="w-full text-sm">
                  <caption className="sr-only">Member dengan belanja terbesar</caption>
                  <thead>
                    <tr className="border-b border-border text-xs text-muted">
                      <th scope="col" className="py-2 text-left font-semibold">
                        Member
                      </th>
                      <th scope="col" className="py-2 text-right font-semibold">
                        Kunjungan
                      </th>
                      <th scope="col" className="py-2 text-right font-semibold">
                        Belanja
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {c.top.map((t) => (
                      <tr key={t.customerId} className="border-b border-border last:border-0">
                        <th scope="row" className="py-2 text-left font-medium">
                          {can(me.data, 'customers.read') ? (
                            <Link href={`/app/customers?open=${t.customerId}`} className="hover:underline">
                              {t.name}
                            </Link>
                          ) : (
                            t.name
                          )}
                          <span className="block text-xs font-normal text-muted">
                            {[t.tier, t.phone].filter(Boolean).join(' · ') || '—'}
                          </span>
                        </th>
                        <td className="py-2 text-right tabular-nums">{num(t.orders)}</td>
                        <td className="py-2 text-right font-semibold tabular-nums">{rp(t.sales)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="py-8 text-center text-sm text-muted">
                  Belum ada member yang belanja di periode ini.
                </p>
              )}
            </Panel>
          </div>
        </div>
      )}
    </>
  );
}
