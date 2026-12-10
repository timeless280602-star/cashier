'use client';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '@/lib/api';
import { filterQuery, MENU_CLASS, num, pctPlain, type MenuClass, type MenuReport } from '@/lib/insight';
import { rp } from '@/lib/sales';
import { Delta, MenuMatrix } from '@/components/insight/charts';
import { FilterBar, Panel, useInsight, useInsightExport } from '@/components/insight/insight-shell';
import { Badge, ErrorState, Skeleton } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

const TONE: Record<MenuClass, 'success' | 'info' | 'warning' | 'neutral'> = {
  star: 'success',
  plowhorse: 'info',
  puzzle: 'warning',
  dog: 'neutral',
};
const ORDER: MenuClass[] = ['star', 'plowhorse', 'puzzle', 'dog'];
const ADVICE: Record<MenuClass, string> = {
  star: 'Pertahankan resep dan porsi, taruh di posisi utama menu.',
  plowhorse: 'Laku tapi untungnya tipis: cek HPP, porsi, atau naikkan harga sedikit.',
  puzzle: 'Untungnya bagus tapi jarang dipesan: promosikan, rekomendasikan kasir, perbaiki foto.',
  dog: 'Pertimbangkan ganti resep, gabung ke paket, atau hapus dari menu.',
};

/** Menu engineering: which items earn and which sell, from real portions and recipe cost. */
export default function MenuPage() {
  const { filter } = useInsight();
  const [picked, setPicked] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ['insight-menu', filter],
    queryFn: () => api.get<MenuReport>(`/insight/menu?${filterQuery(filter)}`),
    placeholderData: (p) => p,
  });
  const m = q.data;
  const sel = m?.items.find((i) => i.productId === picked) ?? null;
  useInsightExport({ ...filter, report: 'menu' }, !m);
  return (
    <>
      <FilterBar />
      {q.isLoading || !m ? (
        q.error ? (
          <ErrorState message={q.error.message} onRetry={() => q.refetch()} />
        ) : (
          <Skeleton className="h-[640px] w-full" />
        )
      ) : (
        <div className={cn('grid gap-5', q.isFetching && 'opacity-70 transition-opacity')}>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
            {ORDER.map((k) => (
              <div key={k} className="rounded-lg border border-border bg-surface px-4 py-3">
                <div className="flex items-center justify-between gap-2">
                  <Badge tone={TONE[k]}>{MENU_CLASS[k].label}</Badge>
                  <span className="num font-[family-name:var(--font-display)] text-2xl font-bold">
                    {m.counts[k]}
                  </span>
                </div>
                <p className="mt-2 text-xs text-muted">{MENU_CLASS[k].short}</p>
              </div>
            ))}
            <div className="rounded-lg border border-dashed border-edge bg-surface px-4 py-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-muted">Tanpa HPP</span>
                <span className="num font-[family-name:var(--font-display)] text-2xl font-bold">
                  {m.counts.noCost}
                </span>
              </div>
              <p className="mt-2 text-xs text-muted">
                Belum punya resep, jadi belum bisa dinilai.{' '}
                <Link href="/app/recipes" className="font-semibold text-primary-text hover:underline">
                  Isi resep
                </Link>
              </p>
            </div>
          </div>

          <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
            <Panel
              id="matrix-h"
              title="Matriks menu"
              sub={`Garis putus-putus: batas laku ${(m.popularityThreshold * 100).toLocaleString('id-ID', { maximumFractionDigits: 1 })}% dari semua porsi (70% dari bagian rata-rata) dan laba rata-rata ${rp(m.marginThreshold)} per porsi.`}
            >
              {m.items.some((i) => i.class) ? (
                <MenuMatrix
                  items={m.items}
                  popularity={m.popularityThreshold}
                  margin={m.marginThreshold}
                  picked={picked}
                  onPick={setPicked}
                />
              ) : (
                <p className="py-12 text-center text-sm text-muted">
                  Belum ada menu terjual yang punya HPP di periode ini.
                </p>
              )}
            </Panel>
            <Panel
              id="advice-h"
              title={sel ? sel.name : 'Cara membaca'}
              sub={sel ? (sel.category ?? undefined) : 'Klik titik untuk melihat satu menu.'}
            >
              {sel ? (
                <div className="space-y-3 text-sm">
                  {sel.class && <Badge tone={TONE[sel.class]}>{MENU_CLASS[sel.class].label}</Badge>}
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
                    <dt className="text-muted">Porsi</dt>
                    <dd className="text-right tabular-nums">{num(sel.qty)}</dd>
                    <dt className="text-muted">Penjualan</dt>
                    <dd className="text-right tabular-nums">{rp(sel.sales)}</dd>
                    <dt className="text-muted">HPP</dt>
                    <dd className="text-right tabular-nums">{sel.cost === null ? '—' : rp(sel.cost)}</dd>
                    <dt className="text-muted">Laba per porsi</dt>
                    <dd className="text-right font-semibold tabular-nums">
                      {sel.unitMargin === null ? '—' : rp(sel.unitMargin)}
                    </dd>
                    <dt className="text-muted">Margin</dt>
                    <dd className="text-right tabular-nums">{pctPlain(sel.marginPct)}</dd>
                  </dl>
                  <Delta value={sel.qtyChange} suffix="porsi vs periode sebelumnya" />
                  {sel.class && (
                    <p className="rounded-md bg-surface-2 px-3 py-2 text-sm">{ADVICE[sel.class]}</p>
                  )}
                  <button
                    type="button"
                    className="text-xs font-semibold text-primary-text hover:underline"
                    onClick={() => setPicked(null)}
                  >
                    Tutup
                  </button>
                </div>
              ) : (
                <ul className="space-y-3 text-sm">
                  {ORDER.map((k) => (
                    <li key={k}>
                      <Badge tone={TONE[k]}>{MENU_CLASS[k].label}</Badge>
                      <p className="mt-1 text-muted">{ADVICE[k]}</p>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          </div>

          <div className="overflow-x-auto rounded-lg border border-border bg-surface">
            <table className="w-full min-w-[900px] text-sm">
              <caption className="sr-only">Performa setiap menu</caption>
              <thead>
                <tr className="border-b border-border bg-surface-2 text-xs text-muted">
                  {[
                    'Menu',
                    'Porsi',
                    'Perubahan',
                    'Penjualan',
                    'HPP',
                    'Laba kotor',
                    'Margin',
                    'Laba/porsi',
                    'Kelas',
                  ].map((h, i) => (
                    <th
                      key={h}
                      scope="col"
                      className={cn(
                        'px-3 py-2.5 font-semibold first:pl-4 last:pr-4',
                        i === 0 || i === 8 ? 'text-left' : 'text-right',
                      )}
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {m.items.map((i) => (
                  <tr
                    key={i.productId}
                    className={cn(
                      'border-b border-border last:border-0',
                      picked === i.productId && 'bg-select',
                    )}
                    onClick={() => setPicked(i.productId)}
                  >
                    <th scope="row" className="py-2.5 pl-4 pr-3 text-left font-medium">
                      {i.name}
                      <span className="block text-xs font-normal text-muted">
                        {i.category ?? 'Tanpa kategori'}
                      </span>
                    </th>
                    <td className="px-3 py-2.5 text-right tabular-nums">{num(i.qty)}</td>
                    <td className="px-3 py-2.5 text-right">
                      <Delta value={i.qtyChange} suffix={null} />
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{rp(i.sales)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">
                      {i.cost === null ? '—' : rp(i.cost)}
                      {i.costCoverage !== null && i.costCoverage < 1 && i.cost !== null && (
                        <span className="block text-[11px] text-muted">
                          {Math.round(i.costCoverage * 100)}% tercatat
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums">
                      {i.margin === null ? '—' : rp(i.margin)}
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{pctPlain(i.marginPct)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">
                      {i.unitMargin === null ? '—' : rp(i.unitMargin)}
                    </td>
                    <td className="py-2.5 pl-3 pr-4">
                      {i.class ? (
                        <Badge tone={TONE[i.class]}>{MENU_CLASS[i.class].label}</Badge>
                      ) : (
                        <span className="text-xs text-muted">Tanpa HPP</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-edge bg-surface-2 font-bold">
                  <th scope="row" className="py-2.5 pl-4 pr-3 text-left">
                    Total
                  </th>
                  <td className="px-3 py-2.5 text-right tabular-nums">{num(m.totals.qty)}</td>
                  <td />
                  <td className="px-3 py-2.5 text-right tabular-nums">{rp(m.totals.sales)}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">
                    {m.totals.cost === null ? '—' : rp(m.totals.cost)}
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums">
                    {m.totals.margin === null ? '—' : rp(m.totals.margin)}
                  </td>
                  <td colSpan={3} />
                </tr>
              </tfoot>
            </table>
          </div>

          {m.unsold.length > 0 && (
            <Panel
              title={`${m.unsold.length} menu aktif tidak terjual`}
              sub="Tidak ada yang memesan di periode ini."
            >
              <ul className="flex flex-wrap gap-2">
                {m.unsold.map((u) => (
                  <li
                    key={u.productId}
                    className="rounded-full border border-border bg-raised px-3 py-1 text-sm"
                  >
                    {u.name} <span className="text-muted">· {rp(u.price)}</span>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </div>
      )}
    </>
  );
}
