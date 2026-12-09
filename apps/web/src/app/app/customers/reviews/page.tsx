'use client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Eye, EyeOff, MessageSquareText, Star } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { api, qs } from '@/lib/api';
import type { ReviewRow, ReviewSummary } from '@/lib/customers';
import { can, useMe } from '@/lib/hooks';
import { orderNo } from '@/lib/sales';
import { fmtDate } from '@/lib/stock';
import { errorText } from '@/components/money/common';
import { Segmented } from '@/components/money/tabs';
import { useCustomerRefresh } from '@/components/customers/dialogs';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';
import { EmptyState, ErrorState, Pagination, Skeleton, TableSkeleton } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

function Stars({ n, size = 'sm' }: { n: number; size?: 'sm' | 'lg' }) {
  const r = Math.round(n);
  return (
    <span className={cn('whitespace-nowrap tracking-tight', size === 'lg' ? 'text-xl' : 'text-sm')} aria-label={`${n.toLocaleString('id-ID')} dari 5`}>
      <span className="text-copper">{'★'.repeat(r)}</span>
      <span className="text-border">{'★'.repeat(5 - r)}</span>
    </span>
  );
}

export default function ReviewsPage() {
  const me = useMe();
  const moderate = can(me.data, 'reviews.moderate');
  const [days, setDays] = useState<'30' | '90' | '365'>('90');
  const [rating, setRating] = useState('');
  const [hidden, setHidden] = useState<'false' | 'true'>('false');
  const [product, setProduct] = useState('');
  const [page, setPage] = useState(1);
  const [hiding, setHiding] = useState<{ kind: 'product' | 'visit'; id: string; what: string } | null>(null);
  const refresh = useCustomerRefresh();
  const summary = useQuery({ queryKey: ['review-summary', days], queryFn: () => api.get<ReviewSummary>(`/reviews/summary${qs({ days })}`) });
  const params = { days, rating: rating || undefined, hidden, productId: product || undefined, page, pageSize: 30 };
  const list = useQuery({
    queryKey: ['reviews', params],
    queryFn: () => api.get<{ total: number; page: number; pageSize: number; items: ReviewRow[] }>(`/reviews${qs(params)}`),
    placeholderData: (p) => p,
  });
  const show = useMutation({
    mutationFn: (v: { kind: 'product' | 'visit'; id: string }) => api.patch(`/reviews/${v.kind}/${v.id}`, { hidden: false }),
    onSuccess: () => {
      toast.success('Ulasan ditampilkan lagi');
      refresh();
    },
    onError: (e) => toast.error(errorText(e)),
  });
  const s = summary.data;
  const dist = s ? [0, 1, 2, 3, 4].map((i) => s.products.reduce((a, p) => a + (p.distribution[i] ?? 0), 0)) : [];
  const maxDist = Math.max(1, ...dist);

  return (
    <div className="grid gap-5">
      <div className="flex flex-wrap items-center gap-3">
        <Segmented
          label="Periode"
          value={days}
          onChange={(v) => {
            setDays(v);
            setPage(1);
          }}
          options={[
            ['30', '30 hari'],
            ['90', '90 hari'],
            ['365', '1 tahun'],
          ]}
        />
        <p className="text-sm text-muted">Tamu bisa memberi ulasan sekali per pesanan, setelah lunas dan pesanannya siap, paling lambat 7 hari.</p>
      </div>

      {summary.isLoading ? (
        <Skeleton className="h-48 w-full" />
      ) : summary.error || !s ? (
        <ErrorState message={summary.error?.message ?? 'Gagal memuat'} onRetry={() => summary.refetch()} />
      ) : (
        <div className="grid items-start gap-5 lg:grid-cols-[320px_minmax(0,1fr)]">
          <section className="rounded-lg border border-border bg-surface p-4" aria-label="Ringkasan nilai">
            <div className="flex items-end gap-3">
              <span className="font-display text-4xl font-extrabold tabular-nums">{s.items.avg !== null ? s.items.avg.toLocaleString('id-ID', { minimumFractionDigits: 1 }) : '—'}</span>
              <div className="pb-1">
                {s.items.avg !== null && <Stars n={s.items.avg} size="lg" />}
                <p className="text-xs text-muted">{s.items.count} nilai menu</p>
              </div>
            </div>
            <ul className="mt-4 grid gap-1.5" aria-label="Sebaran bintang">
              {[4, 3, 2, 1, 0].map((i) => (
                <li key={i} className="grid grid-cols-[28px_minmax(0,1fr)_32px] items-center gap-2 text-xs" title={`${i + 1} bintang: ${dist[i]} ulasan`}>
                  <span className="tabular-nums text-muted">{i + 1}★</span>
                  <span className="h-2 overflow-hidden rounded-full bg-surface-2">
                    <span className="block h-full rounded-full bg-copper" style={{ width: `${(dist[i]! / maxDist) * 100}%` }} />
                  </span>
                  <span className="text-right tabular-nums">{dist[i]}</span>
                </li>
              ))}
            </ul>
            <p className="mt-4 border-t border-border pt-3 text-sm">
              Kunjungan secara umum:{' '}
              {s.visits.avg !== null ? (
                <>
                  <b className="tabular-nums">{s.visits.avg.toLocaleString('id-ID', { minimumFractionDigits: 1 })}</b> <Stars n={s.visits.avg} /> <span className="text-muted">({s.visits.count})</span>
                </>
              ) : (
                <span className="text-muted">belum ada</span>
              )}
            </p>
          </section>
          <section className="overflow-hidden rounded-lg border border-border bg-surface" aria-label="Nilai per menu">
            {!s.products.length ? (
              <EmptyState icon={<Star className="h-8 w-8" />} title="Belum ada ulasan" body="Link ulasan muncul di halaman lacak pesanan tamu setelah pesanannya siap." />
            ) : (
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-surface-2 text-left text-xs text-muted">
                    <th className="px-4 py-2.5 font-semibold">Menu</th>
                    <th className="px-3 py-2.5 font-semibold">Nilai</th>
                    <th className="px-3 py-2.5 text-right font-semibold">Ulasan</th>
                    <th className="hidden px-4 py-2.5 text-right font-semibold md:table-cell">Bintang 1–2</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {s.products.map((p) => {
                    const low = p.count ? Math.round((((p.distribution[0] ?? 0) + (p.distribution[1] ?? 0)) / p.count) * 100) : 0;
                    return (
                      <tr key={p.productId} className={cn('cursor-pointer', product === p.productId ? 'bg-select' : 'hover:bg-surface-2')} onClick={() => (setProduct(product === p.productId ? '' : p.productId), setPage(1))}>
                        <td className={cn('px-4 py-2.5 font-semibold', product === p.productId && 'shadow-[inset_3px_0_0_var(--copper)]')}>{p.name}</td>
                        <td className="whitespace-nowrap px-3 py-2.5">
                          <b className="tabular-nums">{p.avg.toLocaleString('id-ID', { minimumFractionDigits: 1 })}</b> <Stars n={p.avg} />
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums">
                          {p.count}
                          {p.hidden ? <span className="text-xs text-muted"> (+{p.hidden} disembunyikan)</span> : null}
                        </td>
                        <td className={cn('hidden px-4 py-2.5 text-right tabular-nums md:table-cell', low >= 20 && 'font-semibold text-danger-text')}>{low}%</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </section>
        </div>
      )}

      <section aria-labelledby="rv-h">
        <div className="mb-2 flex flex-wrap items-center gap-3">
          <h2 id="rv-h" className="mr-auto text-lg font-bold">
            Ulasan{product && s ? ` · ${s.products.find((p) => p.productId === product)?.name ?? ''}` : ''}
          </h2>
          {product && (
            <button className="text-sm font-semibold text-info-text hover:underline" onClick={() => setProduct('')}>
              Semua menu
            </button>
          )}
          <Select aria-label="Bintang" className="h-10 w-auto" value={rating} onChange={(e) => (setRating(e.target.value), setPage(1))}>
            <option value="">Semua bintang</option>
            {[5, 4, 3, 2, 1].map((r) => (
              <option key={r} value={r}>
                {r} bintang
              </option>
            ))}
          </Select>
          <Select aria-label="Tampil" className="h-10 w-auto" value={hidden} onChange={(e) => (setHidden(e.target.value as 'true' | 'false'), setPage(1))}>
            <option value="false">Ditampilkan</option>
            <option value="true">Disembunyikan</option>
          </Select>
        </div>
        <div className="overflow-hidden rounded-lg border border-border bg-surface">
          {list.isLoading ? (
            <TableSkeleton cols={3} />
          ) : list.error ? (
            <ErrorState message={list.error.message} onRetry={() => list.refetch()} />
          ) : !list.data?.items.length ? (
            <EmptyState icon={<MessageSquareText className="h-8 w-8" />} title="Tidak ada ulasan" body="Ubah filter bintang atau periode." />
          ) : (
            <>
              <ul className="divide-y divide-border">
                {list.data.items.map((r, i, all) => (
                  <li key={r.id} className="grid gap-1 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:gap-4">
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-x-2 text-sm">
                        <Stars n={r.rating} /> <b>{r.product}</b>
                        <span className="text-xs text-muted">
                          {r.outlet}
                          {r.order ? ` · ${orderNo(r.order.number)}` : ''}
                          {r.order?.table ? ` · Meja ${r.order.table}` : ''}
                          {r.order?.name ? ` · ${r.order.name}` : ''} · {fmtDate(r.createdAt)}
                        </span>
                      </p>
                      {r.comment ? <p className="mt-0.5 text-sm">“{r.comment}”</p> : <p className="mt-0.5 text-sm text-muted">Tanpa komentar</p>}
                      {r.visit && (r.visit.comment || r.visit.rating) && all[i - 1]?.visit?.id !== r.visit.id && (
                        <p className={cn('mt-1 text-xs', r.visit.hidden ? 'text-muted line-through' : 'text-muted')}>
                          Kunjungan {r.visit.rating}★{r.visit.comment ? `: “${r.visit.comment}”` : ''}
                          {moderate && !r.visit.hidden && r.visit.comment && (
                            <button className="ml-2 font-semibold text-info-text no-underline hover:underline" onClick={() => setHiding({ kind: 'visit', id: r.visit!.id, what: 'ulasan kunjungan' })}>
                              Sembunyikan
                            </button>
                          )}
                        </p>
                      )}
                      {r.hidden && (
                        <p className="mt-1 text-xs text-muted">
                          Disembunyikan {fmtDate(r.hidden.at)}: {r.hidden.reason}
                        </p>
                      )}
                    </div>
                    {moderate && (
                      <div className="flex items-start">
                        {r.hidden ? (
                          <Button variant="ghost" loading={show.isPending} onClick={() => show.mutate({ kind: 'product', id: r.id })}>
                            <Eye className="h-4 w-4" /> Tampilkan
                          </Button>
                        ) : (
                          <Button variant="ghost" onClick={() => setHiding({ kind: 'product', id: r.id, what: `ulasan ${r.product}` })}>
                            <EyeOff className="h-4 w-4" /> Sembunyikan
                          </Button>
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
              <Pagination page={list.data.page} pageSize={list.data.pageSize} total={list.data.total} onPage={setPage} />
            </>
          )}
        </div>
      </section>
      {hiding && <HideDialog target={hiding} onClose={() => setHiding(null)} />}
    </div>
  );
}

function HideDialog({ target, onClose }: { target: { kind: 'product' | 'visit'; id: string; what: string }; onClose: () => void }) {
  const refresh = useCustomerRefresh();
  const [reason, setReason] = useState('');
  const hide = useMutation({
    mutationFn: () => api.patch(`/reviews/${target.kind}/${target.id}`, { hidden: true, reason: reason.trim() }),
    onSuccess: () => {
      toast.success('Ulasan disembunyikan');
      refresh();
      onClose();
    },
    onError: (e) => toast.error(errorText(e)),
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Sembunyikan ${target.what}?`}
      description="Ulasan tidak dihapus: hanya tidak dihitung di nilai menu dan tidak tampil. Alasan tercatat di audit log; bisa ditampilkan lagi."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Batal
          </Button>
          <Button variant="primary" disabled={reason.trim().length < 3} loading={hide.isPending} onClick={() => hide.mutate()}>
            Sembunyikan
          </Button>
        </>
      }
    >
      <Field label="Alasan" htmlFor="h-reason">
        <Input id="h-reason" value={reason} maxLength={200} placeholder="Mis. kata kasar, spam, bukan tentang menu" onChange={(e) => setReason(e.target.value)} />
      </Field>
    </Dialog>
  );
}
