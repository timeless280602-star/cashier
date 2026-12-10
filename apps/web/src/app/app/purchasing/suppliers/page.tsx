'use client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Archive, ArchiveRestore, Mail, MapPin, PencilLine, Phone, Plus, Search, Trash2, TrendingDown, TrendingUp, Truck, Users } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { priceChange } from '@tenant-os/domain';
import { api } from '@/lib/api';
import { digits, moneyInput, type Supplier, type SupplierDetail } from '@/lib/finance';
import { can, useMe, useRevealOnNarrow } from '@/lib/hooks';
import { rp } from '@/lib/sales';
import { fmtDate } from '@/lib/stock';
import { errorText, useMoneyRefresh, useSuppliers } from '@/components/money/common';
import { PoDialog } from '@/components/money/po-dialogs';
import { Segmented } from '@/components/money/tabs';
import { ItemSelect, UnitSelect, useItems } from '@/components/stock/dialogs';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { Badge, EmptyState, ErrorState, Skeleton, TableSkeleton } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

export default function SuppliersPage() {
  const me = useMe();
  const [status, setStatus] = useState<'active' | 'archived'>('active');
  const [term, setTerm] = useState('');
  const list = useSuppliers();
  const [sel, setSel] = useState<string | null>(null);
  const panelRef = useRevealOnNarrow<HTMLDivElement>(sel);
  const [editing, setEditing] = useState<Supplier | 'new' | null>(null);
  const manage = can(me.data, 'purchasing.manage');
  const rows = (list.data ?? []).filter((s) => s.status === status && (!term || `${s.name} ${s.contactName ?? ''}`.toLowerCase().includes(term.toLowerCase())));
  const selected = list.data?.find((s) => s.id === sel);

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
          <Input className="h-10 pl-9" aria-label="Cari pemasok" placeholder="Cari pemasok…" value={term} onChange={(e) => setTerm(e.target.value)} />
        </div>
        <Segmented
          label="Status pemasok"
          value={status}
          onChange={setStatus}
          options={[
            ['active', 'Aktif'],
            ['archived', 'Arsip'],
          ]}
        />
        {manage && (
          <Button variant="primary" className="ml-auto" onClick={() => setEditing('new')}>
            <Plus className="h-4 w-4" /> Tambah pemasok
          </Button>
        )}
      </div>
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_440px]">
        <div className="overflow-hidden rounded-lg border border-border bg-surface">
          {list.isLoading ? (
            <TableSkeleton cols={5} />
          ) : list.error ? (
            <ErrorState message={list.error.message} onRetry={() => list.refetch()} />
          ) : !rows.length ? (
            <EmptyState
              icon={<Users className="h-8 w-8" />}
              title={term ? 'Tidak ada pemasok yang cocok' : status === 'active' ? 'Belum ada pemasok' : 'Arsip kosong'}
              body="Simpan pemasok beserta tempo bayarnya. Harga terakhir per bahan tercatat otomatis dari penerimaan barang."
              action={manage && !term && status === 'active' ? <Button onClick={() => setEditing('new')}>Tambah pemasok</Button> : undefined}
            />
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-surface-2 text-left text-xs text-muted">
                  <th className="px-4 py-2.5 font-semibold">Pemasok</th>
                  <th className="px-3 py-2.5 font-semibold">Tempo</th>
                  <th className="hidden px-3 py-2.5 text-right font-semibold md:table-cell">Belanja 90 hari</th>
                  <th className="hidden px-3 py-2.5 font-semibold lg:table-cell">Kirim terakhir</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Hutang</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map((s) => (
                  <tr key={s.id} className={cn('cursor-pointer', sel === s.id ? 'bg-select' : 'hover:bg-surface-2')} onClick={() => setSel(s.id)}>
                    <td className={cn('px-4 py-2.5', sel === s.id && 'shadow-[inset_3px_0_0_var(--copper)]')}>
                      <button
                        className="font-semibold hover:underline"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSel(s.id);
                        }}
                      >
                        {s.name}
                      </button>
                      <p className="text-xs text-muted">
                        {[s.contactName, s.phone].filter(Boolean).join(' · ') || '—'}
                        {s.items ? ` · ${s.items} bahan` : ''}
                      </p>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5">{s.paymentTermsDays ? `${s.paymentTermsDays} hari` : 'Tunai'}</td>
                    <td className="hidden whitespace-nowrap px-3 py-2.5 text-right tabular-nums md:table-cell">{rp(s.spend90d ?? 0)}</td>
                    <td className="hidden whitespace-nowrap px-3 py-2.5 text-muted lg:table-cell">{s.lastDeliveryAt ? fmtDate(s.lastDeliveryAt) : '—'}</td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-right tabular-nums">
                      <p className={cn('font-semibold', !s.openBalance && 'text-muted')}>{rp(s.openBalance ?? 0)}</p>
                      {(s.overdue ?? 0) > 0 && <p className="text-xs font-semibold text-danger-text">{rp(s.overdue!)} telat</p>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <div ref={panelRef} className="scroll-mt-4 xl:sticky xl:top-4">
          {sel && selected ? (
            <SupplierPanel summary={selected} onEdit={() => setEditing(selected)} />
          ) : (
            <div className="hidden rounded-lg border border-dashed border-border p-6 text-sm text-muted xl:block">
              Pilih pemasok untuk melihat kontak, katalog bahan, dan riwayat harganya.
            </div>
          )}
        </div>
      </div>
      {editing && <SupplierDialog supplier={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} onSaved={(id) => setSel(id)} />}
    </>
  );
}

function SupplierPanel({ summary, onEdit }: { summary: Supplier; onEdit: () => void }) {
  const me = useMe();
  const router = useRouter();
  const refresh = useMoneyRefresh();
  const detail = useQuery({ queryKey: ['supplier', summary.id], queryFn: () => api.get<SupplierDetail>(`/purchasing/suppliers/${summary.id}`) });
  const [ordering, setOrdering] = useState(false);
  const [adding, setAdding] = useState(false);
  const manage = can(me.data, 'purchasing.manage');
  const archive = useMutation({
    mutationFn: () => api.patch<Supplier>(`/purchasing/suppliers/${summary.id}`, { status: summary.status === 'active' ? 'archived' : 'active' }),
    onSuccess: (s) => {
      toast.success(`${s.name} ${s.status === 'active' ? 'aktif lagi' : 'diarsipkan'}`);
      refresh();
    },
    onError: (e) => toast.error(errorText(e)),
  });
  const remove = useMutation({
    mutationFn: (itemId: string) => api.del<SupplierDetail>(`/purchasing/suppliers/${summary.id}/items/${itemId}`),
    onSuccess: () => refresh(),
    onError: (e) => toast.error(errorText(e)),
  });
  const s = summary;
  return (
    <section aria-label={`Detail ${s.name}`} className="overflow-hidden rounded-lg border border-border bg-surface">
      <header className="border-b border-border p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-lg font-bold leading-snug">{s.name}</h2>
            <p className="text-sm text-muted">{s.paymentTermsDays ? `Tempo ${s.paymentTermsDays} hari setelah barang diterima` : 'Bayar tunai saat terima'}</p>
          </div>
          {s.status === 'archived' && <Badge>Arsip</Badge>}
        </div>
        <ul className="mt-3 space-y-1 text-sm">
          {s.contactName && <li className="font-semibold">{s.contactName}</li>}
          {s.phone && (
            <li>
              <a href={`tel:${s.phone}`} className="inline-flex items-center gap-2 hover:underline">
                <Phone className="h-3.5 w-3.5 text-muted" aria-hidden /> {s.phone}
              </a>
            </li>
          )}
          {s.email && (
            <li>
              <a href={`mailto:${s.email}`} className="inline-flex items-center gap-2 hover:underline">
                <Mail className="h-3.5 w-3.5 text-muted" aria-hidden /> {s.email}
              </a>
            </li>
          )}
          {s.address && (
            <li className="flex gap-2 text-muted">
              <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden /> {s.address}
            </li>
          )}
          {(s.taxId || s.bankAccount) && (
            <li className="text-xs text-muted">{[s.taxId && `NPWP ${s.taxId}`, s.bankAccount && `Rek. ${s.bankAccount}`].filter(Boolean).join(' · ')}</li>
          )}
        </ul>
        {s.note && <p className="mt-2 rounded-md bg-surface-2 px-3 py-2 text-sm">{s.note}</p>}
      </header>
      <dl className="grid grid-cols-3 gap-px border-b border-border bg-border text-sm">
        <div className="bg-surface px-4 py-2.5">
          <dt className="text-xs text-muted">Hutang</dt>
          <dd className="font-semibold tabular-nums">{rp(s.openBalance ?? 0)}</dd>
        </div>
        <div className="bg-surface px-4 py-2.5">
          <dt className="text-xs text-muted">Telat</dt>
          <dd className={cn('font-semibold tabular-nums', (s.overdue ?? 0) > 0 && 'text-danger-text')}>{rp(s.overdue ?? 0)}</dd>
        </div>
        <div className="bg-surface px-4 py-2.5">
          <dt className="text-xs text-muted">Belanja 90 hr</dt>
          <dd className="font-semibold tabular-nums">{rp(s.spend90d ?? 0)}</dd>
        </div>
      </dl>
      {manage && (
        <div className="flex flex-wrap gap-2 border-b border-border p-4">
          {s.status === 'active' && (
            <Button variant="primary" onClick={() => setOrdering(true)}>
              <Truck className="h-4 w-4" /> Buat PO
            </Button>
          )}
          <Button onClick={onEdit}>
            <PencilLine className="h-4 w-4" /> Ubah
          </Button>
          <Button variant="ghost" loading={archive.isPending} onClick={() => archive.mutate()}>
            {s.status === 'active' ? <Archive className="h-4 w-4" /> : <ArchiveRestore className="h-4 w-4" />}
            {s.status === 'active' ? 'Arsipkan' : 'Aktifkan'}
          </Button>
        </div>
      )}
      <div className="p-4">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h3 className="text-xs font-bold uppercase tracking-wide text-muted">Katalog & riwayat harga</h3>
          {manage && !adding && (
            <button className="text-xs font-semibold text-info-text hover:underline" onClick={() => setAdding(true)}>
              + Tambah bahan
            </button>
          )}
        </div>
        {adding && <AddItemForm supplierId={s.id} onDone={() => setAdding(false)} />}
        {detail.isLoading ? (
          <Skeleton className="h-32 w-full" />
        ) : detail.error ? (
          <ErrorState message={detail.error.message} onRetry={() => detail.refetch()} />
        ) : !detail.data?.items.length ? (
          <p className="text-sm text-muted">Belum ada bahan. Bahan masuk ke katalog otomatis saat diterima dari pemasok ini.</p>
        ) : (
          <ul className="divide-y divide-border">
            {detail.data.items.map((i) => {
              const [last, prev] = i.history;
              const ch = last && prev ? priceChange(prev.perBase, last.perBase) : null;
              return (
                <li key={i.itemId} className="py-2.5">
                  <div className="flex items-baseline justify-between gap-3">
                    <p className="min-w-0 truncate font-semibold">
                      {i.name}
                      {i.supplierSku && <span className="ml-2 font-mono text-xs font-normal text-muted">{i.supplierSku}</span>}
                    </p>
                    <p className="flex items-center gap-1 whitespace-nowrap text-sm font-semibold tabular-nums">
                      {i.lastPrice != null ? `${rp(i.lastPrice)}/${i.unitName}` : '—'}
                      {manage && (
                        <button className="-mr-1 rounded p-1 text-muted hover:text-danger-text" aria-label={`Hapus ${i.name} dari katalog`} onClick={() => remove.mutate(i.itemId)}>
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </p>
                  </div>
                  <div className="mt-0.5 flex items-center justify-between gap-3 text-xs text-muted">
                    <span>
                      {i.unitName !== i.baseUnit ? `1 ${i.unitName} = ${i.unitFactor.toLocaleString('id-ID')} ${i.baseUnit}` : `per ${i.baseUnit}`}
                      {i.lastPriceAt ? ` · ${fmtDate(i.lastPriceAt)}` : ''}
                    </span>
                    {ch && (
                      <span className={cn('inline-flex items-center gap-1 font-semibold', ch.up ? 'text-danger-text' : 'text-success-text')}>
                        {ch.up ? <TrendingUp className="h-3.5 w-3.5" aria-hidden /> : <TrendingDown className="h-3.5 w-3.5" aria-hidden />}
                        {ch.up ? '+' : ''}
                        {ch.pct.toLocaleString('id-ID')}%
                      </span>
                    )}
                  </div>
                  {i.history.length > 1 && <PriceTrail history={i.history} unit={i.baseUnit} />}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {ordering && <PoDialog supplierId={s.id} onClose={() => setOrdering(false)} onSaved={(id) => router.push(`/app/purchasing?id=${id}`)} />}
    </section>
  );
}

/** Last deliveries' cost per base unit, oldest to newest, as a row of ticks. */
function PriceTrail({ history, unit }: { history: SupplierDetail['items'][number]['history']; unit: string }) {
  const pts = [...history].reverse();
  const max = Math.max(...pts.map((p) => p.perBase));
  const min = Math.min(...pts.map((p) => p.perBase));
  return (
    <div className="mt-2 flex h-8 items-end gap-1" role="img" aria-label={`Harga per ${unit} ${pts.length} penerimaan terakhir: ${pts.map((p) => rp(Math.round(p.perBase))).join(', ')}`}>
      {pts.map((p, idx) => {
        const h = max === min ? 60 : 25 + ((p.perBase - min) / (max - min)) * 75;
        return (
          <div
            key={idx}
            className={cn('w-3 rounded-sm', idx === pts.length - 1 ? 'bg-copper' : 'bg-edge')}
            style={{ height: `${h}%` }}
            title={`${fmtDate(p.at.slice(0, 10))}: ${rp(p.unitPrice)}/${p.unitName}`}
          />
        );
      })}
    </div>
  );
}

function AddItemForm({ supplierId, onDone }: { supplierId: string; onDone: () => void }) {
  const items = useItems();
  const refresh = useMoneyRefresh();
  const [itemId, setItemId] = useState('');
  const [unit, setUnit] = useState('');
  const [price, setPrice] = useState('');
  const [sku, setSku] = useState('');
  const item = items.data?.find((i) => i.id === itemId);
  const save = useMutation({
    mutationFn: () => api.put<SupplierDetail>(`/purchasing/suppliers/${supplierId}/items`, { itemId, unit: unit || item?.baseUnit, lastPrice: price ? digits(price) : null, supplierSku: sku.trim() || null }),
    onSuccess: () => {
      refresh();
      onDone();
    },
    onError: (e) => toast.error(errorText(e)),
  });
  return (
    <div className="mb-3 grid gap-2 rounded-md border border-border bg-raised p-3 sm:grid-cols-2">
      <div className="sm:col-span-2">
        <ItemSelect id="sup-item" items={items.data ?? []} value={itemId} onChange={(v) => { setItemId(v); setUnit(''); }} />
      </div>
      <UnitSelect item={item} value={unit || item?.baseUnit || ''} onChange={setUnit} label="Satuan beli" />
      <Input aria-label="Harga per satuan" inputMode="numeric" placeholder="Harga (opsional)" value={price} onChange={(e) => setPrice(moneyInput(e.target.value))} />
      <Input aria-label="Kode di pemasok" placeholder="Kode di pemasok (opsional)" value={sku} maxLength={40} onChange={(e) => setSku(e.target.value)} />
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onDone}>
          Batal
        </Button>
        <Button variant="primary" disabled={!itemId} loading={save.isPending} onClick={() => save.mutate()}>
          Simpan
        </Button>
      </div>
    </div>
  );
}

function SupplierDialog({ supplier, onClose, onSaved }: { supplier?: Supplier; onClose: () => void; onSaved: (id: string) => void }) {
  const refresh = useMoneyRefresh();
  const [f, setF] = useState({
    name: supplier?.name ?? '',
    contactName: supplier?.contactName ?? '',
    phone: supplier?.phone ?? '',
    email: supplier?.email ?? '',
    address: supplier?.address ?? '',
    paymentTermsDays: String(supplier?.paymentTermsDays ?? 0),
    taxId: supplier?.taxId ?? '',
    bankAccount: supplier?.bankAccount ?? '',
    note: supplier?.note ?? '',
  });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: f.name.trim(),
        contactName: f.contactName.trim() || null,
        phone: f.phone.trim() || null,
        email: f.email.trim() || null,
        address: f.address.trim() || null,
        paymentTermsDays: Number(f.paymentTermsDays) || 0,
        taxId: f.taxId.trim() || null,
        bankAccount: f.bankAccount.trim() || null,
        note: f.note.trim() || null,
      };
      return supplier ? api.patch<Supplier>(`/purchasing/suppliers/${supplier.id}`, body) : api.post<Supplier>('/purchasing/suppliers', body);
    },
    onSuccess: (s) => {
      toast.success(supplier ? `${s.name} diperbarui` : `${s.name} ditambahkan`);
      refresh();
      onSaved(s.id);
      onClose();
    },
    onError: (e) => toast.error(errorText(e)),
  });
  return (
    <Dialog
      open
      wide
      onOpenChange={(o) => !o && onClose()}
      title={supplier ? `Ubah ${supplier.name}` : 'Pemasok baru'}
      description="Tempo bayar dipakai untuk jatuh tempo tagihan saat barang diterima secara tempo."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Batal
          </Button>
          <Button variant="primary" disabled={!f.name.trim()} loading={save.isPending} onClick={() => save.mutate()}>
            Simpan
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Nama pemasok" htmlFor="sup-name">
          <Input id="sup-name" value={f.name} maxLength={80} onChange={set('name')} placeholder="mis. CV Susu Segar Lembang" />
        </Field>
        <Field label="Tempo bayar (hari)" htmlFor="sup-terms" hint="0 = bayar tunai saat terima">
          <Input id="sup-terms" type="number" min={0} max={365} value={f.paymentTermsDays} onChange={set('paymentTermsDays')} />
        </Field>
        <Field label="Nama kontak" htmlFor="sup-contact">
          <Input id="sup-contact" value={f.contactName} maxLength={80} onChange={set('contactName')} />
        </Field>
        <Field label="Telepon / WhatsApp" htmlFor="sup-phone">
          <Input id="sup-phone" inputMode="tel" value={f.phone} maxLength={30} onChange={set('phone')} />
        </Field>
        <Field label="Email" htmlFor="sup-email">
          <Input id="sup-email" type="email" value={f.email} maxLength={120} onChange={set('email')} />
        </Field>
        <Field label="NPWP" htmlFor="sup-tax">
          <Input id="sup-tax" value={f.taxId} maxLength={40} onChange={set('taxId')} />
        </Field>
        <Field label="Rekening bank" htmlFor="sup-bank">
          <Input id="sup-bank" value={f.bankAccount} maxLength={120} onChange={set('bankAccount')} placeholder="BCA 123… a.n. …" />
        </Field>
        <Field label="Alamat" htmlFor="sup-address">
          <Input id="sup-address" value={f.address} maxLength={300} onChange={set('address')} />
        </Field>
        <div className="sm:col-span-2">
          <Field label="Catatan" htmlFor="sup-note">
            <Input id="sup-note" value={f.note} maxLength={300} onChange={set('note')} placeholder="mis. Kirim Selasa & Jumat, minimal order 2 karton" />
          </Field>
        </div>
      </div>
    </Dialog>
  );
}
