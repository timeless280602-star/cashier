'use client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { AlertTriangle, Plus, Sparkles, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { addDays } from '@tenant-os/domain';
import { api } from '@/lib/api';
import { digits, moneyInput, today, type PoDetail, type PriceChange, type SupplierDetail, type Payment } from '@/lib/finance';
import { can, useMe } from '@/lib/hooks';
import { newKey, rp } from '@/lib/sales';
import { parseQty, q, unitChoices } from '@/lib/stock';
import { ItemSelect, UnitSelect, useItems } from '@/components/stock/dialogs';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { CashAccountSelect, errorText, LocationSelect, SupplierSelect, useCashAccounts, useMoneyRefresh, useStockLocations, useSuppliers } from './common';
import { Segmented } from './tabs';

interface Line {
  k: string;
  itemId: string;
  qty: string;
  unit: string;
  price: string;
}
const blank = (p: Partial<Line> = {}): Line => ({ k: newKey(), itemId: '', qty: '', unit: '', price: '', ...p });
const num = (n: number) => String(n).replace('.', ',');

/** New purchase order or changes to a draft/submitted one. */
export function PoDialog({ po, supplierId: initialSupplier, onClose, onSaved }: { po?: PoDetail; supplierId?: string; onClose: () => void; onSaved: (id: string) => void }) {
  const me = useMe();
  const items = useItems();
  const suppliers = useSuppliers();
  const locations = useStockLocations();
  const refresh = useMoneyRefresh();
  const [supplierId, setSupplierId] = useState(po?.supplier.id ?? initialSupplier ?? '');
  const [locationId, setLocationId] = useState(po?.location.id ?? '');
  const [expectedOn, setExpectedOn] = useState(po?.expectedOn ?? addDays(today(), 2));
  const [note, setNote] = useState(po?.note ?? '');
  const [lines, setLines] = useState<Line[]>(
    po ? po.lines.map((l) => blank({ itemId: l.itemId, qty: num(l.qty), unit: l.unitName, price: String(l.unitPrice) })) : [blank()],
  );
  const [error, setError] = useState('');
  useEffect(() => {
    if (!locationId && locations.data?.length) setLocationId((locations.data.find((l) => l.kind === 'outlet') ?? locations.data[0]!).id);
  }, [locations.data, locationId]);
  const catalog = useQuery({
    queryKey: ['supplier', supplierId],
    queryFn: () => api.get<SupplierDetail>(`/purchasing/suppliers/${supplierId}`),
    enabled: !!supplierId,
  });
  const byId = (id: string) => items.data?.find((i) => i.id === id);
  const upd = (k: string, p: Partial<Line>) => setLines((ls) => ls.map((l) => (l.k === k ? { ...l, ...p } : l)));
  /** What this supplier sold it in last time, and for how much. */
  const fromCatalog = (itemId: string): Partial<Line> => {
    const c = catalog.data?.items.find((i) => i.itemId === itemId);
    const it = byId(itemId);
    if (c) return { unit: c.unitName, price: c.lastPrice != null ? String(c.lastPrice) : '' };
    return { unit: it?.units[0]?.name ?? it?.baseUnit ?? '', price: '' };
  };
  const total = lines.reduce((a, l) => a + Math.round((parseQty(l.qty) ?? 0) * digits(l.price)), 0);
  const ready = supplierId && locationId && lines.length > 0 && lines.every((l) => l.itemId && (parseQty(l.qty) ?? 0) > 0 && l.price !== '');
  const approver = can(me.data, 'purchasing.approve');

  const suggest = useMutation({
    mutationFn: () =>
      api.get<{ itemId: string; supplier: { id: string } | null; purchaseUnit: string; purchaseQty: number; lastPrice: number | null }[]>(
        `/purchasing/suggestions?locationId=${locationId}`,
      ),
    onSuccess: (rows) => {
      const mine = rows.filter((r) => !supplierId || !r.supplier || r.supplier.id === supplierId);
      if (!mine.length) return toast.info('Tidak ada bahan di bawah titik pesan ulang untuk pemasok ini');
      setLines((ls) => {
        const keep = ls.filter((l) => l.itemId && !mine.some((m) => m.itemId === l.itemId));
        return [...keep, ...mine.map((m) => blank({ itemId: m.itemId, qty: num(m.purchaseQty), unit: m.purchaseUnit, price: m.lastPrice != null ? String(m.lastPrice) : '' }))];
      });
      toast.success(`${mine.length} bahan dari saran restock`);
    },
    onError: (e) => toast.error(errorText(e)),
  });

  const save = useMutation({
    mutationFn: (submit: boolean) => {
      const body = {
        supplierId,
        locationId,
        expectedOn: expectedOn || null,
        note: note.trim() || null,
        submit,
        lines: lines.map((l) => ({ itemId: l.itemId, qty: parseQty(l.qty), unit: l.unit || byId(l.itemId)?.baseUnit, unitPrice: digits(l.price) })),
      };
      return po ? api.put<PoDetail>(`/purchasing/orders/${po.id}`, body) : api.post<PoDetail>('/purchasing/orders', body);
    },
    onSuccess: (r) => {
      toast.success(`${r.number} ${r.status === 'approved' ? 'disetujui, menunggu barang' : r.status === 'submitted' ? 'diajukan untuk disetujui' : 'disimpan sebagai draf'}`);
      refresh();
      onSaved(r.id);
      onClose();
    },
    onError: (e) => setError(errorText(e)),
  });

  return (
    <Dialog
      open
      wide
      onOpenChange={(o) => !o && onClose()}
      title={po ? `Ubah ${po.number}` : 'PO baru'}
      description="PO hanya pesanan: stok bertambah saat barang diterima. Harga terakhir dari pemasok diisi otomatis."
      footer={
        <>
          <span className="mr-auto self-center text-sm text-muted">
            Total <b className="ml-1 text-base tabular-nums text-text">{rp(total)}</b>
          </span>
          <Button variant="ghost" onClick={onClose}>
            Batal
          </Button>
          <Button disabled={!ready} loading={save.isPending && !save.variables} onClick={() => save.mutate(false)}>
            Simpan draf
          </Button>
          <Button variant="primary" disabled={!ready} loading={save.isPending && !!save.variables} onClick={() => save.mutate(true)}>
            {approver ? 'Simpan & setujui' : 'Ajukan persetujuan'}
          </Button>
        </>
      }
    >
      <div className="mb-4 grid gap-3 sm:grid-cols-2">
        <Field label="Pemasok" htmlFor="po-sup">
          <SupplierSelect id="po-sup" value={supplierId} onChange={setSupplierId} suppliers={suppliers.data ?? []} />
        </Field>
        <Field label="Dikirim ke" htmlFor="po-loc">
          <LocationSelect id="po-loc" value={locationId} onChange={setLocationId} locations={locations.data ?? []} />
        </Field>
        <Field label="Perkiraan datang" htmlFor="po-exp">
          <Input id="po-exp" type="date" value={expectedOn} onChange={(e) => setExpectedOn(e.target.value)} />
        </Field>
        <Field label="Catatan (opsional)" htmlFor="po-note">
          <Input id="po-note" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="mis. kirim pagi sebelum jam 9" />
        </Field>
      </div>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-sm font-bold">Bahan</h3>
        {can(me.data, 'inventory.read') && (
          <Button variant="ghost" size="sm" disabled={!locationId} loading={suggest.isPending} onClick={() => suggest.mutate()}>
            <Sparkles className="h-4 w-4" /> Isi dari saran restock
          </Button>
        )}
      </div>
      <div className="space-y-2">
        {lines.map((l, i) => {
          const it = byId(l.itemId);
          const last = catalog.data?.items.find((c) => c.itemId === l.itemId);
          return (
            <div key={l.k} className="rounded-md border border-border bg-raised p-3">
              <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_96px_112px_140px_40px] sm:items-end">
                <Field label={`Bahan ${i + 1}`} htmlFor={`po-it-${l.k}`}>
                  <ItemSelect id={`po-it-${l.k}`} label={`Bahan ${i + 1}`} items={items.data ?? []} value={l.itemId} onChange={(v) => upd(l.k, { itemId: v, ...fromCatalog(v) })} />
                </Field>
                <Field label="Jumlah" htmlFor={`po-q-${l.k}`}>
                  <Input id={`po-q-${l.k}`} inputMode="decimal" className="text-right tabular-nums" value={l.qty} onChange={(e) => upd(l.k, { qty: e.target.value })} />
                </Field>
                <div className="space-y-1.5">
                  <span className="block text-sm font-semibold">Satuan</span>
                  <UnitSelect item={it} value={l.unit || it?.baseUnit || ''} onChange={(u) => upd(l.k, { unit: u })} label={`Satuan bahan ${i + 1}`} />
                </div>
                <Field label={`Harga per ${l.unit || it?.baseUnit || 'satuan'}`} htmlFor={`po-p-${l.k}`}>
                  <Input id={`po-p-${l.k}`} inputMode="numeric" className="text-right tabular-nums" value={moneyInput(l.price)} onChange={(e) => upd(l.k, { price: e.target.value.replace(/\D/g, '').slice(0, 11) })} placeholder="Rp" />
                </Field>
                <Button variant="ghost" size="sm" className="h-11" aria-label={`Hapus baris ${i + 1}`} disabled={lines.length === 1} onClick={() => setLines((ls) => ls.filter((x) => x.k !== l.k))}>
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
              {it && (
                <p className="mt-1.5 text-xs tabular-nums text-muted">
                  {l.qty && `= ${q((parseQty(l.qty) ?? 0) * (unitChoices(it.baseUnit, it.units).find((u) => u.name === (l.unit || it.baseUnit))?.factor ?? 1), it.baseUnit)} · `}
                  {last?.lastPrice != null ? `harga terakhir ${rp(last.lastPrice)}/${last.unitName}` : 'belum pernah dibeli dari pemasok ini'}
                </p>
              )}
            </div>
          );
        })}
      </div>
      <Button variant="ghost" size="sm" className="mt-2" onClick={() => setLines((ls) => [...ls, blank()])}>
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

/** Goods arriving against an approved PO: what came, at the invoiced price, and how it is paid. */
export function ReceivePoDialog({ po, onClose }: { po: PoDetail; onClose: () => void }) {
  const me = useMe();
  const items = useItems();
  const refresh = useMoneyRefresh();
  const cash = useCashAccounts();
  const open = po.lines.filter((l) => l.remaining > 0);
  const [rows, setRows] = useState(() =>
    Object.fromEntries(open.map((l) => [l.id, { qty: num(l.remaining), price: String(l.unitPrice), batchCode: '', expiresOn: '' }])),
  );
  const [payment, setPayment] = useState<Payment>(po.supplier.paymentTermsDays > 0 ? 'payable' : 'cash');
  const [dueOn, setDueOn] = useState(addDays(today(), po.supplier.paymentTermsDays || 7));
  const [payAccountId, setPayAccountId] = useState('');
  const [reference, setReference] = useState('');
  const [error, setError] = useState('');
  const key = useRef(newKey());
  useEffect(() => {
    if (!cash.data?.length) return;
    const want = payment === 'bank' ? 'BANK' : 'CASH';
    setPayAccountId(cash.data.find((a) => a.systemKey === want)?.id ?? cash.data[0]!.id);
  }, [cash.data, payment]);
  const upd = (id: string, p: Partial<(typeof rows)[string]>) => setRows((r) => ({ ...r, [id]: { ...r[id]!, ...p } }));
  const chosen = open.filter((l) => (parseQty(rows[l.id]?.qty ?? '') ?? 0) > 0);
  const total = chosen.reduce((a, l) => a + Math.round((parseQty(rows[l.id]!.qty) ?? 0) * digits(rows[l.id]!.price)), 0);
  const over = open.find((l) => (parseQty(rows[l.id]?.qty ?? '') ?? 0) > l.remaining + 1e-9);

  const save = useMutation({
    mutationFn: () =>
      api.post<{ receipt: { total: number; priceChanges: PriceChange[]; bill: { number: string; dueOn: string } | null } }>(`/purchasing/orders/${po.id}/receipts`, {
        clientRef: key.current,
        reference: reference.trim() || null,
        payment,
        payAccountId: payment === 'payable' ? null : payAccountId || null,
        dueOn: payment === 'payable' ? dueOn : null,
        lines: chosen.map((l) => ({
          poLineId: l.id,
          qty: parseQty(rows[l.id]!.qty),
          unitPrice: digits(rows[l.id]!.price),
          batchCode: rows[l.id]!.batchCode.trim() || null,
          expiresOn: rows[l.id]!.expiresOn || null,
        })),
      }),
    onSuccess: (r) => {
      toast.success(`Barang diterima · ${rp(r.receipt.total)}${r.receipt.bill ? ` · ${r.receipt.bill.number} jatuh tempo ${r.receipt.bill.dueOn.split('-').reverse().join('/')}` : ''}`);
      const up = r.receipt.priceChanges.filter((c) => c.pct >= 5);
      if (up.length)
        toast.warning(`Harga naik: ${up.map((c) => `${c.name} +${c.pct.toLocaleString('id-ID')}%`).join(', ')}`, {
          description: 'HPP rata-rata ikut naik. Cek harga jual di Resep & HPP.',
          duration: 10_000,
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
      title={`Terima barang · ${po.number}`}
      description={`${po.supplier.name} → ${po.location.name}. Isi jumlah yang benar-benar datang; sisanya tetap terbuka di PO.`}
      footer={
        <>
          <span className="mr-auto self-center text-sm text-muted">
            Nilai diterima <b className="ml-1 text-base tabular-nums text-text">{rp(total)}</b>
          </span>
          <Button variant="ghost" onClick={onClose}>
            Batal
          </Button>
          <Button variant="primary" disabled={!chosen.length || !!over || (payment === 'payable' && !dueOn)} loading={save.isPending} onClick={() => save.mutate()}>
            Catat penerimaan
          </Button>
        </>
      }
    >
      <div className="space-y-2">
        {open.map((l) => {
          const r = rows[l.id]!;
          const it = items.data?.find((i) => i.id === l.itemId);
          const priceUp = digits(r.price) > l.unitPrice;
          const tooMuch = (parseQty(r.qty) ?? 0) > l.remaining + 1e-9;
          return (
            <div key={l.id} className="rounded-md border border-border bg-raised p-3">
              <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_120px_150px] sm:items-end">
                <div>
                  <p className="font-semibold">{l.name}</p>
                  <p className="text-xs tabular-nums text-muted">
                    Sisa {l.remaining.toLocaleString('id-ID')} {l.unitName} dari {l.qty.toLocaleString('id-ID')} · PO {rp(l.unitPrice)}/{l.unitName}
                  </p>
                </div>
                <Field label={`Datang (${l.unitName})`} htmlFor={`rp-q-${l.id}`} error={tooMuch ? 'Melebihi sisa PO' : undefined}>
                  <Input id={`rp-q-${l.id}`} inputMode="decimal" className="text-right tabular-nums" value={r.qty} onChange={(e) => upd(l.id, { qty: e.target.value })} />
                </Field>
                <Field label="Harga faktur" htmlFor={`rp-p-${l.id}`}>
                  <Input id={`rp-p-${l.id}`} inputMode="numeric" className="text-right tabular-nums" value={moneyInput(r.price)} onChange={(e) => upd(l.id, { price: e.target.value.replace(/\D/g, '').slice(0, 11) })} />
                </Field>
              </div>
              {priceUp && (
                <p className="mt-1.5 flex items-center gap-1 text-xs font-semibold text-warning-text">
                  <AlertTriangle className="h-3.5 w-3.5" aria-hidden /> Lebih mahal {Math.round(((digits(r.price) - l.unitPrice) / l.unitPrice) * 1000) / 10}% dari PO
                </p>
              )}
              {it?.trackBatches && (
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  <Field label="Kode lot" htmlFor={`rp-b-${l.id}`} hint="Kosongkan untuk kode otomatis">
                    <Input id={`rp-b-${l.id}`} value={r.batchCode} maxLength={40} onChange={(e) => upd(l.id, { batchCode: e.target.value })} />
                  </Field>
                  <Field label="Kedaluwarsa" htmlFor={`rp-e-${l.id}`}>
                    <Input id={`rp-e-${l.id}`} type="date" value={r.expiresOn} onChange={(e) => upd(l.id, { expiresOn: e.target.value })} />
                  </Field>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="mt-4 grid gap-3 rounded-md border border-border p-3 sm:grid-cols-2">
        <div className="space-y-1.5 sm:col-span-2">
          <span className="block text-sm font-semibold">Pembayaran</span>
          <Segmented<Payment>
            label="Pembayaran"
            value={payment}
            onChange={setPayment}
            options={[
              ['payable', 'Tempo (jadi tagihan)'],
              ['cash', 'Tunai'],
              ['bank', 'Transfer bank'],
            ]}
          />
        </div>
        {payment === 'payable' ? (
          <Field label="Jatuh tempo" htmlFor="rp-due" hint={po.supplier.paymentTermsDays ? `Syarat pemasok: ${po.supplier.paymentTermsDays} hari` : undefined}>
            <Input id="rp-due" type="date" value={dueOn} onChange={(e) => setDueOn(e.target.value)} />
          </Field>
        ) : (
          <Field label="Dibayar dari" htmlFor="rp-acc">
            <CashAccountSelect id="rp-acc" value={payAccountId} onChange={setPayAccountId} accounts={cash.data ?? []} label="Dibayar dari" />
          </Field>
        )}
        <Field label="No. faktur / surat jalan" htmlFor="rp-ref">
          <Input id="rp-ref" value={reference} maxLength={60} onChange={(e) => setReference(e.target.value)} placeholder="mis. INV-2291" />
        </Field>
      </div>
      {!can(me.data, 'finance.read') && payment !== 'payable' && <p className="mt-2 text-xs text-muted">Uang keluar tercatat otomatis di jurnal keuangan.</p>}
      {error && (
        <p className="mt-3 text-sm text-danger-text" role="alert">
          {error}
        </p>
      )}
    </Dialog>
  );
}

