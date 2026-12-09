'use client';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  AlertTriangle,
  Boxes,
  CalendarClock,
  PackagePlus,
  PencilLine,
  Trash2,
  TrendingDown,
} from 'lucide-react';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useRevealOnNarrow } from '@/lib/hooks';
import { api } from '@/lib/api';
import { rp } from '@/lib/sales';
import {
  daysUntil,
  fmtDate,
  fmtTime,
  KIND_LABEL,
  parseQty,
  perUnit,
  q,
  sq,
  type ItemStock,
  type StockOverview,
  type StockRow, locLabel } from '@/lib/stock';
import { AdjustDialog, ReceiveDialog, useStockRefresh, WasteDialog } from '@/components/stock/dialogs';
import { useStock } from '@/components/stock/shell';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/input';
import { Badge, EmptyState, ErrorState, Skeleton, TableSkeleton } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

type Filter = 'all' | 'low' | 'negative' | 'expiring';

export default function StockPage() {
  const { locationId, location, perms } = useStock();
  const stock = useQuery({
    queryKey: ['stock', locationId],
    queryFn: () => api.get<StockOverview>(`/inventory/stock?locationId=${locationId}`),
    enabled: !!locationId,
    placeholderData: (p) => p,
  });
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState('');
  // a warehouse holds a few items; an outlet should see everything its recipes use, even at zero
  const [showEmpty, setShowEmpty] = useState<boolean | null>(null);
  const withEmpty = showEmpty ?? location?.kind !== 'warehouse';
  const [sel, setSel] = useState<string | null>(null);
  const panelRef = useRevealOnNarrow<HTMLDivElement>(sel);
  const [dialog, setDialog] = useState<
    | null
    | { k: 'receive'; itemId?: string }
    | {
        k: 'waste';
        preset?: { itemId: string; qty?: number; batchId?: string; batchCode?: string; reason?: string };
      }
  >(null);

  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    return (stock.data?.items ?? []).filter(
      (r) =>
        (filter === 'all' || r.flags[filter]) &&
        (withEmpty || filter !== 'all' || r.qty !== 0) &&
        (!kind || r.kind === kind) &&
        (!s || r.name.toLowerCase().includes(s) || r.sku.toLowerCase().includes(s)),
    );
  }, [stock.data, filter, search, kind, withEmpty]);
  useEffect(() => {
    if (!sel && rows[0] && typeof window !== 'undefined' && window.innerWidth >= 1280) setSel(rows[0].id);
  }, [rows, sel]);
  useEffect(() => {
    setSel(null);
    setShowEmpty(null);
  }, [locationId]);
  const emptyCount = stock.data?.items.filter((r) => r.qty === 0).length ?? 0;
  const t = stock.data?.totals;
  const name = location?.name ?? '';

  return (
    <>
      <div
        className="mb-4 flex flex-wrap items-stretch border-y border-border bg-surface"
        role="toolbar"
        aria-label="Saring stok"
      >
        {(
          [
            ['all', 'Semua bahan', t?.items, Boxes, ''],
            ['low', 'Perlu restock', t?.low, TrendingDown, 'text-warning-text'],
            ['negative', 'Minus', t?.negative, AlertTriangle, 'text-danger-text'],
            ['expiring', 'Kedaluwarsa ≤ 3 hari', t?.expiring, CalendarClock, 'text-warning-text'],
          ] as const
        ).map(([k, l, n, I, tone]) => (
          <button
            key={k}
            aria-pressed={filter === k}
            onClick={() => setFilter(k)}
            className={cn(
              'flex min-h-14 items-center gap-2.5 border-r border-border px-4 text-left text-sm',
              filter === k ? 'bg-select shadow-[inset_0_-3px_0_var(--copper)]' : 'hover:bg-surface-2',
            )}
          >
            <I className={cn('h-4 w-4', n ? tone : 'text-muted')} aria-hidden />
            <span className="font-semibold">{l}</span>
            <span
              className={cn(
                'min-w-6 rounded bg-surface-2 px-1.5 text-center font-bold tabular-nums',
                n && k !== 'all' ? tone : 'text-muted',
              )}
            >
              {n ?? '–'}
            </span>
          </button>
        ))}
        <div className="ml-auto flex flex-col justify-center px-4 py-2 text-right">
          <span className="text-xs text-muted">Nilai persediaan</span>
          <span className="text-lg font-bold tabular-nums">{t ? rp(t.value) : '—'}</span>
        </div>
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Input
          placeholder="Cari bahan atau kode"
          className="max-w-xs"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          aria-label="Cari bahan"
        />
        <Select
          className="w-40"
          value={kind}
          onChange={(e) => setKind(e.target.value)}
          aria-label="Jenis bahan"
        >
          <option value="">Semua jenis</option>
          {Object.entries(KIND_LABEL).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </Select>
        {emptyCount > 0 && (
          <label className="flex min-h-10 cursor-pointer items-center gap-2 text-sm text-muted">
            <input type="checkbox" checked={withEmpty} onChange={(e) => setShowEmpty(e.target.checked)} />
            Tampilkan bahan kosong ({emptyCount})
          </label>
        )}
        <div className="ml-auto flex flex-wrap gap-2">
          {perms.adjust && (
            <Button onClick={() => setDialog({ k: 'waste' })}>
              <Trash2 className="h-4 w-4" /> Catat waste
            </Button>
          )}
          {perms.receive && (
            <Button variant="primary" onClick={() => setDialog({ k: 'receive' })}>
              <PackagePlus className="h-4 w-4" /> Terima barang
            </Button>
          )}
        </div>
      </div>

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="overflow-hidden rounded-lg border border-border bg-surface">
          {stock.isLoading ? (
            <TableSkeleton cols={6} rows={8} />
          ) : stock.error ? (
            <ErrorState message={stock.error.message} onRetry={() => stock.refetch()} />
          ) : !stock.data?.items.length ? (
            <EmptyState
              icon={<Boxes className="h-8 w-8" />}
              title="Belum ada bahan"
              body="Daftarkan bahan baku dan kemasan dulu, lalu catat saldo awal."
              action={
                perms.manage && (
                  <Link href="/app/stock/items" className="font-semibold text-primary-text underline">
                    Tambah bahan
                  </Link>
                )
              }
            />
          ) : !rows.length ? (
            <EmptyState
              title="Tidak ada yang cocok"
              body={filter !== 'all' ? 'Bagus: tidak ada bahan di kategori ini.' : undefined}
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-surface-2 text-left text-xs text-muted">
                    <th className="px-4 py-2.5 font-semibold">Bahan</th>
                    <th className="whitespace-nowrap px-3 py-2.5 text-right font-semibold">Di rak</th>
                    <th className="whitespace-nowrap px-3 py-2.5 text-right font-semibold">Dipesan</th>
                    <th className="whitespace-nowrap px-3 py-2.5 text-right font-semibold">Tersedia</th>
                    <th className="whitespace-nowrap px-3 py-2.5 text-right font-semibold">Cukup</th>
                    <th className="whitespace-nowrap px-3 py-2.5 text-right font-semibold">Saran restock</th>
                    <th className="px-4 py-2.5 text-right font-semibold">Nilai</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {rows.map((r) => (
                    <Row key={r.id} r={r} selected={sel === r.id} onSelect={() => setSel(r.id)} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        <div ref={panelRef} className="scroll-mt-4 xl:sticky xl:top-4">
          {sel ? (
            <Inspector
              key={`${locationId}:${sel}`}
              itemId={sel}
              locationId={locationId}
              row={stock.data?.items.find((r) => r.id === sel)}
              onReceive={() => setDialog({ k: 'receive', itemId: sel })}
              onWaste={(preset) => setDialog({ k: 'waste', preset })}
            />
          ) : (
            <div className="hidden rounded-lg border border-dashed border-border p-6 text-sm text-muted xl:block">
              Pilih bahan untuk melihat lot, riwayat, dan batas restock.
            </div>
          )}
        </div>
      </div>

      {dialog?.k === 'receive' && (
        <ReceiveDialog
          locationId={locationId}
          locationName={name}
          presetItemId={dialog.itemId}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.k === 'waste' && (
        <WasteDialog
          locationId={locationId}
          locationName={name}
          preset={dialog.preset}
          onClose={() => setDialog(null)}
        />
      )}
    </>
  );
}

function Row({ r, selected, onSelect }: { r: StockRow; selected: boolean; onSelect: () => void }) {
  const exp = r.nextExpiry ? daysUntil(r.nextExpiry) : null;
  return (
    <tr
      className={cn('cursor-pointer', selected ? 'bg-select' : 'hover:bg-surface-2')}
      onClick={onSelect}
      aria-selected={selected}
    >
      <td className={cn('px-4 py-2.5', selected && 'shadow-[inset_3px_0_0_var(--copper)]')}>
        <button
          className="text-left font-semibold hover:underline"
          onClick={(e) => {
            e.stopPropagation();
            onSelect();
          }}
        >
          {r.name}
        </button>
        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted">
          <span className="font-mono">{r.sku}</span>
          {r.flags.negative && <Badge tone="danger">Minus</Badge>}
          {r.flags.expiring && exp !== null && (
            <Badge tone="warning">
              {exp < 0 ? 'Lewat kedaluwarsa' : exp === 0 ? 'Kedaluwarsa hari ini' : `Kedaluwarsa ${exp} hari`}
            </Badge>
          )}
        </div>
      </td>
      <td
        className={cn('whitespace-nowrap px-3 py-2.5 text-right tabular-nums', r.qty < 0 && 'font-semibold text-danger-text')}
      >
        {q(r.qty, r.unit)}
      </td>
      <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums text-muted">
        {r.reserved ? q(r.reserved, r.unit) : '—'}
      </td>
      <td
        className={cn(
          'whitespace-nowrap px-3 py-2.5 text-right font-semibold tabular-nums',
          r.available < 0 && 'text-danger-text',
        )}
      >
        {q(r.available, r.unit)}
      </td>
      <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums text-muted">
        {r.daysCover === null ? (
          '—'
        ) : r.daysCover === 0 ? (
          <span className="font-semibold text-danger-text">habis</span>
        ) : (
          `±${r.daysCover} hari`
        )}
      </td>
      <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">
        {r.suggestion !== null ? (
          <span className="font-semibold text-warning-text">+{q(r.suggestion, r.unit)}</span>
        ) : (
          <span className="text-muted">—</span>
        )}
      </td>
      <td className="whitespace-nowrap px-4 py-2.5 text-right tabular-nums">{rp(r.value)}</td>
    </tr>
  );
}

function Inspector({
  itemId,
  locationId,
  row,
  onReceive,
  onWaste,
}: {
  itemId: string;
  locationId: string;
  row?: StockRow;
  onReceive: () => void;
  onWaste: (p: {
    itemId: string;
    qty?: number;
    batchId?: string;
    batchCode?: string;
    reason?: string;
  }) => void;
}) {
  const { perms } = useStock();
  const d = useQuery({
    queryKey: ['item-stock', itemId, locationId],
    queryFn: () => api.get<ItemStock>(`/inventory/items/${itemId}/stock?locationId=${locationId}`),
  });
  const [adjust, setAdjust] = useState(false);
  if (d.isLoading)
    return (
      <div className="space-y-3 rounded-lg border border-border bg-surface p-5">
        <Skeleton className="h-6 w-40" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  if (d.error || !d.data)
    return <ErrorState message={d.error?.message ?? 'Tidak ditemukan'} onRetry={() => d.refetch()} />;
  const { item, balance, batches, movements, locations, rule } = d.data;
  const u = item.baseUnit;
  return (
    <aside aria-label={`Rincian ${item.name}`} className="rounded-lg border border-border bg-surface">
      <div className="border-b border-border p-5">
        <p className="text-xs text-muted">
          {KIND_LABEL[item.kind]} · <span className="font-mono">{item.sku}</span>
        </p>
        <h2 className="mt-0.5 text-lg font-bold">{item.name}</h2>
        <div className="mt-4 grid grid-cols-3 gap-3">
          <Fig
            label="Tersedia"
            value={q(row?.available ?? balance.qty, u)}
            strong
            danger={(row?.available ?? balance.qty) < 0}
          />
          <Fig label="Di rak" value={q(balance.qty, u)} />
          <Fig label="Dipesan" value={row?.reserved ? q(row.reserved, u) : '—'} />
        </div>
        <p className="mt-3 text-xs text-muted">
          HPP rata-rata <b className="tabular-nums text-text">{perUnit(balance.avgCost, u)}</b>
          {balance.costIsStandard && ' (harga standar, belum ada penerimaan)'}
          {row?.dailyUsage ? <> · pemakaian ±{q(row.dailyUsage, u)}/hari</> : null}
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          {perms.receive && (
            <Button size="sm" variant="primary" onClick={onReceive}>
              <PackagePlus className="h-4 w-4" /> Terima
            </Button>
          )}
          {perms.adjust && (
            <Button size="sm" onClick={() => onWaste({ itemId })}>
              <Trash2 className="h-4 w-4" /> Waste
            </Button>
          )}
          {perms.adjust && (
            <Button size="sm" variant="ghost" onClick={() => setAdjust(true)}>
              <PencilLine className="h-4 w-4" /> Koreksi
            </Button>
          )}
        </div>
      </div>

      {locations.length > 1 && (
        <Section title="Per lokasi">
          <ul className="divide-y divide-border text-sm">
            {locations.map((l) => (
              <li
                key={l.id}
                className={cn('flex justify-between py-1.5', l.id === locationId && 'font-semibold')}
              >
                <span>{locLabel(l)}</span>
                <span className="tabular-nums">{q(l.qty, u)}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {(item.trackBatches || batches.length > 0) && (
        <Section title="Lot terbuka" hint="Penjualan dan waste memakai lot yang paling cepat kedaluwarsa">
          {!batches.length ? (
            <p className="text-sm text-muted">Belum ada lot.</p>
          ) : (
            <ul className="divide-y divide-border text-sm">
              {batches.map((b) => {
                const days = b.expiresOn ? daysUntil(b.expiresOn) : null;
                return (
                  <li key={b.id} className="flex items-center gap-3 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="font-mono text-xs font-semibold">{b.code}</p>
                      <p className="text-xs text-muted">
                        {b.expiresOn ? `s/d ${fmtDate(b.expiresOn)}` : 'tanpa kedaluwarsa'}
                      </p>
                    </div>
                    {days !== null && days <= 3 && (
                      <Badge tone={days < 0 ? 'danger' : 'warning'}>
                        {days < 0 ? 'Lewat' : `${days} hari`}
                      </Badge>
                    )}
                    <span className="w-20 text-right tabular-nums">{q(b.qtyRemaining, u)}</span>
                    {perms.adjust && (
                      <button
                        className="text-xs font-semibold text-danger-text hover:underline"
                        onClick={() =>
                          onWaste({
                            itemId,
                            qty: b.qtyRemaining,
                            batchId: b.id,
                            batchCode: b.code,
                            reason: days !== null && days < 0 ? 'expired' : 'damaged',
                          })
                        }
                        aria-label={`Buang lot ${b.code}`}
                      >
                        Buang
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </Section>
      )}

      <RuleEditor
        key={JSON.stringify(rule)}
        itemId={itemId}
        locationId={locationId}
        unit={u}
        rule={rule}
        editable={perms.manage}
      />

      <Section
        title="Riwayat"
        action={
          <Link
            className="text-xs font-semibold text-primary-text hover:underline"
            href={`/app/stock/movements?itemId=${itemId}`}
          >
            Semua
          </Link>
        }
      >
        {!movements.length ? (
          <p className="text-sm text-muted">Belum ada pergerakan.</p>
        ) : (
          <ol className="divide-y divide-border text-sm">
            {movements.slice(0, 12).map((m) => (
              <li key={m.id} className="grid grid-cols-[1fr_auto] gap-x-3 py-1.5">
                <span className="truncate">
                  <span className="font-medium">{m.kindLabel}</span>
                  {m.source.label && <span className="text-muted"> · {m.source.label}</span>}
                </span>
                <span
                  className={cn(
                    'text-right font-semibold tabular-nums',
                    m.qty < 0 ? 'text-text' : 'text-success-text',
                  )}
                >
                  {sq(m.qty, u)}
                </span>
                <span className="text-xs text-muted">
                  {fmtTime(m.createdAt)}
                  {m.createdBy ? ` · ${m.createdBy}` : ''}
                </span>
                <span
                  className={cn(
                    'text-right text-xs tabular-nums',
                    m.qtyAfter < 0 ? 'text-danger-text' : 'text-muted',
                  )}
                >
                  saldo {q(m.qtyAfter, u)}
                </span>
              </li>
            ))}
          </ol>
        )}
      </Section>
      {adjust && (
        <AdjustDialog
          locationId={locationId}
          item={item}
          current={balance.qty}
          onClose={() => setAdjust(false)}
        />
      )}
    </aside>
  );
}

function Fig({
  label,
  value,
  strong,
  danger,
}: {
  label: string;
  value: string;
  strong?: boolean;
  danger?: boolean;
}) {
  return (
    <div>
      <p className="text-xs text-muted">{label}</p>
      <p
        className={cn(
          'tabular-nums',
          strong ? 'text-xl font-bold' : 'text-base font-semibold',
          danger && 'text-danger-text',
        )}
      >
        {value}
      </p>
    </div>
  );
}

function Section({
  title,
  hint,
  action,
  children,
}: {
  title: string;
  hint?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="border-b border-border p-5 last:border-b-0">
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <h3 className="text-sm font-bold">{title}</h3>
        {action}
      </div>
      {hint && <p className="-mt-1 mb-2 text-xs text-muted">{hint}</p>}
      {children}
    </section>
  );
}

function RuleEditor({
  itemId,
  locationId,
  unit,
  rule,
  editable,
}: {
  itemId: string;
  locationId: string;
  unit: StockRow['unit'];
  rule: ItemStock['rule'];
  editable: boolean;
}) {
  const refresh = useStockRefresh();
  const [rp_, setRp] = useState(rule ? String(rule.reorderPoint).replace('.', ',') : '');
  const [par, setPar] = useState(rule ? String(rule.parLevel).replace('.', ',') : '');
  const save = useMutation({
    mutationFn: () =>
      rp_ === '' && par === ''
        ? api.del(`/inventory/reorder-rules?locationId=${locationId}&itemId=${itemId}`)
        : api.put('/inventory/reorder-rules', {
            locationId,
            itemId,
            reorderPoint: parseQty(rp_) ?? 0,
            parLevel: parseQty(par) ?? 0,
          }),
    onSuccess: () => {
      toast.success('Batas restock disimpan');
      refresh();
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : 'Gagal menyimpan'),
  });
  const dirty =
    (rp_ || '') !== (rule ? String(rule.reorderPoint).replace('.', ',') : '') ||
    (par || '') !== (rule ? String(rule.parLevel).replace('.', ',') : '');
  if (!editable && !rule) return null;
  return (
    <Section
      title="Batas restock"
      hint="Di bawah titik pesan ulang, sistem menyarankan belanja sampai stok ideal."
    >
      {editable ? (
        <div className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
          <label className="text-xs font-semibold">
            Titik pesan ulang ({unit})
            <Input
              inputMode="decimal"
              className="mt-1 h-10 text-right tabular-nums"
              value={rp_}
              onChange={(e) => setRp(e.target.value)}
            />
          </label>
          <label className="text-xs font-semibold">
            Stok ideal ({unit})
            <Input
              inputMode="decimal"
              className="mt-1 h-10 text-right tabular-nums"
              value={par}
              onChange={(e) => setPar(e.target.value)}
            />
          </label>
          <Button
            size="sm"
            className="h-10"
            disabled={!dirty}
            loading={save.isPending}
            onClick={() => save.mutate()}
          >
            Simpan
          </Button>
        </div>
      ) : (
        <p className="text-sm tabular-nums">
          Pesan ulang di {q(rule!.reorderPoint, unit)}, sampai {q(rule!.parLevel, unit)}
        </p>
      )}
    </Section>
  );
}
