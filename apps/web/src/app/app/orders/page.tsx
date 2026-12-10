'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CloudOff, ReceiptText, TriangleAlert } from 'lucide-react';
import { OFFLINE_FLAG_HELP, OFFLINE_FLAG_LABEL } from '@tenant-os/contracts';
import { useSearchParams } from 'next/navigation';
import { Suspense, useRef, useState } from 'react';
import { toast } from 'sonner';
import { api, ApiError, qs, type Page } from '@/lib/api';
import { can, useMe } from '@/lib/hooks';
import {
  FULFILLMENT_LABEL, METHOD_LABEL, NEXT_STEP, ORDER_TYPE_LABEL, PAYMENT_LABEL, newKey, orderNo, pctLabel, rp,
  type OrderDetail, type OrderListItem,
} from '@/lib/sales';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';
import { Badge, Card, EmptyState, ErrorState, PageHeader, Pagination, TableSkeleton } from '@/components/ui/misc';

const time = (s: string) => new Date(s).toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });

export default function OrdersPage() {
  return (
    <Suspense>
      <Orders />
    </Suspense>
  );
}

function Orders() {
  const me = useMe();
  const sp = useSearchParams();
  const outlets = me.data?.tenant?.outlets ?? [];
  const [page, setPage] = useState(1);
  const [f, setF] = useState({ q: sp.get('q') ?? '', outletId: '', paymentStatus: '', fulfillmentStatus: '', from: '', to: '', offline: sp.get('offline') ?? '' });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => { setF({ ...f, [k]: e.target.value }); setPage(1); };
  const list = useQuery({
    queryKey: ['orders', page, f],
    queryFn: () => api.get<Page<OrderListItem>>(`/orders${qs({ page, pageSize: 30, ...f })}`),
    placeholderData: (p) => p,
  });
  const [open, setOpen] = useState<string | null>(sp.get('id'));
  const filtered = Object.values(f).some(Boolean);
  // Phase 8: offline cash sales the server flagged (price changed, sold out, late...) wait for a manager
  const review = useQuery({
    queryKey: ['offline-review'],
    queryFn: () => api.get<{ total: number }>('/sales/offline-review'),
    enabled: can(me.data, 'sales.review'),
  });

  return (
    <>
      <PageHeader title="Pesanan" description="Semua pesanan dari kasir dan self-order. Buka pesanan untuk melihat rincian, pembayaran, refund dan pembatalan." />
      {review.data && review.data.total > 0 && f.offline !== 'flagged' && (
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-warning/40 bg-warning-bg px-4 py-3 text-sm text-warning-text" role="status">
          <TriangleAlert className="h-4 w-4 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1"><b>{review.data.total} transaksi offline perlu ditinjau.</b> Kasir mencatatnya saat koneksi putus, dan server menemukan sesuatu yang berbeda (harga, stok, promo, izin).</span>
          <Button size="sm" variant="secondary" onClick={() => { setF({ ...f, offline: 'flagged' }); setPage(1); }}>Tampilkan</Button>
        </div>
      )}
      <Card>
        <div className="flex flex-wrap gap-3 border-b border-border p-4">
          <Input placeholder="Cari #nomor, kode atau nama" className="max-w-[260px]" value={f.q} onChange={set('q')} aria-label="Cari pesanan" />
          {outlets.length > 1 && (
            <Select className="w-44" value={f.outletId} onChange={set('outletId')} aria-label="Filter outlet">
              <option value="">Semua outlet</option>
              {outlets.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </Select>
          )}
          <Select className="w-52" value={f.paymentStatus} onChange={set('paymentStatus')} aria-label="Filter pembayaran">
            <option value="">Semua pembayaran</option>
            {Object.entries(PAYMENT_LABEL).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}
          </Select>
          <Select className="w-48" value={f.fulfillmentStatus} onChange={set('fulfillmentStatus')} aria-label="Filter status pesanan">
            <option value="">Semua status</option>
            {Object.entries(FULFILLMENT_LABEL).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}
          </Select>
          <Select className="w-52" value={f.offline} onChange={set('offline')} aria-label="Filter transaksi offline">
            <option value="">Semua sumber</option>
            <option value="synced">Transaksi offline</option>
            <option value="flagged">Offline perlu ditinjau</option>
          </Select>
          <Input type="date" className="w-40" value={f.from} onChange={set('from')} aria-label="Dari tanggal" />
          <Input type="date" className="w-40" value={f.to} onChange={set('to')} aria-label="Sampai tanggal" />
        </div>
        {list.isLoading ? (
          <TableSkeleton cols={6} />
        ) : list.error ? (
          <ErrorState message={list.error.message} onRetry={() => list.refetch()} />
        ) : !list.data?.items.length ? (
          <EmptyState icon={<ReceiptText className="h-8 w-8" />} title={filtered ? 'Tidak ada pesanan yang cocok' : 'Belum ada pesanan'} body={filtered ? undefined : 'Pesanan dari kasir akan muncul di sini.'} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-muted">
                  <th className="px-4 py-3 font-semibold">Pesanan</th>
                  <th className="px-4 py-3 font-semibold">Waktu</th>
                  <th className="px-4 py-3 font-semibold">Isi</th>
                  <th className="px-4 py-3 text-right font-semibold">Total</th>
                  <th className="px-4 py-3 font-semibold">Pembayaran</th>
                  <th className="px-4 py-3 font-semibold">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border border-t border-border">
                {list.data.items.map((o) => (
                  <tr key={o.id} className="cursor-pointer hover:bg-surface-2" onClick={() => setOpen(o.id)}>
                    <td className="px-4 py-3">
                      <button className="text-left font-semibold tabular-nums hover:underline" onClick={(e) => { e.stopPropagation(); setOpen(o.id); }}>
                        {orderNo(o.number)} <span className="font-mono text-xs font-normal text-muted">{o.code}</span>
                      </button>
                      <p className="text-xs text-muted">
                        {[outlets.length > 1 ? o.outlet.code : null, ORDER_TYPE_LABEL[o.type], o.tableLabel && `Meja ${o.tableLabel}`, o.customerName].filter(Boolean).join(' · ')}
                      </p>
                      {o.offlineRef && (
                        <p className="mt-1 flex flex-wrap items-center gap-1.5">
                          <span className="inline-flex items-center gap-1 text-xs text-muted"><CloudOff className="h-3 w-3" aria-hidden />Offline <span className="font-mono">{o.offlineRef}</span></span>
                          {o.syncFlags?.length ? <Badge tone={o.syncReviewed ? 'neutral' : 'warning'}>{o.syncReviewed ? 'Sudah ditinjau' : 'Perlu ditinjau'}</Badge> : null}
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap tabular-nums text-muted">{time(o.createdAt)}</td>
                    <td className="max-w-[260px] truncate px-4 py-3 text-muted">{o.itemSummary}</td>
                    <td className="px-4 py-3 text-right font-semibold tabular-nums">
                      {rp(o.total)}
                      {o.refundedTotal > 0 && <p className="text-xs font-normal text-muted">refund {rp(o.refundedTotal)}</p>}
                    </td>
                    <td className="px-4 py-3"><Badge tone={PAYMENT_LABEL[o.paymentStatus][1]}>{PAYMENT_LABEL[o.paymentStatus][0]}</Badge></td>
                    <td className="px-4 py-3"><Badge tone={FULFILLMENT_LABEL[o.fulfillmentStatus][1]}>{FULFILLMENT_LABEL[o.fulfillmentStatus][0]}</Badge></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {list.data && <Pagination page={page} pageSize={list.data.pageSize} total={list.data.total} onPage={setPage} />}
      </Card>
      {open && <OrderDialog id={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function OrderDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const me = useMe();
  const qc = useQueryClient();
  const o = useQuery({ queryKey: ['order', id], queryFn: () => api.get<OrderDetail>(`/orders/${id}`) });
  const [mode, setMode] = useState<'void' | 'refund' | null>(null);
  const [reason, setReason] = useState('');
  const [amount, setAmount] = useState('');
  const [error, setError] = useState('');
  const refundKey = useRef(newKey());

  const done = (msg: string) => {
    toast.success(msg);
    setMode(null); setReason(''); setAmount(''); setError('');
    qc.invalidateQueries({ queryKey: ['order', id] });
    qc.invalidateQueries({ queryKey: ['orders'] });
  };
  const fail = (e: Error) => setError(e instanceof ApiError && e.code === 'APPROVAL_REQUIRED' ? 'Anda tidak punya izin untuk tindakan ini.' : e.message);

  const voidM = useMutation({ mutationFn: () => api.post(`/orders/${id}/void`, { reason }), onSuccess: () => done('Pesanan dibatalkan'), onError: fail });
  const refundM = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/v1/orders/${id}/refunds`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': refundKey.current },
        body: JSON.stringify({ amount: parseInt(amount || '0', 10), reason }),
      });
      const body = await res.json();
      if (!res.ok) throw new ApiError(res.status, body?.error?.code ?? 'ERROR', body?.error?.message ?? 'Refund gagal');
      refundKey.current = newKey();
    },
    onSuccess: () => done('Refund dicatat'),
    onError: fail,
  });
  const stepM = useMutation({
    mutationFn: (status: string) => api.patch(`/orders/${id}/fulfillment`, { status }),
    onSuccess: () => done('Status diperbarui'),
    onError: (e: Error) => toast.error(e.message),
  });

  const d = o.data;
  const refundable = d ? d.paidTotal - d.refundedTotal : 0;
  const canVoid = d && can(me.data, 'sales.void') && d.paidTotal === 0 && d.fulfillmentStatus !== 'cancelled';
  const canRefund = d && can(me.data, 'sales.refund') && refundable > 0;
  const next = d && d.fulfillmentStatus !== 'cancelled' ? NEXT_STEP[d.fulfillmentStatus] : undefined;
  const busy = voidM.isPending || refundM.isPending;

  return (
    <Dialog
      open
      wide
      onOpenChange={(v) => !v && onClose()}
      title={d ? `Pesanan ${orderNo(d.number)}` : 'Pesanan'}
      description={d ? `${d.outlet.name} · ${time(d.createdAt)} · kode ${d.code}${d.channel === 'self_order' ? ' · self-order' : ''}` : undefined}
      footer={
        d && !mode ? (
          <>
            {canVoid && <Button variant="danger" onClick={() => setMode('void')}>Batalkan pesanan</Button>}
            {canRefund && <Button variant="secondary" onClick={() => { setAmount(String(refundable)); setMode('refund'); }}>Refund</Button>}
            {next && can(me.data, 'pos.access') && <Button variant="secondary" loading={stepM.isPending} onClick={() => stepM.mutate(next[0])}>{next[1]}</Button>}
            <Button variant="primary" onClick={onClose}>Tutup</Button>
          </>
        ) : undefined
      }
    >
      {o.isLoading ? (
        <TableSkeleton rows={4} cols={3} />
      ) : o.error ? (
        <ErrorState message={o.error.message} onRetry={() => o.refetch()} />
      ) : d ? (
        <div className="space-y-5 text-sm">
          <div className="flex flex-wrap gap-2">
            <Badge tone={PAYMENT_LABEL[d.paymentStatus][1]}>{PAYMENT_LABEL[d.paymentStatus][0]}</Badge>
            <Badge tone={FULFILLMENT_LABEL[d.fulfillmentStatus][1]}>{FULFILLMENT_LABEL[d.fulfillmentStatus][0]}</Badge>
            <Badge>{ORDER_TYPE_LABEL[d.type]}{d.tableLabel ? ` · Meja ${d.tableLabel}` : ''}</Badge>
            {d.customerName && <Badge>{d.customerName}</Badge>}
          </div>
          {d.cancelReason && <p className="rounded-md border border-border bg-surface-2 p-3 text-muted">Dibatalkan: {d.cancelReason}</p>}
          {d.offline && <OfflinePanel order={d} />}

          <table className="w-full">
            <tbody className="divide-y divide-border">
              {d.items.map((it) => (
                <tr key={it.id} className="align-top">
                  <td className="w-10 py-2 tabular-nums text-muted">{it.qty}×</td>
                  <td className="py-2">
                    <p className="font-semibold">{it.name}</p>
                    {it.modifiers.length > 0 && <p className="text-xs text-muted">{it.modifiers.map((m) => m.name).join(', ')}</p>}
                    {it.note && <p className="text-xs text-muted">Catatan: {it.note}</p>}
                    {it.itemDiscount > 0 && <p className="text-xs text-muted">Diskon item −{rp(it.itemDiscount)}</p>}
                    {d.cogs && <ItemCost line={d.cogs.lines.find((l) => l.id === it.id)} />}
                  </td>
                  <td className="py-2 text-right tabular-nums">{rp(it.gross - it.itemDiscount)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <dl className="ml-auto max-w-xs space-y-1 tabular-nums">
            <Row k="Subtotal" v={rp(d.subtotal)} />
            {d.orderDiscount > 0 && <Row k={`Diskon pesanan${d.orderDiscountRule?.type === 'percent' ? ` ${d.orderDiscountRule.value}%` : ''}`} v={`−${rp(d.orderDiscount)}`} />}
            {d.service > 0 && <Row k={`Service ${pctLabel(d.pricing.serviceRateBp)}%`} v={rp(d.service)} />}
            {d.tax > 0 && <Row k={`${d.pricing.taxName} ${pctLabel(d.pricing.taxRateBp)}%`} v={rp(d.tax)} />}
            <Row k="Total" v={rp(d.total)} strong />
            {d.paidTotal > 0 && <Row k="Dibayar" v={rp(d.paidTotal)} />}
            {d.refundedTotal > 0 && <Row k="Direfund" v={`−${rp(d.refundedTotal)}`} />}
            {d.due > 0 && d.fulfillmentStatus !== 'cancelled' && <Row k="Sisa tagihan" v={rp(d.due)} strong />}
          </dl>

          {d.cogs && <CostSummary d={d} cogs={d.cogs} />}

          {(d.payments.length > 0 || d.refunds.length > 0) && (
            <div>
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">Riwayat pembayaran</p>
              <ul className="divide-y divide-border rounded-md border border-border">
                {d.payments.map((p) => (
                  <li key={p.id} className="flex items-center justify-between gap-3 px-3 py-2">
                    <span>
                      {METHOD_LABEL[p.method]}{p.provider ? ` · ${p.provider}` : ''}
                      {p.tendered != null && <span className="text-muted"> · diterima {rp(p.tendered)}, kembali {rp(p.change ?? 0)}</span>}
                    </span>
                    <span className="flex items-center gap-2 tabular-nums">
                      {p.status !== 'succeeded' && <Badge tone={p.status === 'pending' ? 'warning' : 'neutral'}>{p.status === 'pending' ? 'Menunggu' : p.status === 'failed' ? 'Gagal' : 'Kedaluwarsa'}</Badge>}
                      {rp(p.amount)}
                    </span>
                  </li>
                ))}
                {d.refunds.map((r) => (
                  <li key={r.id} className="flex items-center justify-between gap-3 px-3 py-2">
                    <span>Refund {METHOD_LABEL[r.method as keyof typeof METHOD_LABEL] ?? r.method} <span className="text-muted">· {r.reason} · {time(r.createdAt)}</span></span>
                    <span className="tabular-nums">−{rp(r.amount)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {mode && (
            <form
              className="space-y-3 rounded-md border border-border bg-surface-2 p-4"
              onSubmit={(e) => { e.preventDefault(); setError(''); (mode === 'void' ? voidM : refundM).mutate(); }}
            >
              <p className="font-semibold">{mode === 'void' ? 'Batalkan pesanan yang belum dibayar' : `Refund tunai, maksimal ${rp(refundable)}`}</p>
              {mode === 'refund' && (
                <Field label="Nominal refund" htmlFor="rf-amt" hint={Number(amount) < refundable ? 'Refund sebagian, status menjadi Refund sebagian.' : undefined}>
                  <Input id="rf-amt" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))} />
                </Field>
              )}
              <Field label="Alasan" htmlFor="rf-reason" error={error || undefined}>
                <Input id="rf-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Wajib, tercatat di log audit" />
              </Field>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" onClick={() => { setMode(null); setError(''); }}>Batal</Button>
                <Button type="submit" variant={mode === 'void' ? 'danger' : 'primary'} loading={busy} disabled={reason.trim().length < 3}>
                  {mode === 'void' ? 'Batalkan pesanan' : `Refund ${rp(parseInt(amount || '0', 10))}`}
                </Button>
              </div>
            </form>
          )}
        </div>
      ) : null}
    </Dialog>
  );
}

function Row({ k, v, strong }: { k: string; v: string; strong?: boolean }) {
  return (
    <div className={`flex justify-between gap-6 ${strong ? 'border-t border-border pt-1 font-semibold' : ''}`}>
      <dt className={strong ? '' : 'text-muted'}>{k}</dt>
      <dd>{v}</dd>
    </div>
  );
}

function ItemCost({ line }: { line?: { costEstimate: number | null; cost: number | null; consumedAt: string | null } }) {
  if (!line) return null;
  if (line.costEstimate === null && line.cost === null) return <p className="text-xs text-warning-text">Tanpa resep, stok tidak berkurang</p>;
  return (
    <p className="text-xs text-muted">
      HPP {rp(line.cost ?? line.costEstimate ?? 0)}
      {line.consumedAt ? ' · stok keluar' : ' · belum keluar stok'}
    </p>
  );
}

/** Gross margin of the order on net sales (after discounts, before service and tax). */
function CostSummary({ d, cogs }: { d: OrderDetail; cogs: NonNullable<OrderDetail['cogs']> }) {
  const cost = cogs.actual ?? cogs.estimate;
  // a refund gives back a share of the whole bill (tax included): take the same share off net sales
  const revenue = d.fulfillmentStatus === 'cancelled' ? 0 : d.total > 0 ? Math.round(d.net * (1 - d.refundedTotal / d.total)) : d.net;
  const margin = revenue - cost;
  const missing = cogs.lines.filter((l) => l.costEstimate === null && l.cost === null).length;
  return (
    <div className="rounded-md border border-border bg-surface-2 p-3">
      <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">HPP & margin (hanya back office)</p>
      <dl className="grid grid-cols-3 gap-3 tabular-nums">
        <div>
          <dt className="text-xs text-muted">Penjualan bersih</dt>
          <dd className="font-semibold">{rp(revenue)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted">{cogs.actual === null ? 'HPP perkiraan' : 'HPP aktual'}</dt>
          <dd className="font-semibold">{rp(cost)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Margin kotor</dt>
          <dd className={margin < 0 ? 'font-semibold text-danger-text' : 'font-semibold'}>
            {margin < 0 ? `−${rp(-margin)}` : rp(margin)}
            {revenue > 0 && <span className="ml-1 text-xs font-normal text-muted">{Math.round((margin / revenue) * 100)}%</span>}
          </dd>
        </div>
      </dl>
      {missing > 0 && <p className="mt-2 text-xs font-semibold text-warning-text">{missing} item belum punya resep, jadi HPP belum lengkap dan margin terlihat lebih tinggi.</p>}
      <p className="mt-2 text-xs text-muted">Perkiraan memakai resep dan HPP rata-rata saat pesanan dibuat; aktual saat stok benar-benar keluar.</p>
    </div>
  );
}

/** Phase 8: where an offline sale came from, what the server flagged, and the manager's review. */
function OfflinePanel({ order }: { order: OrderDetail }) {
  const me = useMe();
  const qc = useQueryClient();
  const off = order.offline!;
  const info = off.info ?? {};
  const flags = off.flags ?? [];
  const [note, setNote] = useState('');
  const reviewM = useMutation({
    mutationFn: () => api.post(`/orders/${order.id}/offline-review`, { note: note.trim() || null }),
    onSuccess: () => {
      toast.success('Ditandai sudah ditinjau');
      qc.invalidateQueries({ queryKey: ['order', order.id] });
      qc.invalidateQueries({ queryKey: ['orders'] });
      qc.invalidateQueries({ queryKey: ['offline-review'] });
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const when = info.occurredAt ? time(info.occurredAt) : time(order.createdAt);
  return (
    <section className="rounded-md border border-border bg-surface-2 p-3" aria-label="Transaksi offline">
      <p className="flex flex-wrap items-center gap-2 font-semibold">
        <CloudOff className="h-4 w-4" aria-hidden />
        Transaksi offline <span className="font-mono text-xs font-normal text-muted">struk {off.ref}</span>
      </p>
      <p className="mt-1 text-muted">
        {info.recordedOnline
          ? `Sudah tercatat online; kasir tidak menerima jawabannya dan mencetak struk offline (${when}).`
          : `Terjadi ${when}${info.device ? ` di ${info.device}` : ''}${info.operator ? ` oleh ${info.operator}` : ''}, tersinkron ${off.syncedAt ? time(off.syncedAt) : '-'}${info.lateSync ? ' (terlambat, tidak tampil di layar dapur)' : ''}.`}
      </p>
      {flags.length > 0 && (
        <ul className="mt-3 space-y-2">
          {flags.map((fl) => (
            <li key={fl} className="flex items-start gap-2">
              <span className="shrink-0"><Badge tone="warning">{OFFLINE_FLAG_LABEL[fl]}</Badge></span>
              <span className="text-muted">{OFFLINE_FLAG_HELP[fl]}</span>
            </li>
          ))}
        </ul>
      )}
      {flags.length > 0 &&
        (off.reviewedAt ? (
          <p className="mt-3 text-muted">Ditinjau {time(off.reviewedAt)}{info.reviewNote ? `: “${info.reviewNote}”` : ''}</p>
        ) : can(me.data, 'sales.review') ? (
          <div className="mt-3 flex flex-wrap items-end gap-2">
            <div className="min-w-[220px] flex-1">
              <Field label="Catatan tinjauan (opsional)" htmlFor="offline-review-note">
                <Input id="offline-review-note" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="mis. harga lama, sudah dikonfirmasi kasir" />
              </Field>
            </div>
            <Button variant="secondary" loading={reviewM.isPending} onClick={() => reviewM.mutate()}>Tandai sudah ditinjau</Button>
          </div>
        ) : (
          <p className="mt-3 text-muted">Menunggu ditinjau manager.</p>
        ))}
    </section>
  );
}
