'use client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Plus, Trash2, Undo2 } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { digits, moneyInput, SETTLEMENT_LABEL, type Bill, type PurchaseReturnRow, type SupplierDetail } from '@/lib/finance';
import { can, useMe, useRevealOnNarrow } from '@/lib/hooks';
import { newKey, rp } from '@/lib/sales';
import { fmtDate, fmtTime, parseQty } from '@/lib/stock';
import { CashAccountSelect, errorText, LocationSelect, SupplierSelect, useCashAccounts, useMoneyRefresh, useStockLocations, useSuppliers } from '@/components/money/common';
import { Segmented } from '@/components/money/tabs';
import { ItemSelect, UnitSelect, useItems } from '@/components/stock/dialogs';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';
import { Badge, EmptyState, ErrorState, TableSkeleton } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

export default function ReturnsPage() {
  const me = useMe();
  const list = useQuery({ queryKey: ['returns'], queryFn: () => api.get<PurchaseReturnRow[]>('/purchasing/returns') });
  const [sel, setSel] = useState<string | null>(null);
  const panelRef = useRevealOnNarrow<HTMLDivElement>(sel);
  const [creating, setCreating] = useState(false);
  const manage = can(me.data, 'purchasing.manage');
  const r = list.data?.find((x) => x.id === sel);

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <p className="text-sm text-muted">Barang keluar dari stok pada HPP rata-rata; pemasok memotong tagihan atau mengembalikan uang.</p>
        {manage && (
          <Button variant="primary" className="ml-auto" onClick={() => setCreating(true)}>
            <Plus className="h-4 w-4" /> Retur ke pemasok
          </Button>
        )}
      </div>
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_400px]">
        <div className="overflow-hidden rounded-lg border border-border bg-surface">
          {list.isLoading ? (
            <TableSkeleton cols={4} />
          ) : list.error ? (
            <ErrorState message={list.error.message} onRetry={() => list.refetch()} />
          ) : !list.data?.length ? (
            <EmptyState icon={<Undo2 className="h-8 w-8" />} title="Belum ada retur" body="Catat barang rusak atau salah kirim yang dikembalikan ke pemasok." action={manage ? <Button onClick={() => setCreating(true)}>Retur ke pemasok</Button> : undefined} />
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-surface-2 text-left text-xs text-muted">
                  <th className="px-4 py-2.5 font-semibold">Retur</th>
                  <th className="px-3 py-2.5 font-semibold">Pemasok</th>
                  <th className="hidden px-3 py-2.5 font-semibold md:table-cell">Penyelesaian</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Nilai</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {list.data.map((x) => (
                  <tr key={x.id} className={cn('cursor-pointer', sel === x.id ? 'bg-select' : 'hover:bg-surface-2')} onClick={() => setSel(x.id)}>
                    <td className={cn('px-4 py-2.5', sel === x.id && 'shadow-[inset_3px_0_0_var(--copper)]')}>
                      <button
                        className="font-mono font-semibold hover:underline"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSel(x.id);
                        }}
                      >
                        {x.number}
                      </button>
                      <p className="text-xs text-muted">{fmtTime(x.createdAt)}</p>
                    </td>
                    <td className="px-3 py-2.5">
                      <p className="font-semibold">{x.supplier.name}</p>
                      <p className="line-clamp-1 text-xs text-muted">{x.reason}</p>
                    </td>
                    <td className="hidden px-3 py-2.5 md:table-cell">
                      <Badge tone={x.settlement === 'credit' ? 'info' : 'success'}>{SETTLEMENT_LABEL[x.settlement]}</Badge>
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-right font-semibold tabular-nums">{rp(x.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <div ref={panelRef} className="scroll-mt-4 xl:sticky xl:top-4">
          {r ? (
            <section aria-label={`Detail ${r.number}`} className="overflow-hidden rounded-lg border border-border bg-surface">
              <header className="border-b border-border p-4">
                <p className="font-mono text-xs font-semibold text-muted">{r.number}</p>
                <h2 className="text-lg font-bold leading-snug">{r.supplier.name}</h2>
                <p className="text-sm text-muted">
                  Dari {r.location.name} · {fmtTime(r.createdAt)}
                </p>
                <p className="mt-2 rounded-md bg-surface-2 px-3 py-2 text-sm">{r.reason}</p>
              </header>
              <ul className="divide-y divide-border">
                {r.lines.map((l) => (
                  <li key={l.itemId} className="flex items-baseline justify-between gap-3 px-4 py-2.5 text-sm">
                    <span>
                      <span className="font-semibold">{l.name}</span>
                      <span className="block text-xs tabular-nums text-muted">
                        {l.unitQty.toLocaleString('id-ID')} {l.unitName} × {rp(l.unitPrice)}
                      </span>
                    </span>
                    <span className="tabular-nums">{rp(l.value)}</span>
                  </li>
                ))}
              </ul>
              <dl className="space-y-1.5 border-t border-border bg-surface-2 px-4 py-3 text-sm">
                <div className="flex justify-between">
                  <dt className="text-muted">Nilai yang dikreditkan pemasok</dt>
                  <dd className="font-semibold tabular-nums">{rp(r.total)}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted">Nilai stok yang keluar (HPP rata-rata)</dt>
                  <dd className="tabular-nums">{rp(r.stockValue)}</dd>
                </div>
                {r.total !== r.stockValue && (
                  <div className="flex justify-between">
                    <dt className="text-muted">Selisih harga beli</dt>
                    <dd className={cn('tabular-nums', r.total < r.stockValue ? 'text-danger-text' : 'text-success-text')}>{rp(r.total - r.stockValue)}</dd>
                  </div>
                )}
              </dl>
              <p className="border-t border-border px-4 py-3 text-sm">
                {SETTLEMENT_LABEL[r.settlement]}
                {r.bill && (
                  <>
                    {' · '}
                    <Link href={`/app/purchasing/bills?id=${r.bill.id}`} className="font-semibold text-info-text hover:underline">
                      {r.bill.number}
                    </Link>
                  </>
                )}
              </p>
            </section>
          ) : (
            <div className="hidden rounded-lg border border-dashed border-border p-6 text-sm text-muted xl:block">Pilih retur untuk melihat rinciannya.</div>
          )}
        </div>
      </div>
      {creating && <ReturnDialog onClose={() => setCreating(false)} onSaved={setSel} />}
    </>
  );
}

interface Line {
  k: string;
  itemId: string;
  qty: string;
  unit: string;
  price: string;
}
const blank = (): Line => ({ k: newKey(), itemId: '', qty: '', unit: '', price: '' });

function ReturnDialog({ onClose, onSaved }: { onClose: () => void; onSaved: (id: string) => void }) {
  const items = useItems();
  const suppliers = useSuppliers();
  const locations = useStockLocations();
  const cash = useCashAccounts();
  const refresh = useMoneyRefresh();
  const key = useRef(newKey());
  const [supplierId, setSupplierId] = useState('');
  const [locationId, setLocationId] = useState('');
  const [settlement, setSettlement] = useState<'credit' | 'cash' | 'bank'>('credit');
  const [billId, setBillId] = useState('');
  const [accountId, setAccountId] = useState('');
  const [reason, setReason] = useState('');
  const [lines, setLines] = useState<Line[]>([blank()]);
  useEffect(() => {
    if (!locationId && locations.data?.length) setLocationId((locations.data.find((l) => l.kind === 'outlet') ?? locations.data[0]!).id);
  }, [locations.data, locationId]);
  const catalog = useQuery({ queryKey: ['supplier', supplierId], queryFn: () => api.get<SupplierDetail>(`/purchasing/suppliers/${supplierId}`), enabled: !!supplierId });
  const bills = useQuery({
    queryKey: ['bills', 'open', supplierId],
    queryFn: () => api.get<{ items: Bill[] }>(`/purchasing/bills?status=open&supplierId=${supplierId}`),
    enabled: !!supplierId && settlement === 'credit',
  });
  const openBills = bills.data?.items ?? [];
  const cashAccounts = (cash.data ?? []).filter((a) => (settlement === 'cash' ? a.systemKey !== 'BANK' : a.systemKey !== 'CASH'));
  const account = accountId || cashAccounts.find((a) => a.systemKey === (settlement === 'cash' ? 'CASH' : 'BANK'))?.id || cashAccounts[0]?.id || '';
  const byId = (id: string) => items.data?.find((i) => i.id === id);
  const upd = (k: string, p: Partial<Line>) => setLines((ls) => ls.map((l) => (l.k === k ? { ...l, ...p } : l)));
  const total = lines.reduce((a, l) => a + Math.round((parseQty(l.qty) ?? 0) * digits(l.price)), 0);
  const ready = supplierId && locationId && reason.trim().length >= 3 && lines.every((l) => l.itemId && (parseQty(l.qty) ?? 0) > 0 && l.price !== '') && (settlement === 'credit' ? openBills.length > 0 : !!account);

  const save = useMutation({
    mutationFn: () =>
      api.post<{ id: string; number: string; total: number; stockValue: number }>('/purchasing/returns', {
        clientRef: key.current,
        supplierId,
        locationId,
        settlement,
        billId: settlement === 'credit' ? billId || null : null,
        accountId: settlement === 'credit' ? null : account,
        reason: reason.trim(),
        lines: lines.map((l) => ({ itemId: l.itemId, qty: parseQty(l.qty), unit: l.unit || byId(l.itemId)?.baseUnit, unitPrice: digits(l.price) })),
      }),
    onSuccess: (r) => {
      toast.success(`${r.number} tercatat`, { description: `${rp(r.total)} ${settlement === 'credit' ? 'memotong tagihan' : 'kembali ke ' + (settlement === 'cash' ? 'kas' : 'bank')}` });
      refresh();
      onSaved(r.id);
      onClose();
    },
    onError: (e) => toast.error(errorText(e)),
  });

  return (
    <Dialog
      open
      wide
      onOpenChange={(o) => !o && onClose()}
      title="Retur ke pemasok"
      description="Stok berkurang sebanyak yang dikembalikan. Harga diisi dari harga terakhir pemasok; ubah jika pemasok menyetujui nilai lain."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Batal
          </Button>
          <Button variant="primary" disabled={!ready} loading={save.isPending} onClick={() => save.mutate()}>
            Catat retur {total ? rp(total) : ''}
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Pemasok" htmlFor="ret-supplier">
          <SupplierSelect id="ret-supplier" value={supplierId} onChange={(v) => { setSupplierId(v); setBillId(''); }} suppliers={suppliers.data ?? []} />
        </Field>
        <Field label="Dikeluarkan dari" htmlFor="ret-location">
          <LocationSelect id="ret-location" value={locationId} onChange={setLocationId} locations={locations.data ?? []} label="Dikeluarkan dari" />
        </Field>
      </div>
      <div className="mt-4 space-y-2">
        {lines.map((l, i) => {
          const it = byId(l.itemId);
          return (
            <div key={l.k} className="grid grid-cols-[minmax(0,1fr)_88px_110px_120px_36px] items-end gap-2">
              <ItemSelect
                id={`ret-item-${i}`}
                items={items.data ?? []}
                value={l.itemId}
                onChange={(v) => {
                  const c = catalog.data?.items.find((x) => x.itemId === v);
                  upd(l.k, { itemId: v, unit: c?.unitName ?? byId(v)?.baseUnit ?? '', price: c?.lastPrice != null ? moneyInput(String(c.lastPrice)) : '' });
                }}
              />
              <Input aria-label={`Jumlah baris ${i + 1}`} inputMode="decimal" placeholder="Jml" value={l.qty} onChange={(e) => upd(l.k, { qty: e.target.value })} />
              <UnitSelect item={it} value={l.unit || it?.baseUnit || ''} onChange={(u) => upd(l.k, { unit: u })} label={`Satuan baris ${i + 1}`} />
              <Input aria-label={`Harga per satuan baris ${i + 1}`} inputMode="numeric" placeholder="Harga" value={l.price} onChange={(e) => upd(l.k, { price: moneyInput(e.target.value) })} />
              <button
                className="flex h-11 items-center justify-center rounded-md text-muted hover:text-danger-text disabled:opacity-40"
                aria-label={`Hapus baris ${i + 1}`}
                disabled={lines.length === 1}
                onClick={() => setLines((ls) => ls.filter((x) => x.k !== l.k))}
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          );
        })}
        <button className="text-sm font-semibold text-info-text hover:underline" onClick={() => setLines((ls) => [...ls, blank()])}>
          + Tambah bahan
        </button>
      </div>
      <div className="mt-4 space-y-3 rounded-md border border-border bg-surface-2 p-3">
        <Segmented
          label="Penyelesaian"
          value={settlement}
          onChange={(v) => {
            setSettlement(v);
            setAccountId('');
          }}
          options={[
            ['credit', 'Potong tagihan'],
            ['cash', 'Uang kembali tunai'],
            ['bank', 'Uang kembali ke bank'],
          ]}
        />
        {settlement === 'credit' ? (
          supplierId && !bills.isLoading && !openBills.length ? (
            <p className="text-sm font-semibold text-warning-text">Pemasok ini tidak punya tagihan terbuka. Pilih uang kembali.</p>
          ) : (
            <Select aria-label="Tagihan yang dipotong" value={billId} onChange={(e) => setBillId(e.target.value)} disabled={!supplierId}>
              <option value="">Tagihan terbuka paling lama</option>
              {openBills.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.number} · sisa {rp(b.open)} · tempo {fmtDate(b.dueOn)}
                </option>
              ))}
            </Select>
          )
        ) : (
          <CashAccountSelect id="ret-account" value={account} onChange={setAccountId} accounts={cashAccounts} label="Uang masuk ke" />
        )}
        <Field label="Alasan" htmlFor="ret-reason">
          <Input id="ret-reason" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder="mis. Susu basi saat datang" />
        </Field>
      </div>
    </Dialog>
  );
}
