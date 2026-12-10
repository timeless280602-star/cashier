'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { api, ApiError } from '@/lib/api';
import { newKey, rp } from '@/lib/sales';
import { KIND_LABEL, parseQty, q, unitChoices, WASTE_REASON, type InventoryItem } from '@/lib/stock';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';
import { CashAccountSelect, SupplierSelect, useCashAccounts, useSuppliers } from '@/components/money/common';
import { Segmented } from '@/components/money/tabs';

export const useItems = () =>
  useQuery({ queryKey: ['inv-items'], queryFn: () => api.get<InventoryItem[]>('/inventory/items') });

/** Refreshes everything that shows stock after a change. */
export function useStockRefresh() {
  const qc = useQueryClient();
  return () => {
    for (const k of [
      'stock',
      'item-stock',
      'movements',
      'waste',
      'receipts',
      'transfers',
      'counts',
      'recipes',
      'recipe',
    ])
      qc.invalidateQueries({ queryKey: [k] });
  };
}

export function ItemSelect({
  items,
  value,
  onChange,
  id,
  label = 'Bahan',
}: {
  items: InventoryItem[];
  value: string;
  onChange: (id: string) => void;
  id: string;
  label?: string;
}) {
  const groups = (['ingredient', 'packaging', 'other'] as const)
    .map((k) => [k, items.filter((i) => i.kind === k && i.status === 'active')] as const)
    .filter(([, l]) => l.length);
  return (
    <Select id={id} aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Pilih bahan…</option>
      {groups.map(([k, list]) => (
        <optgroup key={k} label={KIND_LABEL[k]}>
          {list.map((i) => (
            <option key={i.id} value={i.id}>
              {i.name} ({i.baseUnit})
            </option>
          ))}
        </optgroup>
      ))}
    </Select>
  );
}

export function UnitSelect({
  item,
  value,
  onChange,
  label,
}: {
  item: InventoryItem | undefined;
  value: string;
  onChange: (u: string) => void;
  label: string;
}) {
  const choices = item ? unitChoices(item.baseUnit, item.units) : [];
  return (
    <Select
      aria-label={label}
      className="w-28"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      disabled={!item}
    >
      {choices.map((c) => (
        <option key={c.name} value={c.name}>
          {c.name}
          {c.factor !== 1 ? ` (${q(c.factor, item!.baseUnit, false)})` : ''}
        </option>
      ))}
    </Select>
  );
}

function errorText(e: unknown) {
  if (e instanceof ApiError && e.details?.fields) return Object.values(e.details.fields)[0] ?? e.message;
  return e instanceof Error ? e.message : 'Terjadi kesalahan';
}

// ------------------------------------------------------------ receive goods / opening stock

interface RLine {
  k: string;
  itemId: string;
  qty: string;
  unit: string;
  price: string;
  batchCode: string;
  expiresOn: string;
}
const blankR = (itemId = ''): RLine => ({
  k: newKey(),
  itemId,
  qty: '',
  unit: '',
  price: '',
  batchCode: '',
  expiresOn: '',
});

export function ReceiveDialog({
  locationId,
  locationName,
  onClose,
  presetItemId,
}: {
  locationId: string;
  locationName: string;
  onClose: () => void;
  presetItemId?: string;
}) {
  const items = useItems();
  const refresh = useStockRefresh();
  const [kind, setKind] = useState<'receipt' | 'opening'>('receipt');
  const [supplier, setSupplier] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [payment, setPayment] = useState<'cash' | 'bank' | 'payable'>('cash');
  const [payAccountId, setPayAccountId] = useState('');
  const [dueOn, setDueOn] = useState('');
  const suppliers = useSuppliers();
  const cash = useCashAccounts();
  const cashList = (cash.data ?? []).filter((a) => (payment === 'bank' ? a.systemKey !== 'CASH' && a.systemKey !== 'PETTY_CASH' : a.systemKey !== 'BANK' && a.systemKey !== 'GATEWAY'));
  const payAcc = payAccountId || cashList.find((a) => a.systemKey === (payment === 'bank' ? 'BANK' : 'CASH'))?.id || cashList[0]?.id || '';
  const [reference, setReference] = useState('');
  const [lines, setLines] = useState<RLine[]>([blankR(presetItemId)]);
  const [error, setError] = useState('');
  const key = useRef(newKey());
  const byId = (id: string) => items.data?.find((i) => i.id === id);
  const upd = (k: string, p: Partial<RLine>) =>
    setLines((ls) => ls.map((l) => (l.k === k ? { ...l, ...p } : l)));
  const lineTotal = (l: RLine) =>
    Math.round((parseQty(l.qty) ?? 0) * (Number(l.price.replace(/\D/g, '')) || 0));
  const total = lines.reduce((a, l) => a + lineTotal(l), 0);
  const ready =
    lines.length > 0 &&
    lines.every((l) => l.itemId && (parseQty(l.qty) ?? 0) > 0 && l.price !== '') &&
    (kind === 'opening' || payment !== 'payable' || !!supplierId);

  const save = useMutation({
    mutationFn: () =>
      api.post('/inventory/receipts', {
        clientRef: key.current,
        locationId,
        kind,
        supplierId: kind === 'receipt' && supplierId ? supplierId : null,
        supplierName: kind === 'receipt' && !supplierId ? supplier.trim() || null : null,
        reference: reference.trim() || null,
        payment: kind === 'opening' ? 'cash' : payment,
        payAccountId: kind === 'receipt' && payment !== 'payable' ? payAcc || null : null,
        dueOn: kind === 'receipt' && payment === 'payable' && dueOn ? dueOn : null,
        lines: lines.map((l) => ({
          itemId: l.itemId,
          qty: parseQty(l.qty),
          unit: l.unit || byId(l.itemId)?.baseUnit,
          unitPrice: Number(l.price.replace(/\D/g, '')) || 0,
          batchCode: l.batchCode.trim() || null,
          expiresOn: l.expiresOn || null,
        })),
      }),
    onSuccess: (r) => {
      const res = r as { bill?: { number: string; dueOn: string } | null; priceChanges?: { name: string; unit: string; pct: number }[] };
      toast.success(kind === 'opening' ? 'Saldo awal tercatat' : 'Penerimaan barang tercatat', {
        description: res.bill ? `Tagihan ${res.bill.number} jatuh tempo ${res.bill.dueOn}` : undefined,
      });
      const up = (res.priceChanges ?? []).filter((c) => c.pct >= 5);
      if (up.length)
        toast.warning(`Harga naik: ${up.map((c) => `${c.name} +${c.pct.toLocaleString('id-ID')}%`).join(', ')}`, {
          description: 'HPP rata-rata ikut naik. Cek harga jual di Resep & HPP.',
        });
      refresh();
      onClose();
    },
    onError: (e) => setError(errorText(e)),
  });

  return (
    <Dialog
      open
      wide
      onOpenChange={(o) => !o && onClose()}
      title={kind === 'opening' ? `Saldo awal · ${locationName}` : `Terima barang · ${locationName}`}
      description="Tanpa PO: untuk belanja harian atau stok yang sudah ada. Harga per satuan yang diketik menjadi dasar HPP rata-rata."
      footer={
        <>
          <span className="mr-auto self-center text-sm text-muted">
            Total <b className="ml-1 text-base tabular-nums text-text">{rp(total)}</b>
          </span>
          <Button variant="ghost" onClick={onClose}>
            Batal
          </Button>
          <Button variant="primary" disabled={!ready} loading={save.isPending} onClick={() => save.mutate()}>
            Simpan
          </Button>
        </>
      }
    >
      <div className="mb-4 flex flex-wrap gap-2" role="radiogroup" aria-label="Jenis">
        {(
          [
            ['receipt', 'Pembelian tanpa PO'],
            ['opening', 'Saldo awal'],
          ] as const
        ).map(([k, l]) => (
          <button
            key={k}
            role="radio"
            aria-checked={kind === k}
            onClick={() => setKind(k)}
            className={`h-10 rounded-md border px-3 text-sm font-semibold ${kind === k ? 'border-primary bg-select text-primary-text' : 'border-border bg-raised text-muted'}`}
          >
            {l}
          </button>
        ))}
      </div>
      {kind === 'receipt' && (
        <div className="mb-4 grid gap-3 sm:grid-cols-2">
          <Field label="Pemasok" htmlFor="rc-supid" hint={supplierId ? undefined : 'Atau ketik nama toko di bawah untuk belanja sekali jalan'}>
            <SupplierSelect id="rc-supid" value={supplierId} onChange={setSupplierId} suppliers={suppliers.data ?? []} allowNone="Tanpa pemasok terdaftar" />
          </Field>
          {!supplierId ? (
            <Field label="Nama toko (opsional)" htmlFor="rc-sup">
              <Input
                id="rc-sup"
                value={supplier}
                maxLength={80}
                onChange={(e) => setSupplier(e.target.value)}
                placeholder="mis. Pasar Kosambi"
              />
            </Field>
          ) : (
            <span className="hidden sm:block" />
          )}
          <div className="space-y-1.5">
            <span className="block text-sm font-semibold">Dibayar</span>
            <Segmented
              label="Pembayaran"
              value={payment}
              onChange={(v) => {
                setPayment(v);
                setPayAccountId('');
              }}
              options={[
                ['cash', 'Tunai'],
                ['bank', 'Transfer'],
                ['payable', 'Tempo'],
              ]}
            />
          </div>
          {payment === 'payable' ? (
            <Field label="Jatuh tempo" htmlFor="rc-due" error={!supplierId ? 'Tempo perlu pemasok terdaftar' : undefined} hint="Kosong = sesuai tempo pemasok">
              <Input id="rc-due" type="date" value={dueOn} onChange={(e) => setDueOn(e.target.value)} />
            </Field>
          ) : (
            <Field label="Dari akun" htmlFor="rc-pay">
              <CashAccountSelect id="rc-pay" value={payAcc} onChange={setPayAccountId} accounts={cashList} />
            </Field>
          )}
          <Field label="No. nota (opsional)" htmlFor="rc-ref">
            <Input
              id="rc-ref"
              value={reference}
              maxLength={60}
              onChange={(e) => setReference(e.target.value)}
            />
          </Field>
        </div>
      )}
      <div className="space-y-3">
        {lines.map((l, i) => {
          const it = byId(l.itemId);
          return (
            <div key={l.k} className="rounded-md border border-border bg-raised p-3">
              <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_110px_112px_150px_40px] sm:items-end">
                <Field label={`Bahan ${i + 1}`} htmlFor={`rc-it-${l.k}`}>
                  <ItemSelect
                    id={`rc-it-${l.k}`}
                    label={`Bahan ${i + 1}`}
                    items={items.data ?? []}
                    value={l.itemId}
                    onChange={(v) =>
                      upd(l.k, { itemId: v, unit: byId(v)?.units[0]?.name ?? byId(v)?.baseUnit ?? '' })
                    }
                  />
                </Field>
                <Field label="Jumlah" htmlFor={`rc-q-${l.k}`}>
                  <Input
                    id={`rc-q-${l.k}`}
                    inputMode="decimal"
                    className="text-right tabular-nums"
                    value={l.qty}
                    onChange={(e) => upd(l.k, { qty: e.target.value })}
                  />
                </Field>
                <div className="space-y-1.5">
                  <span className="block text-sm font-semibold">Satuan</span>
                  <UnitSelect
                    item={it}
                    value={l.unit || it?.baseUnit || ''}
                    onChange={(u) => upd(l.k, { unit: u })}
                    label={`Satuan bahan ${i + 1}`}
                  />
                </div>
                <Field label={`Harga per ${l.unit || it?.baseUnit || 'satuan'}`} htmlFor={`rc-p-${l.k}`}>
                  <Input
                    id={`rc-p-${l.k}`}
                    inputMode="numeric"
                    className="text-right tabular-nums"
                    value={l.price ? Number(l.price.replace(/\D/g, '')).toLocaleString('id-ID') : ''}
                    onChange={(e) => upd(l.k, { price: e.target.value.replace(/\D/g, '').slice(0, 10) })}
                    placeholder="Rp"
                  />
                </Field>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-11"
                  aria-label={`Hapus baris ${i + 1}`}
                  disabled={lines.length === 1}
                  onClick={() => setLines((ls) => ls.filter((x) => x.k !== l.k))}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
              {(it?.trackBatches || l.batchCode || l.expiresOn) && (
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  <Field label="Kode lot" htmlFor={`rc-b-${l.k}`} hint="Kosongkan untuk kode otomatis">
                    <Input
                      id={`rc-b-${l.k}`}
                      value={l.batchCode}
                      maxLength={40}
                      onChange={(e) => upd(l.k, { batchCode: e.target.value })}
                    />
                  </Field>
                  <Field label="Kedaluwarsa" htmlFor={`rc-e-${l.k}`}>
                    <Input
                      id={`rc-e-${l.k}`}
                      type="date"
                      value={l.expiresOn}
                      onChange={(e) => upd(l.k, { expiresOn: e.target.value })}
                    />
                  </Field>
                </div>
              )}
              {it && l.qty && (
                <p className="mt-2 text-xs text-muted tabular-nums">
                  ={' '}
                  {q(
                    (parseQty(l.qty) ?? 0) *
                      (unitChoices(it.baseUnit, it.units).find((u) => u.name === (l.unit || it.baseUnit))
                        ?.factor ?? 1),
                    it.baseUnit,
                  )}{' '}
                  · subtotal {rp(lineTotal(l))}
                </p>
              )}
            </div>
          );
        })}
      </div>
      <Button variant="ghost" size="sm" className="mt-3" onClick={() => setLines((ls) => [...ls, blankR()])}>
        <Plus className="h-4 w-4" /> Tambah baris
      </Button>
      {error && (
        <p className="mt-3 text-sm text-danger-text" role="alert">
          {error}
        </p>
      )}
    </Dialog>
  );
}

// ------------------------------------------------------------ waste

interface WLine {
  k: string;
  itemId: string;
  qty: string;
  unit: string;
  reason: string;
  note: string;
  batchId?: string;
}

export function WasteDialog({
  locationId,
  locationName,
  onClose,
  preset,
}: {
  locationId: string;
  locationName: string;
  onClose: () => void;
  preset?: { itemId: string; qty?: number; batchId?: string; batchCode?: string; reason?: string };
}) {
  const items = useItems();
  const refresh = useStockRefresh();
  const [lines, setLines] = useState<WLine[]>([
    {
      k: newKey(),
      itemId: preset?.itemId ?? '',
      qty: preset?.qty ? String(preset.qty).replace('.', ',') : '',
      unit: '',
      reason: preset?.reason ?? 'spilled',
      note: '',
      batchId: preset?.batchId,
    },
  ]);
  const [error, setError] = useState('');
  const key = useRef(newKey());
  const byId = (id: string) => items.data?.find((i) => i.id === id);
  const upd = (k: string, p: Partial<WLine>) =>
    setLines((ls) => ls.map((l) => (l.k === k ? { ...l, ...p } : l)));
  const ready =
    lines.every((l) => l.itemId && (parseQty(l.qty) ?? 0) > 0) &&
    new Set(lines.map((l) => l.itemId)).size === lines.length;
  const save = useMutation({
    mutationFn: () =>
      api.post<{ value: number }>('/inventory/waste', {
        clientRef: key.current,
        locationId,
        lines: lines.map((l) => ({
          itemId: l.itemId,
          qty: parseQty(l.qty),
          unit: l.unit || byId(l.itemId)?.baseUnit,
          reason: l.reason,
          note: l.note.trim() || null,
          batchId: l.batchId ?? null,
        })),
      }),
    onSuccess: (r) => {
      toast.success(`Waste tercatat${r.value ? ` · ${rp(r.value)}` : ''}`);
      refresh();
      onClose();
    },
    onError: (e) => setError(errorText(e)),
  });
  return (
    <Dialog
      open
      wide
      onOpenChange={(o) => !o && onClose()}
      title={`Catat waste · ${locationName}`}
      description={
        preset?.batchCode
          ? `Diambil dari lot ${preset.batchCode}.`
          : 'Bahan yang terbuang keluar dari stok dengan nilai HPP rata-rata saat ini. Lot yang paling cepat kedaluwarsa dipakai dulu.'
      }
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Batal
          </Button>
          <Button variant="primary" disabled={!ready} loading={save.isPending} onClick={() => save.mutate()}>
            Simpan waste
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {lines.map((l, i) => {
          const it = byId(l.itemId);
          return (
            <div
              key={l.k}
              className="grid gap-2 rounded-md border border-border bg-raised p-3 sm:grid-cols-[minmax(0,1fr)_100px_112px_150px_40px] sm:items-end"
            >
              <Field label={`Bahan ${i + 1}`} htmlFor={`ws-it-${l.k}`}>
                <ItemSelect
                  id={`ws-it-${l.k}`}
                  items={items.data ?? []}
                  value={l.itemId}
                  onChange={(v) => upd(l.k, { itemId: v, unit: byId(v)?.baseUnit ?? '', batchId: undefined })}
                />
              </Field>
              <Field label="Jumlah" htmlFor={`ws-q-${l.k}`}>
                <Input
                  id={`ws-q-${l.k}`}
                  inputMode="decimal"
                  className="text-right tabular-nums"
                  value={l.qty}
                  onChange={(e) => upd(l.k, { qty: e.target.value })}
                />
              </Field>
              <div className="space-y-1.5">
                <span className="block text-sm font-semibold">Satuan</span>
                <UnitSelect
                  item={it}
                  value={l.unit || it?.baseUnit || ''}
                  onChange={(u) => upd(l.k, { unit: u })}
                  label={`Satuan waste ${i + 1}`}
                />
              </div>
              <Field label="Alasan" htmlFor={`ws-r-${l.k}`}>
                <Select
                  id={`ws-r-${l.k}`}
                  value={l.reason}
                  onChange={(e) => upd(l.k, { reason: e.target.value })}
                >
                  {Object.entries(WASTE_REASON).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </Select>
              </Field>
              <Button
                variant="ghost"
                size="sm"
                className="h-11"
                aria-label={`Hapus baris ${i + 1}`}
                disabled={lines.length === 1}
                onClick={() => setLines((ls) => ls.filter((x) => x.k !== l.k))}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
              <div className="sm:col-span-5">
                <Input
                  aria-label={`Catatan baris ${i + 1}`}
                  placeholder="Catatan (opsional), mis. susu basi di chiller 2"
                  value={l.note}
                  maxLength={200}
                  onChange={(e) => upd(l.k, { note: e.target.value })}
                />
              </div>
            </div>
          );
        })}
      </div>
      {!preset?.batchId && (
        <Button
          variant="ghost"
          size="sm"
          className="mt-3"
          onClick={() =>
            setLines((ls) => [
              ...ls,
              { k: newKey(), itemId: '', qty: '', unit: '', reason: 'spilled', note: '' },
            ])
          }
        >
          <Plus className="h-4 w-4" /> Tambah baris
        </Button>
      )}
      {error && (
        <p className="mt-3 text-sm text-danger-text" role="alert">
          {error}
        </p>
      )}
    </Dialog>
  );
}

// ------------------------------------------------------------ correction

export function AdjustDialog({
  locationId,
  item,
  current,
  onClose,
}: {
  locationId: string;
  item: InventoryItem;
  current: number;
  onClose: () => void;
}) {
  const refresh = useStockRefresh();
  const [dir, setDir] = useState<1 | -1>(-1);
  const [qty, setQty] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const key = useRef(newKey());
  const n = parseQty(qty) ?? 0;
  const save = useMutation({
    mutationFn: () =>
      api.post('/inventory/adjustments', {
        clientRef: key.current,
        locationId,
        itemId: item.id,
        delta: dir * n,
        note: note.trim(),
      }),
    onSuccess: () => {
      toast.success('Koreksi stok tercatat');
      refresh();
      onClose();
    },
    onError: (e) => setError(errorText(e)),
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Koreksi stok · ${item.name}`}
      description="Untuk salah catat. Barang rusak atau terbuang dicatat sebagai waste; hasil hitung fisik lewat opname."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Batal
          </Button>
          <Button
            variant="primary"
            disabled={!(n > 0) || note.trim().length < 3}
            loading={save.isPending}
            onClick={() => save.mutate()}
          >
            Simpan koreksi
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="flex gap-2" role="radiogroup" aria-label="Arah koreksi">
          {(
            [
              [1, 'Tambah'],
              [-1, 'Kurangi'],
            ] as const
          ).map(([d, l]) => (
            <button
              key={d}
              role="radio"
              aria-checked={dir === d}
              onClick={() => setDir(d)}
              className={`h-10 flex-1 rounded-md border text-sm font-semibold ${dir === d ? 'border-primary bg-select text-primary-text' : 'border-border bg-raised text-muted'}`}
            >
              {l}
            </button>
          ))}
        </div>
        <Field
          label={`Jumlah (${item.baseUnit})`}
          htmlFor="adj-q"
          hint={`Sekarang ${q(current, item.baseUnit)} → menjadi ${q(current + dir * n, item.baseUnit)}`}
        >
          <Input
            id="adj-q"
            inputMode="decimal"
            className="text-right tabular-nums"
            value={qty}
            onChange={(e) => setQty(e.target.value)}
          />
        </Field>
        <Field label="Alasan" htmlFor="adj-n">
          <Input
            id="adj-n"
            value={note}
            maxLength={200}
            onChange={(e) => setNote(e.target.value)}
            placeholder="mis. penerimaan kemarin salah ketik"
          />
        </Field>
        {error && (
          <p className="text-sm text-danger-text" role="alert">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}
