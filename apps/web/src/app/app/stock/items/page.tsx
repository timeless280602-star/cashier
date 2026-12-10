'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Package, Plus, Search, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useRevealOnNarrow } from '@/lib/hooks';
import { api, ApiError } from '@/lib/api';
import { newKey, rp } from '@/lib/sales';
import {
  KIND_LABEL,
  parseQty,
  perUnit,
  q,
  UNIT_LABEL,
  unitChoices,
  type BaseUnit,
  type InventoryItem,
} from '@/lib/stock';
import { useStock } from '@/components/stock/shell';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/input';
import { Badge, EmptyState, ErrorState, TableSkeleton } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

export default function ItemsPage() {
  const { perms } = useStock();
  const [status, setStatus] = useState<'active' | 'archived' | 'all'>('active');
  const [search, setSearch] = useState('');
  const list = useQuery({
    queryKey: ['inv-items', status],
    queryFn: () => api.get<InventoryItem[]>(`/inventory/items?status=${status}`),
  });
  const [sel, setSel] = useState<string | 'new' | null>(null);
  const panelRef = useRevealOnNarrow<HTMLDivElement>(sel);
  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    return (list.data ?? []).filter(
      (i) => !s || i.name.toLowerCase().includes(s) || i.sku.toLowerCase().includes(s),
    );
  }, [list.data, search]);
  const current = sel === 'new' ? null : (list.data?.find((i) => i.id === sel) ?? null);

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
            aria-hidden
          />
          <Input
            className="w-64 pl-9"
            placeholder="Cari nama atau SKU"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Cari bahan"
          />
        </div>
        <Select
          className="w-40"
          value={status}
          onChange={(e) => setStatus(e.target.value as typeof status)}
          aria-label="Status bahan"
        >
          <option value="active">Aktif</option>
          <option value="archived">Diarsipkan</option>
          <option value="all">Semua</option>
        </Select>
        <p className="min-w-60 max-w-3xl flex-1 text-sm text-muted">
          Bahan berlaku di semua lokasi. Satuan dasar dipakai di buku besar; satuan lain hanya untuk input.
        </p>
        {perms.manage && (
          <Button variant="primary" className="ml-auto" onClick={() => setSel('new')}>
            <Plus className="h-4 w-4" /> Tambah bahan
          </Button>
        )}
      </div>
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_420px]">
        <div className="overflow-x-auto rounded-lg border border-border bg-surface">
          {list.isLoading ? (
            <TableSkeleton cols={5} />
          ) : list.error ? (
            <ErrorState message={list.error.message} onRetry={() => list.refetch()} />
          ) : !rows.length ? (
            <EmptyState
              icon={<Package className="h-8 w-8" />}
              title={search ? 'Tidak ada yang cocok' : 'Belum ada bahan'}
              body={search ? 'Coba kata lain.' : 'Tambahkan bahan baku dan kemasan yang dipakai di resep.'}
            />
          ) : (
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="bg-surface-2 text-left text-xs text-muted">
                  <th className="px-4 py-2.5 font-semibold">Bahan</th>
                  <th className="px-3 py-2.5 font-semibold">Jenis</th>
                  <th className="px-3 py-2.5 font-semibold">Satuan</th>
                  <th className="px-3 py-2.5 text-right font-semibold">HPP standar</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Dipakai di</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map((i) => (
                  <tr
                    key={i.id}
                    className={cn('cursor-pointer', sel === i.id ? 'bg-select' : 'hover:bg-surface-2')}
                    onClick={() => setSel(i.id)}
                  >
                    <td className={cn('px-4 py-2.5', sel === i.id && 'shadow-[inset_3px_0_0_var(--copper)]')}>
                      <button
                        className="text-left font-semibold hover:underline"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSel(i.id);
                        }}
                      >
                        {i.name}
                      </button>
                      <p className="text-xs text-muted">
                        <span className="font-mono">{i.sku}</span>
                        {i.trackBatches ? ' · lacak lot & kedaluwarsa' : ''}
                        {i.status === 'archived' ? ' · diarsipkan' : ''}
                      </p>
                    </td>
                    <td className="px-3 py-2.5">{KIND_LABEL[i.kind]}</td>
                    <td className="px-3 py-2.5">
                      {i.baseUnit}
                      {i.units.length > 0 && (
                        <span className="text-xs text-muted"> · {i.units.map((u) => u.name).join(', ')}</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums">
                      {i.standardCost ? perUnit(i.standardCost, i.baseUnit) : '—'}
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums text-muted">
                      {i.usedInRecipes ? `${i.usedInRecipes} resep` : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <div ref={panelRef} className="scroll-mt-4 xl:sticky xl:top-4">
          {sel === 'new' ? (
            <Editor
              key="new"
              item={null}
              canEdit={perms.manage}
              onSaved={(id) => setSel(id)}
              onClose={() => setSel(null)}
            />
          ) : current ? (
            <Editor
              key={current.id}
              item={current}
              canEdit={perms.manage}
              onSaved={() => undefined}
              onClose={() => setSel(null)}
            />
          ) : (
            <div className="hidden rounded-lg border border-dashed border-border p-6 text-sm text-muted xl:block">
              Pilih bahan untuk melihat dan mengubah detailnya.
            </div>
          )}
        </div>
      </div>
    </>
  );
}

interface UnitRow {
  k: string;
  name: string;
  factor: string;
}

function Editor({
  item,
  canEdit,
  onSaved,
  onClose,
}: {
  item: InventoryItem | null;
  canEdit: boolean;
  onSaved: (id: string) => void;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState(item?.name ?? '');
  const [sku, setSku] = useState(item?.sku ?? '');
  const [kind, setKind] = useState<InventoryItem['kind']>(item?.kind ?? 'ingredient');
  const [baseUnit, setBaseUnit] = useState<BaseUnit>(item?.baseUnit ?? 'g');
  const [trackBatches, setTrackBatches] = useState(item?.trackBatches ?? false);
  const [note, setNote] = useState(item?.note ?? '');
  const [units, setUnits] = useState<UnitRow[]>(() =>
    (item?.units ?? []).map((u) => ({
      k: newKey(),
      name: u.name,
      factor: String(u.factor).replace('.', ','),
    })),
  );
  // standard cost is typed per a unit people buy in (Rp 250.000 per kg), stored per base unit
  const big = unitChoices(baseUnit, [])[1];
  const [costUnit, setCostUnit] = useState(big?.name ?? baseUnit);
  const costChoices = unitChoices(
    baseUnit,
    units
      .filter((u) => u.name.trim() && (parseQty(u.factor) ?? 0) > 0)
      .map((u) => ({ name: u.name.trim(), factor: parseQty(u.factor)! })),
  );
  const costFactor = costChoices.find((c) => c.name === costUnit)?.factor ?? 1;
  const [cost, setCost] = useState(() =>
    item?.standardCost
      ? String(Math.round(item.standardCost * costFactor * 100) / 100).replace('.', ',')
      : '',
  );
  const [error, setError] = useState('');

  const perBase = (() => {
    const v = parseQty(cost);
    return v === null ? 0 : Math.round((v / costFactor) * 10_000) / 10_000;
  })();
  const body = {
    name: name.trim(),
    sku: sku.trim(),
    kind,
    standardCost: perBase,
    trackBatches,
    note: note.trim() || null,
    units: units
      .filter((u) => u.name.trim())
      .map((u) => ({ name: u.name.trim(), factor: parseQty(u.factor) ?? 0 })),
  };
  const save = useMutation({
    mutationFn: () =>
      item
        ? api.patch<InventoryItem>(`/inventory/items/${item.id}`, body)
        : api.post<InventoryItem>('/inventory/items', { ...body, baseUnit }),
    onSuccess: (r) => {
      toast.success(item ? 'Bahan disimpan' : `${r.name} ditambahkan`);
      qc.invalidateQueries({ queryKey: ['inv-items'] });
      qc.invalidateQueries({ queryKey: ['stock'] });
      setError('');
      onSaved(r.id);
    },
    onError: (e) =>
      setError(
        e instanceof ApiError && e.details?.fields
          ? (Object.values(e.details.fields)[0] ?? e.message)
          : e instanceof Error
            ? e.message
            : 'Gagal',
      ),
  });
  const archive = useMutation({
    mutationFn: (status: 'active' | 'archived') =>
      api.patch<InventoryItem>(`/inventory/items/${item!.id}`, { status }),
    onSuccess: (r) => {
      toast.success(r.status === 'archived' ? `${r.name} diarsipkan` : `${r.name} aktif lagi`);
      qc.invalidateQueries({ queryKey: ['inv-items'] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : 'Gagal'),
  });
  const ro = !canEdit;
  return (
    <aside
      className="rounded-lg border border-border bg-surface"
      aria-label={item ? `Bahan ${item.name}` : 'Bahan baru'}
    >
      <div className="flex items-center justify-between gap-2 border-b border-border px-5 py-4">
        <h2 className="text-lg font-bold">{item ? item.name : 'Bahan baru'}</h2>
        {item && (
          <Badge tone={item.status === 'active' ? 'success' : 'neutral'}>
            {item.status === 'active' ? 'Aktif' : 'Diarsipkan'}
          </Badge>
        )}
      </div>
      <form
        className="space-y-4 p-5"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field label="Nama" htmlFor="it-name">
          <Input
            id="it-name"
            value={name}
            maxLength={80}
            required
            disabled={ro}
            onChange={(e) => setName(e.target.value)}
            placeholder="mis. Biji kopi house blend"
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="SKU / kode" htmlFor="it-sku">
            <Input
              id="it-sku"
              className="font-mono uppercase"
              value={sku}
              maxLength={40}
              required
              disabled={ro}
              onChange={(e) => setSku(e.target.value)}
              placeholder="KOPI-HB"
            />
          </Field>
          <Field label="Jenis" htmlFor="it-kind">
            <Select
              id="it-kind"
              value={kind}
              disabled={ro}
              onChange={(e) => setKind(e.target.value as InventoryItem['kind'])}
            >
              {Object.entries(KIND_LABEL).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field
          label="Satuan dasar"
          htmlFor="it-unit"
          hint={
            item
              ? 'Tidak bisa diubah setelah bahan dibuat, karena buku besar memakai satuan ini.'
              : 'Gram untuk bahan padat, mililiter untuk cairan, buah untuk kemasan.'
          }
        >
          <Select
            id="it-unit"
            value={baseUnit}
            disabled={!!item || ro}
            onChange={(e) => {
              const u = e.target.value as BaseUnit;
              setBaseUnit(u);
              setCostUnit(unitChoices(u, [])[1]?.name ?? u);
            }}
          >
            {Object.entries(UNIT_LABEL).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
        </Field>
        <fieldset>
          <legend className="mb-1.5 text-sm font-semibold">Satuan beli / pakai lain</legend>
          <p className="mb-2 text-xs text-muted">
            mis. &ldquo;pak&rdquo; = 1000 {baseUnit}, &ldquo;karton&rdquo; = 12 pcs.
          </p>
          <ul className="space-y-2">
            {units.map((u) => (
              <li key={u.k} className="flex items-center gap-2">
                <Input
                  aria-label="Nama satuan"
                  className="w-28"
                  value={u.name}
                  maxLength={30}
                  disabled={ro}
                  placeholder="pak"
                  onChange={(e) =>
                    setUnits((l) => l.map((x) => (x.k === u.k ? { ...x, name: e.target.value } : x)))
                  }
                />
                <span className="text-sm text-muted">=</span>
                <Input
                  aria-label={`Isi ${u.name || 'satuan'} dalam ${baseUnit}`}
                  inputMode="decimal"
                  className="w-28 text-right tabular-nums"
                  value={u.factor}
                  disabled={ro}
                  placeholder="1000"
                  onChange={(e) =>
                    setUnits((l) => l.map((x) => (x.k === u.k ? { ...x, factor: e.target.value } : x)))
                  }
                />
                <span className="text-sm text-muted">{baseUnit}</span>
                {!ro && (
                  <button
                    type="button"
                    className="ml-auto rounded p-2 text-muted hover:text-danger-text"
                    aria-label={`Hapus satuan ${u.name}`}
                    onClick={() => setUnits((l) => l.filter((x) => x.k !== u.k))}
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
              </li>
            ))}
          </ul>
          {!ro && units.length < 10 && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="mt-1"
              onClick={() => setUnits((l) => [...l, { k: newKey(), name: '', factor: '' }])}
            >
              <Plus className="h-4 w-4" /> Tambah satuan
            </Button>
          )}
        </fieldset>
        <Field
          label="HPP standar"
          htmlFor="it-cost"
          hint={
            perBase > 0
              ? `${perUnit(perBase, baseUnit)}. Dipakai sampai ada penerimaan barang; setelah itu HPP mengikuti rata-rata harga beli.`
              : 'Perkiraan harga beli. Dipakai untuk HPP sebelum ada penerimaan barang.'
          }
        >
          <div className="flex items-center gap-2">
            <span className="text-sm text-muted">Rp</span>
            <Input
              id="it-cost"
              inputMode="decimal"
              className="flex-1 text-right tabular-nums"
              value={cost}
              disabled={ro}
              placeholder="0"
              onChange={(e) => setCost(e.target.value)}
            />
            <span className="text-sm text-muted">per</span>
            <Select
              aria-label="Satuan harga"
              className="w-28"
              value={costUnit}
              disabled={ro}
              onChange={(e) => setCostUnit(e.target.value)}
            >
              {costChoices.map((c) => (
                <option key={c.name} value={c.name}>
                  {c.name}
                </option>
              ))}
            </Select>
          </div>
        </Field>
        <label className="flex cursor-pointer items-start gap-3 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={trackBatches}
            disabled={ro}
            onChange={(e) => setTrackBatches(e.target.checked)}
          />
          <span>
            <span className="font-semibold">Lacak lot & tanggal kedaluwarsa</span>
            <span className="block text-muted">
              Untuk susu, sirup, roti. Pemakaian mengambil lot yang paling cepat kedaluwarsa (FEFO).
            </span>
          </span>
        </label>
        <Field label="Catatan" htmlFor="it-note">
          <Input
            id="it-note"
            value={note}
            maxLength={300}
            disabled={ro}
            onChange={(e) => setNote(e.target.value)}
            placeholder="mis. Simpan di chiller"
          />
        </Field>
        {error && (
          <p role="alert" className="text-sm text-danger-text">
            {error}
          </p>
        )}
        {item && (
          <p className="text-xs text-muted">
            {item.usedInRecipes ? `Dipakai di ${item.usedInRecipes} resep.` : 'Belum dipakai di resep.'}
            {item.standardCost
              ? ` Contoh: 18 ${item.baseUnit} ≈ ${rp(Math.round(item.standardCost * 18))}.`
              : ''}
            {item.units.length
              ? ` ${item.units.map((u) => `1 ${u.name} = ${q(u.factor, item.baseUnit, false)}`).join(', ')}.`
              : ''}
          </p>
        )}
        {canEdit && (
          <div className="flex flex-wrap gap-2 pt-1">
            {item && (
              <Button
                type="button"
                variant={item.status === 'active' ? 'danger' : 'secondary'}
                loading={archive.isPending}
                onClick={() => archive.mutate(item.status === 'active' ? 'archived' : 'active')}
              >
                {item.status === 'active' ? 'Arsipkan' : 'Aktifkan lagi'}
              </Button>
            )}
            <Button type="button" variant="ghost" className="ml-auto" onClick={onClose}>
              Tutup
            </Button>
            <Button
              type="submit"
              variant="primary"
              loading={save.isPending}
              disabled={!name.trim() || !sku.trim()}
            >
              {item ? 'Simpan' : 'Tambah bahan'}
            </Button>
          </div>
        )}
      </form>
    </aside>
  );
}
