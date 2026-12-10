'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpenCheck, CalendarClock, Search } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { api } from '@/lib/api';
import { can, useMe, useRevealOnNarrow } from '@/lib/hooks';
import { ORDER_TYPE_LABEL, rp } from '@/lib/sales';
import { foodCostTone, pct, q, type InventoryItem, type StockLocation, type StockOverview } from '@/lib/stock';
import { OutletSelect, useOutletChoice } from '@/components/outlet-select';
import { RecipeEditor } from '@/components/recipes/editor';
import type { OptionGroupRecipes, RecipeDetail, RecipeListRow } from '@/components/recipes/types';
import { useItems } from '@/components/stock/dialogs';
import { Input, Select } from '@/components/ui/input';
import { Badge, EmptyState, ErrorState, Skeleton, TableSkeleton } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

const fmtWhen = (s: string) =>
  new Date(s).toLocaleString('id-ID', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

export default function RecipesPage() {
  const me = useMe();
  const { outletId, setOutletId, outlets } = useOutletChoice(me.data);
  const [tab, setTab] = useState<'menu' | 'options'>('menu');
  if (me.data && !can(me.data, 'recipes.manage'))
    return (
      <EmptyState
        title="Tidak ada akses resep"
        body="Minta owner menambahkan izin kelola resep ke role Anda."
      />
    );
  return (
    <>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-4 border-b border-border pb-4">
        <div>
          <h1 className="text-[26px] font-bold leading-tight md:text-[30px]">Resep & HPP</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted">
            Takaran bahan per menu. Setiap penjualan mengurangi stok sesuai resep yang berlaku saat pesanan
            dibuat. HPP memakai harga rata-rata stok outlet yang dipilih.
          </p>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <span className="font-semibold text-muted">HPP dari stok</span>
          <OutletSelect value={outletId} onChange={setOutletId} outlets={outlets} />
        </label>
      </div>
      <nav aria-label="Jenis resep" className="mb-5 flex gap-1 border-b border-border">
        {(
          [
            ['menu', 'Menu'],
            ['options', 'Pilihan tambahan'],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            aria-current={tab === k ? 'page' : undefined}
            onClick={() => setTab(k)}
            className={cn(
              '-mb-px min-h-11 border-b-[3px] px-3 text-sm font-semibold',
              tab === k ? 'border-copper text-text' : 'border-transparent text-muted hover:text-text',
            )}
          >
            {label}
          </button>
        ))}
      </nav>
      {outletId ? (
        tab === 'menu' ? (
          <MenuRecipes outletId={outletId} />
        ) : (
          <OptionRecipes outletId={outletId} />
        )
      ) : (
        <Skeleton className="h-64 w-full" />
      )}
    </>
  );
}

/**
 * Cost per base unit as the outlet's stock values it (moving average), so the editor's line costs match the
 * list. Falls back to the item's standard cost when the person cannot read stock or nothing was received yet.
 */
function useCostOf(outletId: string, lines: { itemId: string; unitCost: number }[] = []) {
  const me = useMe();
  const canStock = can(me.data, 'inventory.read');
  const locs = useQuery({ queryKey: ['stock-locations'], queryFn: () => api.get<StockLocation[]>('/inventory/locations'), enabled: canStock });
  const loc = locs.data?.find((l) => l.outletId === outletId);
  const stock = useQuery({
    queryKey: ['stock', loc?.id],
    queryFn: () => api.get<StockOverview>(`/inventory/stock?locationId=${loc!.id}`),
    enabled: !!loc,
  });
  return (it: InventoryItem) =>
    lines.find((l) => l.itemId === it.id)?.unitCost ?? stock.data?.items.find((r) => r.id === it.id)?.avgCost ?? it.standardCost;
}

function MenuRecipes({ outletId }: { outletId: string }) {
  const list = useQuery({
    queryKey: ['recipes', outletId],
    queryFn: () => api.get<RecipeListRow[]>(`/recipes?outletId=${outletId}`),
  });
  const [sel, setSel] = useState<string | null>(null);
  const panelRef = useRevealOnNarrow<HTMLDivElement>(sel);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'missing' | 'high'>('all');
  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    return (list.data ?? []).filter(
      (r) =>
        (!s || r.name.toLowerCase().includes(s)) &&
        (filter === 'all' || (filter === 'missing' ? !r.recipe : (r.foodCostBp ?? 0) > 3500)),
    );
  }, [list.data, search, filter]);
  const missing = list.data?.filter((r) => !r.recipe).length ?? 0;
  const high = list.data?.filter((r) => (r.foodCostBp ?? 0) > 3500).length ?? 0;
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
            aria-hidden
          />
          <Input
            className="w-56 pl-9"
            placeholder="Cari menu"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Cari menu"
          />
        </div>
        <div className="flex rounded-md border border-border p-0.5" role="group" aria-label="Saring menu">
          {(
            [
              ['all', 'Semua'],
              ['missing', `Belum ada resep (${missing})`],
              ['high', `Food cost > 35% (${high})`],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              aria-pressed={filter === k}
              onClick={() => setFilter(k)}
              className={cn(
                'min-h-9 rounded px-3 text-sm font-semibold',
                filter === k ? 'bg-select text-text' : 'text-muted hover:text-text',
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_520px] 2xl:grid-cols-[minmax(0,1fr)_600px]">
        <div className="overflow-x-auto rounded-lg border border-border bg-surface">
          {list.isLoading ? (
            <TableSkeleton cols={5} />
          ) : list.error ? (
            <ErrorState message={list.error.message} onRetry={() => list.refetch()} />
          ) : !rows.length ? (
            <EmptyState
              icon={<BookOpenCheck className="h-8 w-8" />}
              title={list.data?.length ? 'Tidak ada yang cocok' : 'Belum ada menu'}
              body={
                list.data?.length ? 'Ubah saringan atau kata pencarian.' : 'Tambahkan menu di Katalog dulu.'
              }
            />
          ) : (
            <table className="w-full min-w-[480px] text-sm">
              <thead>
                <tr className="bg-surface-2 text-left text-xs text-muted">
                  <th className="px-4 py-2.5 font-semibold">Menu</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Harga</th>
                  <th className="whitespace-nowrap px-3 py-2.5 text-right font-semibold">HPP dine-in · bawa</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Food cost</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map((r) => (
                  <tr
                    key={r.id}
                    className={cn('cursor-pointer', sel === r.id ? 'bg-select' : 'hover:bg-surface-2')}
                    onClick={() => setSel(r.id)}
                  >
                    <td className={cn('px-4 py-2.5', sel === r.id && 'shadow-[inset_3px_0_0_var(--copper)]')}>
                      <button
                        className="text-left font-semibold hover:underline"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSel(r.id);
                        }}
                      >
                        {r.name}
                      </button>
                      <p className="text-xs text-muted">
                        {r.category ?? 'Tanpa kategori'}
                        {r.recipe ? ` · v${r.recipe.version}, ${r.recipe.lines} bahan` : ''}
                        {r.defaults.length ? ` · ${r.defaults.join(', ')}` : ''}
                      </p>
                      {!r.recipe && <span title="Penjualan menu ini tidak mengurangi stok"><Badge tone="warning">Belum ada resep</Badge></span>}
                      {r.scheduled && (
                        <span className="ml-1 inline-flex items-center gap-1 text-xs text-info-text">
                          <CalendarClock className="h-3.5 w-3.5" aria-hidden /> perubahan terjadwal
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">{rp(r.price)}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">
                      {r.cost.dineIn === null ? (
                        '—'
                      ) : (
                        <>
                          {rp(r.cost.dineIn)}
                          <span className="block text-xs text-muted">
                            {r.cost.takeaway === r.cost.dineIn ? 'sama untuk bawa' : `${rp(r.cost.takeaway ?? 0)} bawa`}
                          </span>
                        </>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      {r.foodCostBp === null ? (
                        '—'
                      ) : (
                        <Badge tone={foodCostTone(r.foodCostBp)}>{pct(r.foodCostBp)}</Badge>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="border-t border-border px-4 py-2.5 text-xs text-muted">
            HPP di daftar memakai pilihan bawaan menu. Food cost = HPP tertinggi (dine-in/takeaway) ÷ harga.
            Hijau ≤ 35%, kuning ≤ 45%.
          </p>
        </div>
        <div ref={panelRef} className="scroll-mt-4 xl:sticky xl:top-4">
          {sel ? (
            <ProductPanel key={sel + outletId} productId={sel} outletId={outletId} />
          ) : (
            <div className="hidden rounded-lg border border-dashed border-border p-6 text-sm text-muted xl:block">
              Pilih menu untuk mengatur resepnya.
            </div>
          )}
        </div>
      </div>
    </>
  );
}

function ProductPanel({ productId, outletId }: { productId: string; outletId: string }) {
  const qc = useQueryClient();
  const d = useQuery({
    queryKey: ['recipe', productId, outletId],
    queryFn: () => api.get<RecipeDetail>(`/recipes/products/${productId}?outletId=${outletId}`),
  });
  const [view, setView] = useState<'edit' | 'variants' | 'history'>('edit');
  const [seed, setSeed] = useState<{
    v: number;
    lines: RecipeDetail['lines'] | RecipeDetail['versions'][number]['lines'];
  } | null>(null);
  const items = useItems();
  const costOf = useCostOf(outletId, d.data?.lines);
  if (d.isLoading) return <Skeleton className="h-96 w-full" />;
  if (d.error || !d.data)
    return <ErrorState message={d.error?.message ?? 'Gagal memuat'} onRetry={() => d.refetch()} />;
  const r = d.data;
  const options = r.groups.flatMap((g) => g.options.map((o) => ({ id: o.id, name: o.name, group: g.name })));
  const scheduled = r.versions.filter((v) => v.state === 'scheduled');
  const startLines = seed?.lines ?? r.lines;
  return (
    <aside className="rounded-lg border border-border bg-surface" aria-label={`Resep ${r.product.name}`}>
      <div className="border-b border-border p-5">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="text-lg font-bold">{r.product.name}</h2>
            <p className="text-sm text-muted">
              Harga dasar {rp(r.product.price)}
              {r.current
                ? ` · resep v${r.current.version} sejak ${fmtWhen(r.current.effectiveFrom)}`
                : ' · belum ada resep'}
            </p>
          </div>
          {r.variants[0] && r.variants[0].foodCostBp !== null && (
            <Badge tone={foodCostTone(r.variants[0].foodCostBp)}>{pct(r.variants[0].foodCostBp)}</Badge>
          )}
        </div>
        {scheduled.map((v) => (
          <p
            key={v.id}
            className="mt-2 flex items-center gap-1.5 rounded-md bg-info-bg px-3 py-2 text-sm text-info-text"
          >
            <CalendarClock className="h-4 w-4 shrink-0" aria-hidden /> v{v.version} berlaku{' '}
            {fmtWhen(v.effectiveFrom)}
            {v.note ? ` · ${v.note}` : ''}
          </p>
        ))}
      </div>
      <div className="flex gap-1 border-b border-border px-5" role="tablist">
        {(
          [
            ['edit', 'Resep'],
            ['variants', `HPP per varian (${r.variants.length})`],
            ['history', `Riwayat (${r.versions.length})`],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            role="tab"
            aria-selected={view === k}
            onClick={() => setView(k)}
            className={cn(
              '-mb-px min-h-10 border-b-2 px-2 text-sm font-semibold',
              view === k ? 'border-copper text-text' : 'border-transparent text-muted hover:text-text',
            )}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="p-5">
        {view === 'edit' &&
          (items.data && !items.data.length ? (
            <EmptyState
              title="Belum ada bahan"
              body="Tambahkan bahan di Stok → Bahan sebelum menulis resep."
              action={
                <Link className="text-sm font-semibold text-primary-text underline" href="/app/stock/items">
                  Buka daftar bahan
                </Link>
              }
            />
          ) : (
            <>
              {seed && (
                <p className="mb-3 rounded-md bg-surface-2 px-3 py-2 text-sm">
                  Disalin dari v{seed.v}. Simpan untuk menjadikannya versi baru.{' '}
                  <button className="font-semibold underline" onClick={() => setSeed(null)}>
                    Batal
                  </button>
                </p>
              )}
              <RecipeEditor
                key={(seed ? `seed${seed.v}` : 'cur') + (r.current?.id ?? 'none')}
                endpoint={`/recipes/products/${productId}`}
                initial={startLines}
                options={options}
                costOf={costOf}
                title={`Resep ${r.product.name}`}
                onSaved={() => {
                  setSeed(null);
                  qc.invalidateQueries({ queryKey: ['recipe', productId] });
                  qc.invalidateQueries({ queryKey: ['recipes'] });
                }}
              />
            </>
          ))}
        {view === 'variants' &&
          (r.variants.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted">
                    <th className="py-2 pr-2 font-semibold">Varian</th>
                    <th className="px-2 py-2 text-right font-semibold">Harga</th>
                    <th className="px-2 py-2 text-right font-semibold">{ORDER_TYPE_LABEL.dine_in}</th>
                    <th className="px-2 py-2 text-right font-semibold">{ORDER_TYPE_LABEL.takeaway}</th>
                    <th className="py-2 pl-2 text-right font-semibold">Food cost</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {r.variants.map((v, i) => (
                    <tr key={i}>
                      <td className="py-2 pr-2">
                        {v.options.length ? v.options.join(' · ') : 'Tanpa pilihan'}
                      </td>
                      <td className="px-2 py-2 text-right tabular-nums">{rp(v.price)}</td>
                      <td className="px-2 py-2 text-right tabular-nums">{rp(v.dineIn)}</td>
                      <td className="px-2 py-2 text-right tabular-nums">{rp(v.takeaway)}</td>
                      <td className="py-2 pl-2 text-right">
                        <Badge tone={foodCostTone(v.foodCostBp)}>{pct(v.foodCostBp)}</Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-3 text-xs text-muted">
                Dihitung dari resep yang berlaku sekarang, termasuk resep pilihan tambahan. Pilihan multi
                (topping) tidak ikut dikombinasikan.
              </p>
            </div>
          ) : (
            <p className="text-sm text-muted">Simpan resep dulu untuk melihat HPP per varian.</p>
          ))}
        {view === 'history' &&
          (r.versions.length ? (
            <ol className="space-y-3">
              {r.versions.map((v) => (
                <li key={v.id} className="rounded-md border border-border p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-semibold">v{v.version}</span>
                    <Badge
                      tone={v.state === 'current' ? 'success' : v.state === 'scheduled' ? 'info' : 'neutral'}
                    >
                      {v.state === 'current' ? 'Berlaku' : v.state === 'scheduled' ? 'Terjadwal' : 'Lama'}
                    </Badge>
                    <span className="text-xs text-muted">
                      {fmtWhen(v.effectiveFrom)} · {v.createdBy ?? '—'}
                    </span>
                    {v.state !== 'current' && (
                      <button
                        className="ml-auto text-sm font-semibold text-primary-text underline"
                        onClick={() => {
                          setSeed({ v: v.version, lines: v.lines });
                          setView('edit');
                        }}
                      >
                        Salin ke editor
                      </button>
                    )}
                  </div>
                  {v.note && <p className="mt-1 text-sm text-muted">{v.note}</p>}
                  <ul className="mt-2 grid grid-cols-2 gap-x-4 gap-y-0.5 text-sm">
                    {v.lines.map((l, i) => (
                      <li key={i} className="flex justify-between gap-2">
                        <span className="truncate">{l.name}</span>
                        <span className="tabular-nums text-muted">{q(l.qty, l.unit, false)}</span>
                      </li>
                    ))}
                    {!v.lines.length && <li className="text-muted">Tanpa bahan</li>}
                  </ul>
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-sm text-muted">Belum ada versi resep.</p>
          ))}
      </div>
    </aside>
  );
}

function OptionRecipes({ outletId }: { outletId: string }) {
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: ['recipes', 'options', outletId],
    queryFn: () => api.get<OptionGroupRecipes[]>(`/recipes/options?outletId=${outletId}`),
  });
  const [sel, setSel] = useState<string | null>(null);
  const panelRef = useRevealOnNarrow<HTMLDivElement>(sel);
  const [group, setGroup] = useState('');
  const groups = (list.data ?? []).filter((g) => g.options.length && (!group || g.id === group));
  const current =
    list.data?.flatMap((g) => g.options.map((o) => ({ ...o, group: g.name }))).find((o) => o.id === sel) ??
    null;
  const costOf = useCostOf(outletId);
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Select
          className="w-56"
          value={group}
          onChange={(e) => setGroup(e.target.value)}
          aria-label="Grup pilihan"
        >
          <option value="">Semua grup pilihan</option>
          {list.data?.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </Select>
        <p className="max-w-2xl text-sm text-muted">
          Resep pilihan ditambahkan ke resep menu apa pun yang memilihnya, mis. Extra shot menambah 18 g kopi,
          Oat milk menambah 150 ml susu oat.
        </p>
      </div>
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_520px]">
        <div className="overflow-hidden rounded-lg border border-border bg-surface">
          {list.isLoading ? (
            <TableSkeleton cols={4} />
          ) : list.error ? (
            <ErrorState message={list.error.message} onRetry={() => list.refetch()} />
          ) : !groups.length ? (
            <EmptyState
              title="Belum ada pilihan tambahan"
              body="Buat grup pilihan (ukuran, susu, topping) di Katalog."
            />
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-surface-2 text-left text-xs text-muted">
                  <th className="px-4 py-2.5 font-semibold">Pilihan</th>
                  <th className="px-3 py-2.5 font-semibold">Resep</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Tambahan harga</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Tambahan HPP</th>
                </tr>
              </thead>
              {groups.map((g) => (
                <tbody key={g.id} className="divide-y divide-border border-t border-border">
                  <tr className="bg-surface-2/60">
                    <th
                      colSpan={4}
                      scope="rowgroup"
                      className="px-4 py-1.5 text-left text-xs font-semibold uppercase tracking-wide text-muted"
                    >
                      {g.name}
                    </th>
                  </tr>
                  {g.options.map((o) => (
                    <tr
                      key={o.id}
                      className={cn('cursor-pointer', sel === o.id ? 'bg-select' : 'hover:bg-surface-2')}
                      onClick={() => setSel(o.id)}
                    >
                      <td
                        className={cn(
                          'px-4 py-2.5 font-semibold',
                          sel === o.id && 'shadow-[inset_3px_0_0_var(--copper)]',
                        )}
                      >
                        <button
                          className="text-left hover:underline"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSel(o.id);
                          }}
                        >
                          {o.name}
                        </button>
                      </td>
                      <td className="px-3 py-2.5 text-muted">
                        {o.recipe
                          ? o.recipe.lines.map((l) => `${l.name} ${q(l.qty, l.unit, false)}`).join(', ')
                          : '—'}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums">
                        {o.priceDelta ? `+${rp(o.priceDelta)}` : '—'}
                      </td>
                      <td className="px-4 py-2.5 text-right tabular-nums">
                        {o.cost ? `+${rp(o.cost)}` : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>
          )}
        </div>
        <div ref={panelRef} className="scroll-mt-4 xl:sticky xl:top-4">
          {current ? (
            <aside
              className="rounded-lg border border-border bg-surface"
              aria-label={`Resep pilihan ${current.name}`}
            >
              <div className="border-b border-border p-5">
                <h2 className="text-lg font-bold">{current.name}</h2>
                <p className="text-sm text-muted">
                  {current.group}
                  {current.recipe
                    ? ` · v${current.recipe.version} sejak ${fmtWhen(current.recipe.effectiveFrom)}`
                    : ' · tanpa bahan tambahan'}
                </p>
              </div>
              <div className="p-5">
                <RecipeEditor
                  key={current.id + (current.recipe?.versionId ?? '')}
                  endpoint={`/recipes/options/${current.id}`}
                  initial={current.recipe?.lines ?? []}
                  options={[]}
                  costOf={costOf}
                  title={`Resep ${current.name}`}
                  onSaved={() => qc.invalidateQueries({ queryKey: ['recipes'] })}
                />
                
              </div>
            </aside>
          ) : (
            <div className="hidden rounded-lg border border-dashed border-border p-6 text-sm text-muted xl:block">
              Pilih pilihan tambahan untuk mengatur bahannya.
            </div>
          )}
        </div>
      </div>
    </>
  );
}
