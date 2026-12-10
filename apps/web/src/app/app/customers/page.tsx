'use client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Archive, ArchiveRestore, Cake, Coins, Contact, Copy, Mail, PencilLine, Phone, Plus, Search, ShieldCheck, ShieldOff, Trash2, UserX, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { api, qs } from '@/lib/api';
import { LEDGER_LABEL, type CustomerDetail, type CustomerList, type LoyaltyProgram, type Segment, type SegmentRules } from '@/lib/customers';
import { can, useMe, useRevealOnNarrow } from '@/lib/hooks';
import { orderNo, PAYMENT_LABEL, rp, type PaymentStatus } from '@/lib/sales';
import { fmtDate } from '@/lib/stock';
import { errorText } from '@/components/money/common';
import { CustomerDialog, EraseDialog, PointsDialog, SegmentDialog, useCustomerRefresh } from '@/components/customers/dialogs';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/input';
import { Badge, EmptyState, ErrorState, Pagination, Skeleton, TableSkeleton } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

type Sort = 'recent' | 'spend' | 'points' | 'visits' | 'name';
const SORTS: [Sort, string][] = [
  ['recent', 'Terakhir datang'],
  ['spend', 'Belanja terbesar'],
  ['points', 'Poin terbanyak'],
  ['visits', 'Paling sering datang'],
  ['name', 'Nama A–Z'],
];
const MONTH = new Date().getMonth() + 1;
/** One-tap filters; each is a segment rule, so any of them can be saved as a segment. */
const QUICK: { key: string; label: string; rules: SegmentRules }[] = [
  { key: 'birthday', label: 'Ultah bulan ini', rules: { birthdayMonth: MONTH } },
  { key: 'lapsed', label: 'Lama tak datang (60 hr)', rules: { inactiveForDays: 60, minVisits: 2 } },
  { key: 'regular', label: 'Langganan (≥5×)', rules: { minVisits: 5 } },
  { key: 'marketing', label: 'Setuju info promo', rules: { marketingOnly: true } },
];

const tierStyle = (color: string | null) => (color ? { boxShadow: `inset 3px 0 0 ${color}` } : undefined);

export default function CustomersPage() {
  const me = useMe();
  const manage = can(me.data, 'customers.manage');
  const [term, setTerm] = useState('');
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<Sort>('recent');
  const [page, setPage] = useState(1);
  const [segment, setSegment] = useState<string | null>(null);
  const [quick, setQuick] = useState<string | null>(null);
  const [tier, setTier] = useState('');
  const [status, setStatus] = useState<'active' | 'archived' | 'erased'>('active');
  const [sel, setSel] = useState<string | null>(null);
  // deep link from Analitik › Pelanggan: /app/customers?open=<id>
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('open');
    if (id) setSel(id);
  }, []);
  const [editing, setEditing] = useState<CustomerDetail | 'new' | null>(null);
  const [saving, setSaving] = useState(false);
  const panelRef = useRevealOnNarrow<HTMLDivElement>(sel);
  useEffect(() => {
    const t = setTimeout(() => {
      setQ(term.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [term]);
  const rules: SegmentRules = { ...(QUICK.find((x) => x.key === quick)?.rules ?? {}), ...(tier ? { tierIds: [tier] } : {}) };
  const params = {
    q: q || undefined,
    sort,
    page,
    pageSize: 50,
    status: status === 'active' ? undefined : status,
    segmentId: segment ?? undefined,
    tierId: tier || undefined,
    ...Object.fromEntries(Object.entries(QUICK.find((x) => x.key === quick)?.rules ?? {}).map(([k, v]) => [k, String(v)])),
  };
  const list = useQuery({ queryKey: ['customers', params], queryFn: () => api.get<CustomerList>(`/customers${qs(params)}`), placeholderData: (p) => p });
  const segments = useQuery({ queryKey: ['segments'], queryFn: () => api.get<Segment[]>('/customers/segments') });
  const program = useQuery({ queryKey: ['loyalty'], queryFn: () => api.get<LoyaltyProgram>('/loyalty') });
  const refresh = useCustomerRefresh();
  const dropSegment = useMutation({
    mutationFn: (id: string) => api.del(`/customers/segments/${id}`),
    onSuccess: () => {
      setSegment(null);
      refresh();
    },
    onError: (e) => toast.error(errorText(e)),
  });
  const s = list.data?.summary;
  const tiers = program.data?.tiers.filter((t) => t.status === 'active') ?? [];
  const adHoc = !segment && (!!quick || !!tier);

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <div className="relative w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
          <Input className="h-10 pl-9" aria-label="Cari member" placeholder="Cari nomor HP atau nama…" value={term} onChange={(e) => setTerm(e.target.value)} />
        </div>
        <Select aria-label="Urutkan" className="h-10 w-auto" value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
          {SORTS.map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </Select>
        {tiers.length > 0 && (
          <Select
            aria-label="Tier"
            className="h-10 w-auto"
            value={tier}
            onChange={(e) => {
              setTier(e.target.value);
              setPage(1);
            }}
          >
            <option value="">Semua tier</option>
            {tiers.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </Select>
        )}
        <Select
          aria-label="Status"
          className="h-10 w-auto"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as typeof status);
            setPage(1);
          }}
        >
          <option value="active">Aktif</option>
          <option value="archived">Arsip</option>
          <option value="erased">Data dihapus</option>
        </Select>
        {manage && (
          <Button variant="primary" className="ml-auto" onClick={() => setEditing('new')}>
            <Plus className="h-4 w-4" /> Tambah member
          </Button>
        )}
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2" role="group" aria-label="Segmen">
        <Chip
          on={!segment && !quick}
          onClick={() => {
            setSegment(null);
            setQuick(null);
            setPage(1);
          }}
        >
          Semua
        </Chip>
        {QUICK.map((x) => (
          <Chip
            key={x.key}
            on={quick === x.key}
            onClick={() => {
              setQuick(quick === x.key ? null : x.key);
              setSegment(null);
              setPage(1);
            }}
          >
            {x.key === 'birthday' && <Cake className="h-3.5 w-3.5" aria-hidden />}
            {x.label}
          </Chip>
        ))}
        {(segments.data ?? []).length > 0 && <span className="mx-1 h-5 w-px bg-border" aria-hidden />}
        {(segments.data ?? []).map((g) => (
          <Chip
            key={g.id}
            on={segment === g.id}
            onClick={() => {
              setSegment(segment === g.id ? null : g.id);
              setQuick(null);
              setPage(1);
            }}
          >
            {g.name} <span className="tabular-nums opacity-70">{g.count}</span>
          </Chip>
        ))}
        {manage && adHoc && (
          <button className="text-sm font-semibold text-info-text hover:underline" onClick={() => setSaving(true)}>
            + Simpan sebagai segmen
          </button>
        )}
        {manage && segment && (
          <button className="inline-flex items-center gap-1 text-sm font-semibold text-muted hover:text-danger-text" onClick={() => dropSegment.mutate(segment)}>
            <X className="h-3.5 w-3.5" aria-hidden /> Hapus segmen ini
          </button>
        )}
      </div>

      <dl className="mb-4 grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border bg-border md:grid-cols-4">
        <Stat label="Member" value={s ? s.members.toLocaleString('id-ID') : '—'} />
        <Stat label="Setuju info promo" value={s ? `${s.marketing.toLocaleString('id-ID')}` : '—'} sub={s && s.members ? `${Math.round((s.marketing / s.members) * 100)}% dari member` : undefined} />
        <Stat label="Poin beredar" value={s ? s.pointsOutstanding.toLocaleString('id-ID') : '—'} sub="Belum ditukar" />
        <Stat label="Belanja bersih" value={s ? rp(s.spend) : '—'} sub={s ? `${s.visits.toLocaleString('id-ID')} kunjungan` : undefined} />
      </dl>

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_460px]">
        <div className="overflow-hidden rounded-lg border border-border bg-surface">
          {list.isLoading ? (
            <TableSkeleton cols={5} />
          ) : list.error ? (
            <ErrorState message={list.error.message} onRetry={() => list.refetch()} />
          ) : !list.data?.items.length ? (
            <EmptyState
              icon={<Contact className="h-8 w-8" />}
              title={q || quick || segment || tier ? 'Tidak ada member yang cocok' : 'Belum ada member'}
              body="Kasir bisa mendaftarkan member dari layar kasir dengan persetujuan pelanggan, dan tamu bisa bergabung saat pesan lewat QR meja."
              action={manage && !q ? <Button onClick={() => setEditing('new')}>Tambah member</Button> : undefined}
            />
          ) : (
            <>
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-surface-2 text-left text-xs text-muted">
                    <th className="px-4 py-2.5 font-semibold">Member</th>
                    <th className="hidden px-3 py-2.5 text-right font-semibold md:table-cell">Datang</th>
                    <th className="px-3 py-2.5 text-right font-semibold">Belanja</th>
                    <th className="px-3 py-2.5 text-right font-semibold">Poin</th>
                    <th className="hidden px-4 py-2.5 font-semibold lg:table-cell">Terakhir</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {list.data.items.map((c) => (
                    <tr key={c.id} className={cn('cursor-pointer', sel === c.id ? 'bg-select' : 'hover:bg-surface-2')} onClick={() => setSel(c.id)}>
                      <td className={cn('px-4 py-2.5', sel === c.id && 'shadow-[inset_3px_0_0_var(--copper)]')}>
                        <button
                          className="font-semibold hover:underline"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSel(c.id);
                          }}
                        >
                          {c.name}
                        </button>
                        <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted">
                          <span className="tabular-nums">{c.phone || '—'}</span>
                          {c.tier && (
                            <span className="rounded-sm bg-surface-2 px-1.5 font-semibold text-text" style={tierStyle(c.tier.color)}>
                              {c.tier.name}
                            </span>
                          )}
                          {c.marketingOptIn && <span title="Setuju info promo">✉︎</span>}
                        </p>
                      </td>
                      <td className="hidden whitespace-nowrap px-3 py-2.5 text-right tabular-nums md:table-cell">{c.visits}×</td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">{rp(c.totalSpend)}</td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right font-semibold tabular-nums">{c.points.toLocaleString('id-ID')}</td>
                      <td className="hidden whitespace-nowrap px-4 py-2.5 text-muted lg:table-cell">{c.lastVisitAt ? fmtDate(c.lastVisitAt) : 'Belum'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <Pagination page={list.data.page} pageSize={list.data.pageSize} total={list.data.total} onPage={setPage} />
            </>
          )}
        </div>
        <div ref={panelRef} className="scroll-mt-4 xl:sticky xl:top-4">
          {sel ? (
            <CustomerPanel id={sel} onEdit={(c) => setEditing(c)} onClose={() => setSel(null)} />
          ) : (
            <div className="hidden rounded-lg border border-dashed border-border p-6 text-sm text-muted xl:block">
              Pilih member untuk melihat poin, tier, persetujuan data, riwayat pesanan, dan buku poinnya.
            </div>
          )}
        </div>
      </div>
      {editing && <CustomerDialog customer={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} onSaved={(id) => setSel(id)} />}
      {saving && <SegmentDialog rules={rules} onClose={() => setSaving(false)} onSaved={(id) => (setSegment(id), setQuick(null), setTier(''))} />}
    </>
  );
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      aria-pressed={on}
      onClick={onClick}
      className={cn('inline-flex h-9 items-center gap-1.5 rounded-full border px-3 text-sm font-semibold', on ? 'border-shell bg-shell text-shell-text' : 'border-border bg-raised text-muted hover:text-text')}
    >
      {children}
    </button>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="bg-surface px-4 py-3">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="text-lg font-bold tabular-nums">{value}</dd>
      {sub && <dd className="text-xs text-muted">{sub}</dd>}
    </div>
  );
}

function CustomerPanel({ id, onEdit, onClose }: { id: string; onEdit: (c: CustomerDetail) => void; onClose: () => void }) {
  const me = useMe();
  const manage = can(me.data, 'customers.manage');
  const refresh = useCustomerRefresh();
  const d = useQuery({ queryKey: ['customer', id], queryFn: () => api.get<CustomerDetail>(`/customers/${id}`) });
  const [points, setPoints] = useState(false);
  const [erase, setErase] = useState(false);
  const archive = useMutation({
    mutationFn: (status: 'active' | 'archived') => api.patch(`/customers/${id}`, { status }),
    onSuccess: () => refresh(),
    onError: (e) => toast.error(errorText(e)),
  });
  const marketing = useMutation({
    mutationFn: (v: boolean) => api.patch(`/customers/${id}`, { marketingOptIn: v }),
    onSuccess: () => refresh(),
    onError: (e) => toast.error(errorText(e)),
  });
  if (d.isLoading) return <Skeleton className="h-[520px] w-full" />;
  if (d.error || !d.data) return <ErrorState message={d.error?.message ?? 'Tidak ditemukan'} onRetry={() => d.refetch()} />;
  const c = d.data;
  const erased = c.status === 'erased';
  const progress = c.nextTier ? Math.min(100, Math.round(((c.nextTier.minSpend - c.nextTier.missing) / c.nextTier.minSpend) * 100)) : 100;
  return (
    <section aria-label={`Detail ${c.name}`} className="overflow-hidden rounded-lg border border-border bg-surface">
      <header className="border-b border-border p-4" style={c.tier?.color ? { boxShadow: `inset 0 3px 0 ${c.tier.color}` } : undefined}>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-lg font-bold leading-snug">{c.name}</h2>
            <p className="text-sm text-muted">
              {c.tier ? `${c.tier.name}${c.tier.multiplierBp !== 10_000 ? ` · poin ×${c.tier.multiplierBp / 10_000}` : ''}` : 'Belum ada tier'} · member sejak {fmtDate(c.createdAt)}
              {c.source === 'self_order' ? ' (daftar via QR)' : c.source === 'pos' ? ' (daftar di kasir)' : ''}
            </p>
          </div>
          <div className="flex items-center gap-1">
            {c.status === 'archived' && <Badge>Arsip</Badge>}
            {erased && <Badge tone="danger">Data dihapus</Badge>}
            <button className="rounded p-1 text-muted hover:text-text xl:hidden" aria-label="Tutup detail" onClick={onClose}>
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
        {!erased && (
          <ul className="mt-3 space-y-1 text-sm">
            <li>
              <a href={`tel:${c.phone.replace(/\D/g, '')}`} className="inline-flex items-center gap-2 tabular-nums hover:underline">
                <Phone className="h-3.5 w-3.5 text-muted" aria-hidden /> {c.phone}
              </a>
            </li>
            {c.email && (
              <li>
                <a href={`mailto:${c.email}`} className="inline-flex items-center gap-2 hover:underline">
                  <Mail className="h-3.5 w-3.5 text-muted" aria-hidden /> {c.email}
                </a>
              </li>
            )}
            {(c.birthDate || c.homeOutlet) && (
              <li className="text-muted">{[c.birthDate && `Lahir ${fmtDate(c.birthDate)}`, c.homeOutlet && `Langganan di ${c.homeOutlet.name}`].filter(Boolean).join(' · ')}</li>
            )}
          </ul>
        )}
        {c.note && <p className="mt-2 rounded-md bg-surface-2 px-3 py-2 text-sm">{c.note}</p>}
      </header>

      <dl className="grid grid-cols-3 gap-px border-b border-border bg-border text-sm">
        <div className="bg-surface px-4 py-2.5">
          <dt className="text-xs text-muted">Poin</dt>
          <dd className="text-lg font-bold tabular-nums">{c.points.toLocaleString('id-ID')}</dd>
          <dd className="text-xs text-muted">{c.pointsExpireAt ? `hangus ${fmtDate(c.pointsExpireAt)}` : `${c.lifetimePoints} sepanjang waktu`}</dd>
        </div>
        <div className="bg-surface px-4 py-2.5">
          <dt className="text-xs text-muted">Kunjungan</dt>
          <dd className="text-lg font-bold tabular-nums">{c.visits}×</dd>
          <dd className="text-xs text-muted">rata-rata {rp(c.avgSpend)}</dd>
        </div>
        <div className="bg-surface px-4 py-2.5">
          <dt className="text-xs text-muted">Belanja</dt>
          <dd className="text-lg font-bold tabular-nums">{rp(c.totalSpend)}</dd>
          <dd className="text-xs text-muted">{c.lastVisitAt ? `terakhir ${fmtDate(c.lastVisitAt)}` : 'belum datang'}</dd>
        </div>
      </dl>

      {!erased && (
        <div className="border-b border-border px-4 py-3">
          <div className="mb-1.5 flex items-baseline justify-between gap-2 text-sm">
            <span className="font-semibold">Belanja 365 hari: {rp(c.spend365)}</span>
            <span className="text-xs text-muted">{c.nextTier ? `${rp(c.nextTier.missing)} lagi ke ${c.nextTier.name}` : c.tier ? 'Tier tertinggi' : ''}</span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100} aria-label="Menuju tier berikutnya">
            <div className="h-full rounded-full bg-copper" style={{ width: `${progress}%` }} />
          </div>
        </div>
      )}

      {manage && !erased && (
        <div className="flex flex-wrap gap-2 border-b border-border p-4">
          <Button onClick={() => onEdit(c)}>
            <PencilLine className="h-4 w-4" /> Ubah
          </Button>
          <Button onClick={() => setPoints(true)}>
            <Coins className="h-4 w-4" /> Koreksi poin
          </Button>
          <Button variant="ghost" loading={archive.isPending} onClick={() => archive.mutate(c.status === 'active' ? 'archived' : 'active')}>
            {c.status === 'active' ? <Archive className="h-4 w-4" /> : <ArchiveRestore className="h-4 w-4" />}
            {c.status === 'active' ? 'Arsipkan' : 'Aktifkan'}
          </Button>
          <Button variant="ghost" className="text-danger-text" onClick={() => setErase(true)}>
            <UserX className="h-4 w-4" /> Hapus data
          </Button>
        </div>
      )}

      <div className="grid gap-5 p-4">
        <section>
          <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-muted">Persetujuan data</h3>
          <ul className="grid gap-1.5 text-sm">
            <li className="flex items-center gap-2">
              {c.consent.membership?.granted ? <ShieldCheck className="h-4 w-4 text-success-text" aria-hidden /> : <ShieldOff className="h-4 w-4 text-muted" aria-hidden />}
              Data untuk member: {c.consent.membership?.granted ? `setuju sejak ${fmtDate(c.consent.membership.at)}` : 'dicabut'}
            </li>
            <li className="flex flex-wrap items-center gap-2">
              {c.consent.marketing?.granted ? <ShieldCheck className="h-4 w-4 text-success-text" aria-hidden /> : <ShieldOff className="h-4 w-4 text-muted" aria-hidden />}
              Info promo: {c.consent.marketing?.granted ? `setuju (${fmtDate(c.consent.marketing.at)})` : 'tidak'}
              {manage && !erased && (
                <button className="text-xs font-semibold text-info-text hover:underline" disabled={marketing.isPending} onClick={() => marketing.mutate(!c.consent.marketing?.granted)}>
                  {c.consent.marketing?.granted ? 'Catat pencabutan' : 'Catat persetujuan'}
                </button>
              )}
            </li>
          </ul>
        </section>

        {(c.referralCode || c.referredBy || c.referred.length > 0) && !erased && (
          <section>
            <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-muted">Referral</h3>
            {c.referralCode && (
              <p className="flex items-center gap-2 text-sm">
                Kode ajak teman <b className="font-mono tracking-widest">{c.referralCode}</b>
                <button
                  className="rounded p-1 text-muted hover:text-text"
                  aria-label="Salin kode referral"
                  onClick={() => navigator.clipboard?.writeText(c.referralCode!).then(() => toast.success('Kode disalin'))}
                >
                  <Copy className="h-3.5 w-3.5" />
                </button>
              </p>
            )}
            {c.referredBy && <p className="text-sm text-muted">Diajak oleh {c.referredBy.name}</p>}
            {c.referred.length > 0 && (
              <p className="text-sm text-muted">
                Mengajak {c.referred.length} teman: {c.referred.map((r) => `${r.name}${r.status === 'pending' ? ' (belum belanja)' : ''}`).join(', ')}
              </p>
            )}
          </section>
        )}

        <section>
          <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-muted">Buku poin</h3>
          {!c.ledger.length ? (
            <p className="text-sm text-muted">Belum ada pergerakan poin.</p>
          ) : (
            <ul className="divide-y divide-border text-sm">
              {c.ledger.slice(0, 12).map((e) => (
                <li key={e.id} className="flex items-baseline justify-between gap-3 py-1.5">
                  <span className="min-w-0">
                    <span className="font-semibold">{LEDGER_LABEL[e.kind]}</span>
                    {e.note && <span className="text-muted"> · {e.note}</span>}
                    <span className="block text-xs text-muted">{fmtDate(e.at)}</span>
                  </span>
                  <span className="whitespace-nowrap text-right tabular-nums">
                    <b className={e.points > 0 ? 'text-success-text' : 'text-text'}>
                      {e.points > 0 ? '+' : '−'}
                      {Math.abs(e.points)}
                    </b>
                    <span className="block text-xs text-muted">saldo {e.balanceAfter}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section>
          <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-muted">Pesanan terakhir</h3>
          {!c.orders.length ? (
            <p className="text-sm text-muted">Belum ada pesanan.</p>
          ) : (
            <ul className="divide-y divide-border text-sm">
              {c.orders.slice(0, 8).map((o) => (
                <li key={o.id} className="flex items-baseline justify-between gap-3 py-1.5">
                  <span>
                    <b className="tabular-nums">{orderNo(o.number)}</b> <span className="text-muted">· {o.outlet}{o.channel === 'self_order' ? ' · QR' : ''} · {fmtDate(o.createdAt)}</span>
                    {o.promoDiscount > 0 && <span className="block text-xs text-success-text">hemat {rp(o.promoDiscount)}</span>}
                  </span>
                  <span className="whitespace-nowrap text-right">
                    <b className="tabular-nums">{rp(o.total)}</b>
                    <span className="block text-xs text-muted">{PAYMENT_LABEL[o.paymentStatus as PaymentStatus]?.[0] ?? o.paymentStatus}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        {c.reviews.length > 0 && (
          <section>
            <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-muted">Ulasan</h3>
            <ul className="grid gap-1.5 text-sm">
              {c.reviews.map((r, i) => (
                <li key={i}>
                  <span className="text-copper" aria-label={`${r.rating} dari 5`}>
                    {'★'.repeat(r.rating)}
                    <span className="text-border">{'★'.repeat(5 - r.rating)}</span>
                  </span>{' '}
                  <b>{r.product}</b>
                  {r.comment && <span className="text-muted"> · “{r.comment}”</span>}
                  {r.hidden && <span className="text-xs text-muted"> (disembunyikan)</span>}
                </li>
              ))}
            </ul>
          </section>
        )}
        {manage && erased && (
          <p className="flex items-center gap-2 text-sm text-muted">
            <Trash2 className="h-4 w-4" aria-hidden /> Data pribadi dihapus {c.erasedAt ? fmtDate(c.erasedAt) : ''}. Angka penjualan tetap tercatat tanpa nama.
          </p>
        )}
      </div>
      {points && <PointsDialog customer={c} onClose={() => setPoints(false)} />}
      {erase && <EraseDialog customer={c} onClose={() => setErase(false)} />}
    </section>
  );
}
