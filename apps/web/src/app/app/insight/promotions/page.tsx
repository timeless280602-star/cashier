'use client';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { filterQuery, num, pctPlain, type PromotionsReport } from '@/lib/insight';
import { rp } from '@/lib/sales';
import { ShareBars } from '@/components/insight/charts';
import { FilterBar, Panel, useInsight, useInsightExport } from '@/components/insight/insight-shell';
import { Badge, ErrorState, Skeleton } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

const KIND: Record<string, string> = {
  item_percent: '% per menu',
  item_amount: 'Potongan per menu',
  order_percent: '% per pesanan',
  order_amount: 'Potongan per pesanan',
  buy_x_get_y: 'Beli X gratis Y',
};

/** Promo: what each promotion and points reward gave away, and whether orders with a promo are bigger. */
export default function PromotionsPage() {
  const { filter } = useInsight();
  const q = useQuery({
    queryKey: ['insight-promos', filter],
    queryFn: () => api.get<PromotionsReport>(`/insight/promotions?${filterQuery(filter)}`),
    placeholderData: (p) => p,
  });
  const p = q.data;
  useInsightExport({ ...filter, report: 'promotions' }, !p);
  return (
    <>
      <FilterBar />
      {q.isLoading || !p ? (
        q.error ? (
          <ErrorState message={q.error.message} onRetry={() => q.refetch()} />
        ) : (
          <Skeleton className="h-[480px] w-full" />
        )
      ) : (
        <div className={cn('grid gap-5', q.isFetching && 'opacity-70 transition-opacity')}>
          <div className="grid gap-4 lg:grid-cols-3">
            <Stat
              label="Total potongan promo & poin"
              value={rp(p.totalDiscount)}
              sub={`${pctPlain(p.promoShare)} pesanan memakai promo`}
            />
            <Compare label="Dengan promo" g={p.withPromo} />
            <Compare label="Tanpa promo" g={p.without} />
          </div>
          <p className="-mt-2 text-xs text-muted">
            Rata-rata sebelum diskon membandingkan besar keranjang; pesanan dengan promo bisa lebih besar
            karena syarat minimum belanja. Ini korelasi, bukan bukti promo menaikkan belanja.
          </p>
          <Panel id="promo-rank" title="Potongan per promo" sub="Dari yang paling banyak memberi potongan.">
            <ShareBars
              label="Potongan per promo"
              emptyText="Tidak ada promo terpakai di periode ini."
              items={p.rows.map((r) => ({
                key: `${r.source}:${r.key}`,
                label: r.name,
                value: r.discount,
                sub: `${num(r.orders)} pesanan · ${pctPlain(r.discountRate)} dari nilai kotor`,
              }))}
            />
          </Panel>
          {p.rows.length > 0 && (
            <div className="overflow-x-auto rounded-lg border border-border bg-surface">
              <table className="w-full min-w-[760px] text-sm">
                <caption className="sr-only">Efektivitas promo</caption>
                <thead>
                  <tr className="border-b border-border bg-surface-2 text-xs text-muted">
                    {[
                      'Promo',
                      'Jenis',
                      'Pesanan',
                      'Voucher',
                      'Potongan',
                      'Penjualan',
                      'Rata-rata/pesanan',
                      'Potongan / kotor',
                    ].map((h, i) => (
                      <th
                        key={h}
                        scope="col"
                        className={cn(
                          'px-3 py-2.5 font-semibold first:pl-4 last:pr-4',
                          i < 2 ? 'text-left' : 'text-right',
                        )}
                      >
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {p.rows.map((r) => (
                    <tr key={`${r.source}:${r.key}`} className="border-b border-border last:border-0">
                      <th scope="row" className="py-2.5 pl-4 pr-3 text-left font-medium">
                        {r.name}
                      </th>
                      <td className="px-3 py-2.5">
                        {r.source === 'reward' ? (
                          <Badge tone="info">Tukar poin</Badge>
                        ) : (
                          <span className="text-muted">{KIND[r.kind] ?? r.kind}</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{num(r.orders)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">
                        {r.vouchers ? num(r.vouchers) : '—'}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums">−{rp(r.discount)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{rp(r.sales)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{rp(r.aov)}</td>
                      <td className="py-2.5 pl-3 pr-4 text-right tabular-nums">{pctPlain(r.discountRate)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-lg border border-border bg-surface px-5 py-4">
      <p className="text-xs text-muted">{label}</p>
      <p className="num mt-1 font-[family-name:var(--font-display)] text-2xl font-bold">{value}</p>
      {sub && <p className="mt-1 text-xs text-muted">{sub}</p>}
    </div>
  );
}

function Compare({ label, g }: { label: string; g: PromotionsReport['withPromo'] }) {
  return (
    <div className="rounded-lg border border-border bg-surface px-5 py-4">
      <p className="text-xs font-semibold text-muted">{label}</p>
      <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5 text-sm">
        <dt className="text-muted">Pesanan</dt>
        <dd className="text-right tabular-nums">{num(g.orders)}</dd>
        <dt className="text-muted">Rata-rata sebelum diskon</dt>
        <dd className="text-right font-semibold tabular-nums">{rp(g.grossAov)}</dd>
        <dt className="text-muted">Rata-rata dibayar</dt>
        <dd className="text-right tabular-nums">{rp(g.aov)}</dd>
      </dl>
    </div>
  );
}
