'use client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Copy, Download, Plus, Search, Ticket } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { api, ApiError, qs, type Page } from '@/lib/api';
import { promoValue, type Promotion, type Voucher } from '@/lib/customers';
import { can, useMe } from '@/lib/hooks';
import { fmtDate } from '@/lib/stock';
import { errorText } from '@/components/money/common';
import { useCustomerRefresh } from '@/components/customers/dialogs';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';
import { Badge, EmptyState, ErrorState, Pagination, TableSkeleton } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

const STATE: Record<NonNullable<Voucher['state']>, [string, 'success' | 'neutral' | 'warning' | 'danger']> = {
  active: ['Bisa dipakai', 'success'],
  inactive: ['Nonaktif', 'neutral'],
  used_up: ['Kuota habis', 'warning'],
  expired: ['Kedaluwarsa', 'neutral'],
};

export default function VouchersPage() {
  return (
    <Suspense>
      <Vouchers />
    </Suspense>
  );
}

function Vouchers() {
  const me = useMe();
  const manage = can(me.data, 'promotions.manage');
  const sp = useSearchParams();
  const [promo, setPromo] = useState(sp.get('promo') ?? '');
  const [term, setTerm] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [made, setMade] = useState<{ batch: string | null; items: Voucher[] } | null>(null);
  const refresh = useCustomerRefresh();
  useEffect(() => {
    const t = setTimeout(() => (setQ(term.trim()), setPage(1)), 250);
    return () => clearTimeout(t);
  }, [term]);
  const promos = useQuery({ queryKey: ['promotions', 'current'], queryFn: () => api.get<Promotion[]>('/promotions') });
  const params = { promotionId: promo || undefined, q: q || undefined, page, pageSize: 100 };
  const list = useQuery({ queryKey: ['vouchers', params], queryFn: () => api.get<Page<Voucher>>(`/vouchers${qs(params)}`), placeholderData: (p) => p, enabled: manage });
  const toggle = useMutation({
    mutationFn: (v: Voucher) => api.patch(`/vouchers/${v.id}`, { active: !v.active }),
    onSuccess: () => refresh(),
    onError: (e) => toast.error(errorText(e)),
  });
  const voucherPromos = (promos.data ?? []).filter((p) => p.voucherOnly);
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative w-56">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
          <Input className="h-10 pl-9 uppercase placeholder:normal-case" aria-label="Cari kode" placeholder="Cari kode…" value={term} onChange={(e) => setTerm(e.target.value)} />
        </div>
        <Select aria-label="Promo" className="h-10 w-auto max-w-72" value={promo} onChange={(e) => (setPromo(e.target.value), setPage(1))}>
          <option value="">Semua promo</option>
          {(promos.data ?? []).map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </Select>
        {manage && (
          <Button variant="primary" className="ml-auto" onClick={() => setCreating(true)} disabled={!voucherPromos.length}>
            <Plus className="h-4 w-4" /> Buat kode
          </Button>
        )}
      </div>
      {manage && promos.data && !voucherPromos.length && (
        <p className="mb-4 rounded-md border border-border bg-surface-2 px-4 py-3 text-sm">
          Kode voucher membuka promo bertanda <b>Hanya dengan kode voucher</b>. Buat promonya dulu di tab Promo.
        </p>
      )}
      <div className="overflow-hidden rounded-lg border border-border bg-surface">
        {list.isLoading ? (
          <TableSkeleton cols={5} />
        ) : list.error ? (
          <ErrorState message={list.error.message} onRetry={() => list.refetch()} />
        ) : !list.data?.items.length ? (
          <EmptyState icon={<Ticket className="h-8 w-8" />} title={q ? 'Kode tidak ditemukan' : 'Belum ada kode voucher'} body="Buat satu kode untuk dibagikan (mis. KOPIPAGI, kuota 100) atau ratusan kode sekali pakai untuk kampanye." />
        ) : (
          <>
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-surface-2 text-left text-xs text-muted">
                  <th className="px-4 py-2.5 font-semibold">Kode</th>
                  <th className="px-3 py-2.5 font-semibold">Promo</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Dipakai</th>
                  <th className="hidden px-3 py-2.5 font-semibold md:table-cell">Berlaku</th>
                  <th className="px-3 py-2.5 font-semibold">Status</th>
                  {manage && <th className="px-4 py-2.5" />}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {list.data.items.map((v) => {
                  const [label, tone] = STATE[v.state ?? 'active'];
                  const pct = v.usageLimit ? Math.min(100, Math.round((v.usedCount / v.usageLimit) * 100)) : 0;
                  return (
                    <tr key={v.id}>
                      <td className="px-4 py-2.5">
                        <span className="font-mono font-semibold tracking-wider">{v.code}</span>
                        {v.batch && <p className="text-xs text-muted">batch {v.batch}</p>}
                      </td>
                      <td className="px-3 py-2.5">
                        {v.promotion?.name}
                        {v.promotion && <p className="text-xs text-muted">{promoValue({ ...v.promotion, maxDiscount: null, buyQty: null, getQty: null })}</p>}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">
                        {v.usedCount}
                        {v.usageLimit ? ` / ${v.usageLimit}` : ''}
                        {v.usageLimit ? (
                          <span className="ml-auto mt-1 block h-1 w-20 overflow-hidden rounded-full bg-surface-2" aria-hidden>
                            <span className={cn('block h-full rounded-full', pct >= 100 ? 'bg-muted' : 'bg-copper')} style={{ width: `${pct}%` }} />
                          </span>
                        ) : (
                          <span className="block text-xs text-muted">tanpa kuota</span>
                        )}
                        {v.perCustomerLimit ? <span className="block text-xs text-muted">maks. {v.perCustomerLimit}×/member</span> : null}
                      </td>
                      <td className="hidden whitespace-nowrap px-3 py-2.5 text-muted md:table-cell">
                        {v.startsOn || v.endsOn ? `${v.startsOn ? fmtDate(v.startsOn) : '…'} – ${v.endsOn ? fmtDate(v.endsOn) : '…'}` : 'Ikut promo'}
                      </td>
                      <td className="px-3 py-2.5">
                        <Badge tone={tone}>{label}</Badge>
                      </td>
                      {manage && (
                        <td className="px-4 py-2.5 text-right">
                          <button className="text-xs font-semibold text-info-text hover:underline" disabled={toggle.isPending} onClick={() => toggle.mutate(v)}>
                            {v.active ? 'Nonaktifkan' : 'Aktifkan'}
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <Pagination page={list.data.page} pageSize={list.data.pageSize} total={list.data.total} onPage={setPage} />
          </>
        )}
      </div>
      {creating && <CreateDialog promos={voucherPromos} initial={voucherPromos.some((p) => p.id === promo) ? promo : (voucherPromos[0]?.id ?? '')} onClose={() => setCreating(false)} onMade={setMade} />}
      {made && <MadeDialog made={made} onClose={() => setMade(null)} />}
    </>
  );
}

function CreateDialog({ promos, initial, onClose, onMade }: { promos: Promotion[]; initial: string; onClose: () => void; onMade: (m: { batch: string | null; items: Voucher[] }) => void }) {
  const refresh = useCustomerRefresh();
  const [f, setF] = useState({ promotionId: initial, mode: 'one' as 'one' | 'batch', code: '', count: '50', prefix: '', usageLimit: '', perCustomerLimit: '1', startsOn: '', endsOn: '' });
  const [errs, setErrs] = useState<Record<string, string>>({});
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const save = useMutation({
    mutationFn: () =>
      api.post<{ batch: string | null; items: Voucher[] }>('/vouchers', {
        promotionId: f.promotionId,
        ...(f.mode === 'one' ? { code: f.code } : { count: parseInt(f.count || '0', 10), prefix: f.prefix || undefined }),
        usageLimit: f.usageLimit ? parseInt(f.usageLimit, 10) : f.mode === 'batch' ? 1 : null,
        perCustomerLimit: f.perCustomerLimit ? parseInt(f.perCustomerLimit, 10) : null,
        startsOn: f.startsOn || null,
        endsOn: f.endsOn || null,
      }),
    onSuccess: (r) => {
      toast.success(r.items.length === 1 ? `Kode ${r.items[0]!.code} dibuat` : `${r.items.length} kode dibuat`);
      refresh();
      onClose();
      onMade(r);
    },
    onError: (e) => {
      if (e instanceof ApiError && e.details?.fields) setErrs(e.details.fields as Record<string, string>);
      else toast.error(errorText(e));
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Buat kode voucher"
      description="Kuota dijaga database: kode berkuota 100 tidak bisa dipakai ke-101 kali walau dipakai bersamaan di banyak kasir."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Batal
          </Button>
          <Button variant="primary" loading={save.isPending} disabled={!f.promotionId || (f.mode === 'one' ? f.code.length < 3 : !parseInt(f.count || '0', 10))} onClick={() => save.mutate()}>
            Buat
          </Button>
        </>
      }
    >
      <div className="grid gap-4">
        <Field label="Promo" htmlFor="v-promo">
          <Select id="v-promo" value={f.promotionId} onChange={(e) => set('promotionId', e.target.value)}>
            {promos.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} · {promoValue(p)}
              </option>
            ))}
          </Select>
        </Field>
        <div role="radiogroup" aria-label="Cara membuat" className="inline-flex w-fit rounded-md border border-border bg-raised p-0.5">
          {(
            [
              ['one', 'Satu kode untuk dibagikan'],
              ['batch', 'Banyak kode sekali pakai'],
            ] as const
          ).map(([k, l]) => (
            <button key={k} role="radio" aria-checked={f.mode === k} onClick={() => set('mode', k)} className={cn('h-9 rounded-[5px] px-3 text-sm font-semibold', f.mode === k ? 'bg-shell text-shell-text' : 'text-muted')}>
              {l}
            </button>
          ))}
        </div>
        {f.mode === 'one' ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Kode" htmlFor="v-code" error={errs.code} hint="3–24 huruf/angka">
              <Input id="v-code" className="font-mono uppercase tracking-wider" value={f.code} maxLength={24} onChange={(e) => set('code', e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, ''))} placeholder="KOPIPAGI" />
            </Field>
            <Field label="Kuota total (opsional)" htmlFor="v-limit" hint="Kosong = tanpa batas">
              <Input id="v-limit" inputMode="numeric" value={f.usageLimit} onChange={(e) => set('usageLimit', e.target.value.replace(/\D/g, '').slice(0, 7))} />
            </Field>
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Jumlah kode" htmlFor="v-count" error={errs.count} hint="Maks. 500 sekali buat; setiap kode 1× pakai">
              <Input id="v-count" inputMode="numeric" value={f.count} onChange={(e) => set('count', e.target.value.replace(/\D/g, '').slice(0, 3))} />
            </Field>
            <Field label="Awalan (opsional)" htmlFor="v-prefix" error={errs.prefix} hint="Mis. IG → IG-7KQ2MX">
              <Input id="v-prefix" className="font-mono uppercase" value={f.prefix} maxLength={8} onChange={(e) => set('prefix', e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} />
            </Field>
          </div>
        )}
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Maks. per member" htmlFor="v-per" hint="Kosong = bebas; butuh member di kasir">
            <Input id="v-per" inputMode="numeric" value={f.perCustomerLimit} onChange={(e) => set('perCustomerLimit', e.target.value.replace(/\D/g, '').slice(0, 4))} />
          </Field>
          <Field label="Mulai" htmlFor="v-from">
            <Input id="v-from" type="date" value={f.startsOn} onChange={(e) => set('startsOn', e.target.value)} />
          </Field>
          <Field label="Sampai" htmlFor="v-to">
            <Input id="v-to" type="date" value={f.endsOn} onChange={(e) => set('endsOn', e.target.value)} />
          </Field>
        </div>
      </div>
    </Dialog>
  );
}

function MadeDialog({ made, onClose }: { made: { batch: string | null; items: Voucher[] }; onClose: () => void }) {
  const codes = made.items.map((v) => v.code);
  const csv = () => {
    const blob = new Blob([['kode', ...codes].join('\n') + '\n'], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `voucher-${made.batch ?? codes[0]}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={codes.length === 1 ? `Kode ${codes[0]} siap` : `${codes.length} kode siap`}
      description={made.batch ? `Batch ${made.batch}. Simpan atau bagikan sekarang; daftar tetap bisa dicari di tabel.` : 'Bagikan kode ini ke pelanggan.'}
      footer={
        <>
          <Button onClick={() => navigator.clipboard?.writeText(codes.join('\n')).then(() => toast.success('Kode disalin'))}>
            <Copy className="h-4 w-4" /> Salin
          </Button>
          {codes.length > 1 && (
            <Button onClick={csv}>
              <Download className="h-4 w-4" /> Unduh CSV
            </Button>
          )}
          <Button variant="primary" onClick={onClose}>
            Selesai
          </Button>
        </>
      }
    >
      <ul className="grid max-h-72 grid-cols-2 gap-1.5 overflow-y-auto font-mono text-sm sm:grid-cols-3">
        {codes.map((c) => (
          <li key={c} className="rounded bg-surface-2 px-2 py-1 text-center font-semibold tracking-wider">
            {c}
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
