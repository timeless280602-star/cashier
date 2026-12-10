'use client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { CalendarClock, CheckCircle2, PackageCheck, PencilLine, Plus, Send, Truck, XCircle } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { PAYMENT_LABEL, PO_STATUS, BILL_STATUS, type PoDetail, type PoSummary } from '@/lib/finance';
import { can, useMe, useRevealOnNarrow } from '@/lib/hooks';
import { rp } from '@/lib/sales';
import { daysUntil, fmtDate, fmtTime } from '@/lib/stock';
import { errorText, Progress, useMoneyRefresh, useSuppliers } from '@/components/money/common';
import { PoDialog, ReceivePoDialog } from '@/components/money/po-dialogs';
import { Segmented } from '@/components/money/tabs';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';
import { Badge, EmptyState, ErrorState, Skeleton, TableSkeleton } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

type View = 'open' | 'received' | '';

export default function PurchaseOrdersPage() {
  return (
    <Suspense>
      <PurchaseOrders />
    </Suspense>
  );
}

function PurchaseOrders() {
  const me = useMe();
  const sp = useSearchParams();
  const [view, setView] = useState<View>(sp.get('id') ? '' : 'open');
  const [supplierId, setSupplierId] = useState('');
  const suppliers = useSuppliers();
  const list = useQuery({
    queryKey: ['purchase-orders', view, supplierId],
    queryFn: () => api.get<PoSummary[]>(`/purchasing/orders?${new URLSearchParams({ ...(view ? { status: view } : {}), ...(supplierId ? { supplierId } : {}) })}`),
    placeholderData: (p) => p,
  });
  const [sel, setSel] = useState<string | null>(sp.get('id'));
  const panelRef = useRevealOnNarrow<HTMLDivElement>(sel);
  const [creating, setCreating] = useState(false);
  const manage = can(me.data, 'purchasing.manage');

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Segmented<View>
          label="Status PO"
          value={view}
          onChange={setView}
          options={[
            ['open', 'Berjalan'],
            ['received', 'Diterima lengkap'],
            ['', 'Semua'],
          ]}
        />
        <Select className="h-10 w-56" aria-label="Filter pemasok" value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
          <option value="">Semua pemasok</option>
          {(suppliers.data ?? []).map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </Select>
        {manage && (
          <Button variant="primary" className="ml-auto" onClick={() => setCreating(true)}>
            <Plus className="h-4 w-4" /> Buat PO
          </Button>
        )}
      </div>
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_460px]">
        <div className="overflow-hidden rounded-lg border border-border bg-surface">
          {list.isLoading ? (
            <TableSkeleton cols={5} />
          ) : list.error ? (
            <ErrorState message={list.error.message} onRetry={() => list.refetch()} />
          ) : !list.data?.length ? (
            <EmptyState
              icon={<Truck className="h-8 w-8" />}
              title={view === 'open' ? 'Tidak ada PO berjalan' : 'Belum ada PO'}
              body="Buat PO ke pemasok. Stok baru bertambah ketika barangnya diterima."
              action={manage ? <Button onClick={() => setCreating(true)}>Buat PO</Button> : undefined}
            />
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-surface-2 text-left text-xs text-muted">
                  <th className="px-4 py-2.5 font-semibold">PO</th>
                  <th className="px-3 py-2.5 font-semibold">Pemasok</th>
                  <th className="hidden px-3 py-2.5 font-semibold 2xl:table-cell">Diterima</th>
                  <th className="px-3 py-2.5 font-semibold">Status</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Nilai</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {list.data.map((p) => {
                  const late = p.expectedOn && ['approved', 'partially_received'].includes(p.status) && daysUntil(p.expectedOn) < 0;
                  return (
                    <tr key={p.id} className={cn('cursor-pointer', sel === p.id ? 'bg-select' : 'hover:bg-surface-2')} onClick={() => setSel(p.id)}>
                      <td className={cn('whitespace-nowrap px-4 py-2.5', sel === p.id && 'shadow-[inset_3px_0_0_var(--copper)]')}>
                        <button
                          className="font-mono font-semibold hover:underline"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSel(p.id);
                          }}
                        >
                          {p.number}
                        </button>
                        <p className={cn('text-xs', late ? 'font-semibold text-danger-text' : 'text-muted')}>
                          {p.expectedOn ? `${late ? 'Telat, ' : 'Datang '}${shortDate(p.expectedOn)}` : fmtTime(p.createdAt)}
                        </p>
                      </td>
                      <td className="px-3 py-2.5">
                        <p className="font-semibold">{p.supplier.name}</p>
                        <p className="text-xs text-muted">
                          {p.location.name} · {p.lines} bahan
                        </p>
                      </td>
                      <td className="hidden w-40 px-3 py-2.5 2xl:table-cell">
                        <Progress value={p.progress} tone={p.progress >= 100 ? 'success' : 'copper'} label={`Diterima ${p.progress}%`} />
                        <p className="mt-1 text-xs tabular-nums text-muted">{p.progress}%</p>
                      </td>
                      <td className="px-3 py-2.5">
                        <Badge tone={PO_STATUS[p.status][1]}>{PO_STATUS[p.status][0]}</Badge>
                        {p.status === 'partially_received' && <p className="mt-1 text-xs tabular-nums text-muted 2xl:hidden">{p.progress}% diterima</p>}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-right font-semibold tabular-nums">{rp(p.total)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
        <div ref={panelRef} className="scroll-mt-4 xl:sticky xl:top-4">
          {sel ? (
            <PoPanel id={sel} />
          ) : (
            <div className="hidden rounded-lg border border-dashed border-border p-6 text-sm text-muted xl:block">
              Pilih PO untuk melihat isinya, menyetujui, atau mencatat barang yang datang.
            </div>
          )}
        </div>
      </div>
      {creating && <PoDialog onClose={() => setCreating(false)} onSaved={(id) => setSel(id)} />}
    </>
  );
}

function PoPanel({ id }: { id: string }) {
  const refresh = useMoneyRefresh();
  const po = useQuery({ queryKey: ['purchase-order', id], queryFn: () => api.get<PoDetail>(`/purchasing/orders/${id}`) });
  const [dialog, setDialog] = useState<null | 'edit' | 'receive' | 'cancel' | 'close'>(null);
  const act = useMutation({
    mutationFn: (a: 'submit' | 'approve') => api.post<PoDetail>(`/purchasing/orders/${id}/${a}`),
    onSuccess: (r) => {
      toast.success(`${r.number} · ${PO_STATUS[r.status][0]}`);
      refresh();
    },
    onError: (e) => toast.error(errorText(e)),
  });
  if (po.isLoading) return <Skeleton className="h-96 w-full" />;
  if (po.error || !po.data) return <ErrorState message={po.error?.message ?? 'PO tidak ditemukan'} onRetry={() => po.refetch()} />;
  const p = po.data;
  const ordered = p.lines.reduce((a, l) => a + l.value, 0);
  const receivedValue = p.lines.reduce((a, l) => a + Math.round(l.received * l.unitPrice), 0);
  return (
    <section aria-label={`Detail ${p.number}`} className="overflow-hidden rounded-lg border border-border bg-surface">
      <header className="border-b border-border p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="font-mono text-xs font-semibold text-muted">{p.number}</p>
            <h2 className="text-lg font-bold leading-snug">{p.supplier.name}</h2>
            <p className="text-sm text-muted">
              Ke {p.location.name}
              {p.expectedOn && (
                <>
                  {' · '}
                  <CalendarClock className="mb-0.5 inline h-3.5 w-3.5" aria-hidden /> datang {fmtDate(p.expectedOn)}
                </>
              )}
            </p>
          </div>
          <Badge tone={PO_STATUS[p.status][1]}>{PO_STATUS[p.status][0]}</Badge>
        </div>
        {p.note && <p className="mt-2 rounded-md bg-surface-2 px-3 py-2 text-sm">{p.note}</p>}
      </header>

      <div className="divide-y divide-border">
        {p.lines.map((l) => {
          const pctDone = l.qty ? Math.round((l.received / l.qty) * 100) : 0;
          return (
            <div key={l.id} className="px-4 py-3">
              <div className="flex items-baseline justify-between gap-3">
                <p className="font-semibold">{l.name}</p>
                <p className="whitespace-nowrap text-sm tabular-nums">{rp(l.value)}</p>
              </div>
              <p className="text-xs tabular-nums text-muted">
                {fmtN(l.qty)} {l.unitName} × {rp(l.unitPrice)}
                {l.unitName !== l.baseUnit && ` · 1 ${l.unitName} = ${fmtN(l.unitFactor)} ${l.baseUnit}`}
              </p>
              {p.status !== 'draft' && p.status !== 'submitted' && p.status !== 'cancelled' && (
                <div className="mt-2 flex items-center gap-3">
                  <Progress value={pctDone} tone={pctDone >= 100 ? 'success' : 'copper'} label={`${l.name} diterima ${pctDone}%`} />
                  <span className="whitespace-nowrap text-xs tabular-nums text-muted">
                    {fmtN(l.received)}/{fmtN(l.qty)} {l.unitName}
                  </span>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="flex items-center justify-between border-y border-border bg-surface-2 px-4 py-2.5 text-sm">
        <span className="text-muted">{p.receipts.length ? `Diterima ${rp(receivedValue)} dari` : 'Total PO'}</span>
        <span className="font-bold tabular-nums">{rp(ordered)}</span>
      </div>

      {(p.can.receive || p.can.approve || p.can.submit || p.can.edit || p.can.close || p.can.cancel) && (
        <div className="flex flex-wrap gap-2 border-b border-border p-4">
          {p.can.receive && (
            <Button variant="primary" onClick={() => setDialog('receive')}>
              <PackageCheck className="h-4 w-4" /> Terima barang
            </Button>
          )}
          {p.can.approve && (
            <Button variant="primary" loading={act.isPending} onClick={() => act.mutate('approve')}>
              <CheckCircle2 className="h-4 w-4" /> Setujui PO
            </Button>
          )}
          {p.can.submit && (
            <Button variant={p.can.approve ? 'secondary' : 'primary'} loading={act.isPending} onClick={() => act.mutate('submit')}>
              <Send className="h-4 w-4" /> Ajukan
            </Button>
          )}
          {p.can.edit && (
            <Button onClick={() => setDialog('edit')}>
              <PencilLine className="h-4 w-4" /> Ubah
            </Button>
          )}
          {p.can.close && <Button onClick={() => setDialog('close')}>Tutup sisa PO</Button>}
          {p.can.cancel && (
            <Button variant="danger" onClick={() => setDialog('cancel')}>
              <XCircle className="h-4 w-4" /> Batalkan
            </Button>
          )}
        </div>
      )}

      {p.receipts.length > 0 && (
        <div className="border-b border-border p-4">
          <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-muted">Penerimaan</h3>
          <ul className="space-y-2">
            {p.receipts.map((r) => (
              <li key={r.id} className="rounded-md border border-border bg-raised px-3 py-2 text-sm">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-semibold">{fmtTime(r.createdAt)}</span>
                  <span className="font-semibold tabular-nums">{rp(r.total)}</span>
                </div>
                <p className="text-xs text-muted">
                  {r.lines} bahan · {PAYMENT_LABEL[r.payment]}
                  {r.reference ? ` · ${r.reference}` : ''}
                  {r.createdBy ? ` · ${r.createdBy}` : ''}
                </p>
                {r.bill && (
                  <Link href={`/app/purchasing/bills?id=${r.bill.id}`} className="mt-1 inline-flex items-center gap-2 text-xs font-semibold text-info-text hover:underline">
                    {r.bill.number} · jatuh tempo {fmtDate(r.bill.dueOn)} <Badge tone={BILL_STATUS[r.bill.status][1]}>{BILL_STATUS[r.bill.status][0]}</Badge>
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      <ol className="space-y-1 p-4 text-xs text-muted">
        {p.history.map((h, i) => (
          <li key={i}>
            <span className="font-semibold text-text">{h.label}</span> · {fmtTime(h.at)}
            {h.by ? ` · ${h.by}` : ''}
          </li>
        ))}
      </ol>

      {dialog === 'edit' && <PoDialog po={p} onClose={() => setDialog(null)} onSaved={() => undefined} />}
      {dialog === 'receive' && <ReceivePoDialog po={p} onClose={() => setDialog(null)} />}
      {(dialog === 'cancel' || dialog === 'close') && <ReasonDialog po={p} mode={dialog} onClose={() => setDialog(null)} />}
    </section>
  );
}

function ReasonDialog({ po, mode, onClose }: { po: PoDetail; mode: 'cancel' | 'close'; onClose: () => void }) {
  const refresh = useMoneyRefresh();
  const [reason, setReason] = useState('');
  const save = useMutation({
    mutationFn: () => api.post<PoDetail>(`/purchasing/orders/${po.id}/${mode}`, { reason }),
    onSuccess: (r) => {
      toast.success(`${r.number} ${mode === 'cancel' ? 'dibatalkan' : 'ditutup'}`);
      refresh();
      onClose();
    },
    onError: (e) => toast.error(errorText(e)),
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={mode === 'cancel' ? `Batalkan ${po.number}?` : `Tutup sisa ${po.number}?`}
      description={mode === 'cancel' ? 'PO yang dibatalkan tidak bisa diterima lagi.' : 'Barang yang sudah diterima tetap tercatat; sisanya dianggap tidak akan datang.'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Kembali
          </Button>
          <Button variant="danger" disabled={reason.trim().length < 3} loading={save.isPending} onClick={() => save.mutate()}>
            {mode === 'cancel' ? 'Batalkan PO' : 'Tutup PO'}
          </Button>
        </>
      }
    >
      <Field label="Alasan" htmlFor="po-reason">
        <Input id="po-reason" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder={mode === 'cancel' ? 'mis. Salah pesan' : 'mis. Stok pemasok habis'} />
      </Field>
    </Dialog>
  );
}

const shortDate = (s: string) => new Date(`${s}T00:00:00`).toLocaleDateString('id-ID', { day: 'numeric', month: 'short' });
const fmtN = (n: number) => n.toLocaleString('id-ID', { maximumFractionDigits: 3 });
