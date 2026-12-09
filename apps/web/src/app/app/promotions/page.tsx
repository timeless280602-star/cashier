'use client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Archive, Pause, PencilLine, Play, Plus, Ticket, TicketPercent, X } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { toast } from 'sonner';
import { api, qs } from '@/lib/api';
import { PROMO_KIND_LABEL, PROMO_STATE_LABEL, promoConditions, promoValue, type LoyaltyProgram, type Promotion, type PromotionDetail } from '@/lib/customers';
import { can, useMe, useRevealOnNarrow } from '@/lib/hooks';
import { orderNo, PAYMENT_LABEL, rp, type PaymentStatus } from '@/lib/sales';
import { fmtDate } from '@/lib/stock';
import { errorText } from '@/components/money/common';
import { Segmented } from '@/components/money/tabs';
import { useCustomerRefresh } from '@/components/customers/dialogs';
import { PromoDialog, useCategoriesLite, useProductsLite } from '@/components/customers/promo-dialog';
import { Button } from '@/components/ui/button';
import { Badge, EmptyState, ErrorState, Skeleton, TableSkeleton } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

function useNames() {
  const me = useMe();
  const products = useProductsLite();
  const categories = useCategoriesLite();
  const program = useQuery({ queryKey: ['loyalty'], queryFn: () => api.get<LoyaltyProgram>('/loyalty') });
  return {
    products: new Map((products.data ?? []).map((p) => [p.id, p.name])),
    categories: new Map((categories.data ?? []).map((c) => [c.id, c.name])),
    outlets: new Map((me.data?.tenant?.outlets ?? []).map((o) => [o.id, o.name])),
    tiers: new Map((program.data?.tiers ?? []).map((t) => [t.id, t.name])),
  };
}

export default function PromotionsPage() {
  const me = useMe();
  const manage = can(me.data, 'promotions.manage');
  const [status, setStatus] = useState<'current' | 'archived'>('current');
  const list = useQuery({ queryKey: ['promotions', status], queryFn: () => api.get<Promotion[]>(`/promotions${qs({ status: status === 'archived' ? 'archived' : undefined })}`) });
  const [sel, setSel] = useState<string | null>(null);
  const [editing, setEditing] = useState<Promotion | 'new' | null>(null);
  const panelRef = useRevealOnNarrow<HTMLDivElement>(sel);
  const names = useNames();
  const rows = list.data ?? [];
  const running = rows.filter((p) => p.state === 'active');
  const total30 = rows.reduce((a, p) => a + (p.last30?.discount ?? 0), 0);

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Segmented
          label="Status promo"
          value={status}
          onChange={(v) => {
            setStatus(v);
            setSel(null);
          }}
          options={[
            ['current', 'Aktif & terjadwal'],
            ['archived', 'Arsip'],
          ]}
        />
        {status === 'current' && list.data && (
          <p className="text-sm text-muted">
            {running.length} berjalan sekarang · potongan 30 hari <b className="tabular-nums text-text">{rp(total30)}</b>
          </p>
        )}
        {manage && (
          <Button variant="primary" className="ml-auto" onClick={() => setEditing('new')}>
            <Plus className="h-4 w-4" /> Buat promo
          </Button>
        )}
      </div>
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_440px]">
        <div className="overflow-hidden rounded-lg border border-border bg-surface">
          {list.isLoading ? (
            <TableSkeleton cols={4} />
          ) : list.error ? (
            <ErrorState message={list.error.message} onRetry={() => list.refetch()} />
          ) : !rows.length ? (
            <EmptyState
              icon={<TicketPercent className="h-8 w-8" />}
              title={status === 'archived' ? 'Arsip kosong' : 'Belum ada promo'}
              body="Contoh: happy hour kopi 20% jam 14–17, beli 2 croissant gratis 1, atau potongan Rp15.000 khusus member Gold."
              action={manage && status === 'current' ? <Button onClick={() => setEditing('new')}>Buat promo</Button> : undefined}
            />
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-surface-2 text-left text-xs text-muted">
                  <th className="px-4 py-2.5 font-semibold">Promo</th>
                  <th className="px-3 py-2.5 font-semibold">Status</th>
                  <th className="hidden px-3 py-2.5 text-right font-semibold md:table-cell">Pesanan 30 hr</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Potongan 30 hr</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map((p) => {
                  const [label, tone] = PROMO_STATE_LABEL[p.state];
                  const cond = promoConditions(p, names);
                  return (
                    <tr key={p.id} className={cn('cursor-pointer', sel === p.id ? 'bg-select' : 'hover:bg-surface-2')} onClick={() => setSel(p.id)}>
                      <td className={cn('px-4 py-2.5', sel === p.id && 'shadow-[inset_3px_0_0_var(--copper)]')}>
                        <button
                          className="font-semibold hover:underline"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSel(p.id);
                          }}
                        >
                          {p.name}
                        </button>
                        <p className="text-xs text-muted">
                          <b className="font-semibold text-text">{promoValue(p)}</b>
                          {cond.length ? ` · ${cond.slice(0, 3).join(' · ')}${cond.length > 3 ? ' …' : ''}` : ' · semua menu, setiap saat'}
                        </p>
                      </td>
                      <td className="px-3 py-2.5">
                        <Badge tone={tone}>{label}</Badge>
                        {p.voucherOnly && (
                          <p className="mt-1 flex items-center gap-1 text-xs text-muted">
                            <Ticket className="h-3 w-3" aria-hidden /> {p.voucherCount ?? 0} kode
                          </p>
                        )}
                      </td>
                      <td className="hidden whitespace-nowrap px-3 py-2.5 text-right tabular-nums md:table-cell">{p.last30?.orders ?? 0}</td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-right font-semibold tabular-nums">{rp(p.last30?.discount ?? 0)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
        <div ref={panelRef} className="scroll-mt-4 xl:sticky xl:top-4">
          {sel ? (
            <PromoPanel id={sel} names={names} onEdit={(p) => setEditing(p)} onClose={() => setSel(null)} />
          ) : (
            <div className="hidden rounded-lg border border-dashed border-border p-6 text-sm text-muted xl:block">
              Pilih promo untuk melihat syaratnya, hasil 30 hari, dan pesanan terakhir yang memakainya.
            </div>
          )}
        </div>
      </div>
      {editing && <PromoDialog promo={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} onSaved={(id) => setSel(id)} />}
    </>
  );
}

function PromoPanel({ id, names, onEdit, onClose }: { id: string; names: ReturnType<typeof useNames>; onEdit: (p: Promotion) => void; onClose: () => void }) {
  const me = useMe();
  const manage = can(me.data, 'promotions.manage');
  const refresh = useCustomerRefresh();
  const d = useQuery({ queryKey: ['promotion', id], queryFn: () => api.get<PromotionDetail>(`/promotions/${id}`) });
  const status = useMutation({
    mutationFn: (s: 'active' | 'paused' | 'archived') => api.patch(`/promotions/${id}`, { status: s }),
    onSuccess: (_, s) => {
      toast.success(s === 'paused' ? 'Promo dijeda' : s === 'archived' ? 'Promo diarsipkan' : 'Promo berjalan lagi');
      refresh();
    },
    onError: (e) => toast.error(errorText(e)),
  });
  if (d.isLoading) return <Skeleton className="h-96 w-full" />;
  if (d.error || !d.data) return <ErrorState message={d.error?.message ?? 'Tidak ditemukan'} onRetry={() => d.refetch()} />;
  const p = d.data;
  const [label, tone] = PROMO_STATE_LABEL[p.state];
  const cond = promoConditions(p, names);
  return (
    <section aria-label={`Detail ${p.name}`} className="overflow-hidden rounded-lg border border-border bg-surface">
      <header className="border-b border-border p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted">{PROMO_KIND_LABEL[p.kind]}</p>
            <h2 className="text-lg font-bold leading-snug">{p.name}</h2>
          </div>
          <div className="flex items-center gap-1">
            <Badge tone={tone}>{label}</Badge>
            <button className="rounded p-1 text-muted hover:text-text xl:hidden" aria-label="Tutup detail" onClick={onClose}>
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
        <p className="mt-2 font-display text-3xl font-extrabold tabular-nums text-copper">{promoValue(p)}</p>
        {p.description && <p className="mt-1 text-sm text-muted">{p.description}</p>}
        <ul className="mt-3 flex flex-wrap gap-1.5">
          {(cond.length ? cond : ['Semua menu, setiap saat, semua pelanggan']).map((c) => (
            <li key={c} className="rounded bg-surface-2 px-2 py-1 text-xs font-semibold">
              {c}
            </li>
          ))}
          <li className="rounded bg-surface-2 px-2 py-1 text-xs text-muted">urutan {p.priority}</li>
        </ul>
      </header>
      <dl className="grid grid-cols-3 gap-px border-b border-border bg-border text-sm">
        <div className="bg-surface px-4 py-2.5">
          <dt className="text-xs text-muted">Pesanan lunas</dt>
          <dd className="text-lg font-bold tabular-nums">{p.totals.orders}</dd>
        </div>
        <div className="bg-surface px-4 py-2.5">
          <dt className="text-xs text-muted">Total potongan</dt>
          <dd className="text-lg font-bold tabular-nums">{rp(p.totals.discount)}</dd>
        </div>
        <div className="bg-surface px-4 py-2.5">
          <dt className="text-xs text-muted">Penjualan terkait</dt>
          <dd className="text-lg font-bold tabular-nums">{rp(p.totals.sales)}</dd>
        </div>
      </dl>
      {manage && p.status !== 'archived' && (
        <div className="flex flex-wrap gap-2 border-b border-border p-4">
          <Button onClick={() => onEdit(p)}>
            <PencilLine className="h-4 w-4" /> Ubah
          </Button>
          {p.status === 'active' ? (
            <Button variant="ghost" loading={status.isPending} onClick={() => status.mutate('paused')}>
              <Pause className="h-4 w-4" /> Jeda
            </Button>
          ) : (
            <Button variant="ghost" loading={status.isPending} onClick={() => status.mutate('active')}>
              <Play className="h-4 w-4" /> Jalankan
            </Button>
          )}
          <Button variant="ghost" loading={status.isPending} onClick={() => status.mutate('archived')}>
            <Archive className="h-4 w-4" /> Arsipkan
          </Button>
        </div>
      )}
      {manage && p.status === 'archived' && (
        <div className="border-b border-border p-4">
          <Button variant="ghost" loading={status.isPending} onClick={() => status.mutate('paused')}>
            Keluarkan dari arsip (dijeda)
          </Button>
        </div>
      )}
      {p.voucherOnly && (
        <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3 text-sm">
          <span>
            <Ticket className="mr-1 inline h-4 w-4 text-muted" aria-hidden />
            {p.vouchers.count} kode voucher · dipakai {p.vouchers.used}×
          </span>
          {manage && (
            <Link href={`/app/promotions/vouchers?promo=${p.id}`} className="font-semibold text-info-text hover:underline">
              Kelola kode →
            </Link>
          )}
        </div>
      )}
      <div className="p-4">
        <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-muted">Pesanan terakhir</h3>
        {!p.recent.length ? (
          <p className="text-sm text-muted">Belum dipakai.</p>
        ) : (
          <ul className="divide-y divide-border text-sm">
            {p.recent.map((r) => (
              <li key={r.orderId} className="flex items-baseline justify-between gap-3 py-1.5">
                <span>
                  <b className="tabular-nums">{orderNo(r.number)}</b>{' '}
                  <span className="text-muted">
                    · {r.outlet} · {fmtDate(r.date)} · {PAYMENT_LABEL[r.paymentStatus as PaymentStatus]?.[0] ?? r.paymentStatus}
                  </span>
                </span>
                <span className="whitespace-nowrap text-right tabular-nums">
                  <b className="text-success-text">−{rp(r.amount)}</b>
                  <span className="block text-xs text-muted">total {rp(r.total)}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-xs text-muted">Diubah {fmtDate(p.updatedAt)} · dibuat {fmtDate(p.createdAt)}</p>
      </div>
    </section>
  );
}
