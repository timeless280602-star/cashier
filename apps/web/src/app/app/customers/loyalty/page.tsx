'use client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { pointsEarned } from '@tenant-os/domain';
import { Archive, ArchiveRestore, Crown, Gift, PencilLine, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import type { LoyaltyProgram, LoyaltySettings, Reward, Tier } from '@/lib/customers';
import { digits, moneyInput } from '@/lib/finance';
import { can, useMe } from '@/lib/hooks';
import { rp } from '@/lib/sales';
import { errorText } from '@/components/money/common';
import { useCustomerRefresh } from '@/components/customers/dialogs';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';
import { Badge, EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

const TIER_COLORS = ['#8A8F98', '#B08D57', '#C9A227', '#6E7F8D', '#943F2D', '#2F5D50'];

export default function LoyaltyPage() {
  const me = useMe();
  const manage = can(me.data, 'loyalty.manage');
  const q = useQuery({ queryKey: ['loyalty'], queryFn: () => api.get<LoyaltyProgram>('/loyalty') });
  const [tier, setTier] = useState<Tier | 'new' | null>(null);
  const [reward, setReward] = useState<Reward | 'new' | null>(null);
  if (q.isLoading) return <Skeleton className="h-96 w-full" />;
  if (q.error || !q.data) return <ErrorState message={q.error?.message ?? 'Gagal memuat'} onRetry={() => q.refetch()} />;
  const p = q.data;
  return (
    <div className="grid gap-6">
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
        <SettingsCard settings={p.settings} manage={manage} tiers={p.tiers} />
        <section className="rounded-lg border border-border bg-surface" aria-label="Ringkasan program">
          <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-t-lg bg-border">
            <div className="bg-surface px-4 py-3">
              <dt className="text-xs text-muted">Member aktif</dt>
              <dd className="text-xl font-bold tabular-nums">{p.members.toLocaleString('id-ID')}</dd>
            </div>
            <div className="bg-surface px-4 py-3">
              <dt className="text-xs text-muted">Poin beredar</dt>
              <dd className="text-xl font-bold tabular-nums">{p.pointsOutstanding.toLocaleString('id-ID')}</dd>
            </div>
          </dl>
          <p className="border-t border-border px-4 py-3 text-sm text-muted">
            Poin baru menjadi potongan saat ditukar, dan tercatat di laporan laba rugi sebagai diskon pada tanggal penukaran. Ada {p.untiered} member yang belum masuk tier.
          </p>
        </section>
      </div>

      <section aria-labelledby="tiers-h">
        <div className="mb-2 flex items-end justify-between gap-3">
          <div>
            <h2 id="tiers-h" className="text-lg font-bold">
              Tier member
            </h2>
            <p className="text-sm text-muted">Tier dihitung dari belanja bersih 365 hari terakhir dan diperbarui otomatis setiap ada transaksi.</p>
          </div>
          {manage && (
            <Button onClick={() => setTier('new')}>
              <Plus className="h-4 w-4" /> Tambah tier
            </Button>
          )}
        </div>
        <div className="overflow-hidden rounded-lg border border-border bg-surface">
          {!p.tiers.length ? (
            <EmptyState icon={<Crown className="h-8 w-8" />} title="Belum ada tier" body="Contoh: Silver dari Rp0, Gold dari Rp1.000.000 dengan poin ×1,5." />
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-surface-2 text-left text-xs text-muted">
                  <th className="px-4 py-2.5 font-semibold">Tier</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Mulai belanja</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Poin</th>
                  <th className="hidden px-3 py-2.5 font-semibold md:table-cell">Keuntungan</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Member</th>
                  {manage && <th className="w-24 px-4 py-2.5" />}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {p.tiers.map((t) => (
                  <tr key={t.id} className={cn(t.status === 'archived' && 'text-muted')}>
                    <td className="px-4 py-2.5">
                      <span className="inline-flex items-center gap-2 font-semibold">
                        <span className="h-3 w-3 rounded-sm" style={{ background: t.color ?? 'var(--border)' }} aria-hidden />
                        {t.name}
                        {t.status === 'archived' && <Badge>Arsip</Badge>}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">{rp(t.minSpend)}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">×{(t.earnMultiplierBp / 10_000).toLocaleString('id-ID')}</td>
                    <td className="hidden px-3 py-2.5 text-muted md:table-cell">{t.perks ?? '—'}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{t.members}</td>
                    {manage && (
                      <td className="px-4 py-2.5 text-right">
                        <button className="rounded p-1.5 text-muted hover:text-text" aria-label={`Ubah ${t.name}`} onClick={() => setTier(t)}>
                          <PencilLine className="h-4 w-4" />
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      <section aria-labelledby="rw-h">
        <div className="mb-2 flex items-end justify-between gap-3">
          <div>
            <h2 id="rw-h" className="text-lg font-bold">
              Hadiah tukar poin
            </h2>
            <p className="text-sm text-muted">Ditukar di kasir saat member ada di pesanan. Satu hadiah per pesanan; batal pesanan mengembalikan poinnya.</p>
          </div>
          {manage && (
            <Button onClick={() => setReward('new')}>
              <Plus className="h-4 w-4" /> Tambah hadiah
            </Button>
          )}
        </div>
        <div className="overflow-hidden rounded-lg border border-border bg-surface">
          {!p.rewards.length ? (
            <EmptyState icon={<Gift className="h-8 w-8" />} title="Belum ada hadiah" body="Contoh: potongan Rp10.000 untuk 50 poin, atau satu Es Kopi Susu gratis untuk 120 poin." />
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-surface-2 text-left text-xs text-muted">
                  <th className="px-4 py-2.5 font-semibold">Hadiah</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Poin</th>
                  <th className="hidden px-3 py-2.5 text-right font-semibold md:table-cell">Ditukar 90 hr</th>
                  {manage && <th className="w-24 px-4 py-2.5" />}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {p.rewards.map((r) => (
                  <tr key={r.id} className={cn(r.status === 'archived' && 'text-muted')}>
                    <td className="px-4 py-2.5">
                      <span className="font-semibold">{r.name}</span> {r.status === 'archived' && <Badge>Arsip</Badge>}
                      <p className="text-xs text-muted">{r.kind === 'amount' ? `Potongan ${rp(r.value)}` : `Gratis ${r.product ?? 'menu'} (1 porsi)`}</p>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right font-semibold tabular-nums">{r.pointsCost}</td>
                    <td className="hidden whitespace-nowrap px-3 py-2.5 text-right tabular-nums md:table-cell">{r.redeemed90d}×</td>
                    {manage && (
                      <td className="px-4 py-2.5 text-right">
                        <button className="rounded p-1.5 text-muted hover:text-text" aria-label={`Ubah ${r.name}`} onClick={() => setReward(r)}>
                          <PencilLine className="h-4 w-4" />
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>
      {tier && <TierDialog tier={tier === 'new' ? undefined : tier} onClose={() => setTier(null)} />}
      {reward && <RewardDialog reward={reward === 'new' ? undefined : reward} onClose={() => setReward(null)} />}
    </div>
  );
}

function SettingsCard({ settings, manage, tiers }: { settings: LoyaltySettings; manage: boolean; tiers: Tier[] }) {
  const refresh = useCustomerRefresh();
  const [f, setF] = useState(settings);
  useEffect(() => setF(settings), [settings]);
  const dirty = JSON.stringify(f) !== JSON.stringify(settings);
  const save = useMutation({
    mutationFn: () => api.put<LoyaltySettings>('/loyalty/settings', f),
    onSuccess: () => {
      toast.success('Aturan poin disimpan');
      refresh();
    },
    onError: (e) => toast.error(errorText(e)),
  });
  const set = <K extends keyof LoyaltySettings>(k: K, v: LoyaltySettings[K]) => setF((x) => ({ ...x, [k]: v }));
  const top = tiers.filter((t) => t.status === 'active').sort((a, b) => b.earnMultiplierBp - a.earnMultiplierBp)[0];
  const example = 150_000;
  return (
    <section className="rounded-lg border border-border bg-surface" aria-labelledby="rules-h">
      <header className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
        <div>
          <h2 id="rules-h" className="font-bold">
            Aturan poin
          </h2>
          <p className="text-sm text-muted">Berlaku untuk semua outlet. Perubahan tercatat di audit log.</p>
        </div>
        <label className="flex items-center gap-2 text-sm font-semibold">
          <input type="checkbox" className="h-5 w-5 accent-[var(--primary)]" disabled={!manage} checked={f.enabled} onChange={(e) => set('enabled', e.target.checked)} />
          Program aktif
        </label>
      </header>
      <fieldset disabled={!manage} className={cn('grid gap-4 p-4 sm:grid-cols-2', !f.enabled && 'opacity-60')}>
        <Field label="1 poin untuk setiap belanja bersih" htmlFor="l-earn" hint="Setelah promo dan diskon, sebelum pajak & service">
          <div className="relative">
            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted">Rp</span>
            <Input id="l-earn" className="pl-9 tabular-nums" inputMode="numeric" value={moneyInput(String(f.earnPer))} onChange={(e) => set('earnPer', Math.max(0, digits(e.target.value)))} />
          </div>
        </Field>
        <Field label="Poin hangus" htmlFor="l-exp" hint="Dihitung sejak aktivitas poin terakhir member">
          <Select id="l-exp" value={f.expiryMonths ?? ''} onChange={(e) => set('expiryMonths', e.target.value ? Number(e.target.value) : null)}>
            <option value="">Tidak pernah hangus</option>
            {[3, 6, 12, 18, 24].map((m) => (
              <option key={m} value={m}>
                Setelah {m} bulan tanpa aktivitas
              </option>
            ))}
          </Select>
        </Field>
        <div className="sm:col-span-2 rounded-md border border-border bg-raised p-3">
          <label className="flex items-center gap-2 text-sm font-semibold">
            <input type="checkbox" className="h-5 w-5 accent-[var(--primary)]" checked={f.referralEnabled} onChange={(e) => set('referralEnabled', e.target.checked)} />
            Ajak teman (referral)
          </label>
          {f.referralEnabled && (
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <Field label="Bonus untuk yang mengajak" htmlFor="l-rr">
                <Input id="l-rr" inputMode="numeric" className="tabular-nums" value={f.referrerBonus} onChange={(e) => set('referrerBonus', digits(e.target.value))} />
              </Field>
              <Field label="Bonus untuk teman baru" htmlFor="l-re">
                <Input id="l-re" inputMode="numeric" className="tabular-nums" value={f.refereeBonus} onChange={(e) => set('refereeBonus', digits(e.target.value))} />
              </Field>
              <p className="text-xs text-muted sm:col-span-2">Bonus masuk sekali, saat pesanan pertama teman baru lunas.</p>
            </div>
          )}
        </div>
      </fieldset>
      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-raised px-4 py-3">
        <p className="text-sm text-muted">
          Contoh: belanja bersih {rp(example)} → <b className="tabular-nums text-text">{pointsEarned(example, { enabled: true, earnPer: f.earnPer || 1 })} poin</b>
          {top && top.earnMultiplierBp !== 10_000 ? ` (${top.name}: ${pointsEarned(example, { enabled: true, earnPer: f.earnPer || 1 }, top.earnMultiplierBp)} poin)` : ''}
        </p>
        {manage && (
          <div className="flex gap-2">
            {dirty && (
              <Button variant="ghost" onClick={() => setF(settings)}>
                Batal
              </Button>
            )}
            <Button variant="primary" disabled={!dirty || f.earnPer < 100} loading={save.isPending} onClick={() => save.mutate()}>
              Simpan aturan
            </Button>
          </div>
        )}
      </footer>
    </section>
  );
}

function TierDialog({ tier, onClose }: { tier?: Tier; onClose: () => void }) {
  const refresh = useCustomerRefresh();
  const [f, setF] = useState({
    name: tier?.name ?? '',
    minSpend: String(tier?.minSpend ?? ''),
    mult: String((tier?.earnMultiplierBp ?? 10_000) / 10_000),
    perks: tier?.perks ?? '',
    color: tier?.color ?? TIER_COLORS[0]!,
  });
  const mult = Math.round(parseFloat(f.mult.replace(',', '.') || '1') * 10_000);
  const save = useMutation({
    mutationFn: (extra: { status?: 'active' | 'archived' } = {}) => {
      const body = { name: f.name.trim(), minSpend: digits(f.minSpend), earnMultiplierBp: mult, perks: f.perks.trim() || null, color: f.color, ...extra };
      return tier ? api.patch(`/loyalty/tiers/${tier.id}`, extra.status ? extra : body) : api.post('/loyalty/tiers', body);
    },
    onSuccess: () => {
      toast.success('Tier disimpan; member dipindah sesuai belanjanya');
      refresh();
      onClose();
    },
    onError: (e) => toast.error(errorText(e)),
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={tier ? `Ubah tier ${tier.name}` : 'Tambah tier'}
      footer={
        <>
          {tier && (
            <Button variant="ghost" className="mr-auto" onClick={() => save.mutate({ status: tier.status === 'active' ? 'archived' : 'active' })}>
              {tier.status === 'active' ? <Archive className="h-4 w-4" /> : <ArchiveRestore className="h-4 w-4" />}
              {tier.status === 'active' ? 'Arsipkan' : 'Aktifkan'}
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Batal
          </Button>
          <Button variant="primary" disabled={!f.name.trim() || !(mult >= 0)} loading={save.isPending} onClick={() => save.mutate({})}>
            Simpan
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Nama" htmlFor="t-name">
          <Input id="t-name" value={f.name} maxLength={40} placeholder="Gold" onChange={(e) => setF({ ...f, name: e.target.value })} />
        </Field>
        <Field label="Mulai dari belanja 365 hari" htmlFor="t-min">
          <Input id="t-min" inputMode="numeric" className="tabular-nums" value={moneyInput(f.minSpend)} onChange={(e) => setF({ ...f, minSpend: e.target.value })} />
        </Field>
        <Field label="Kelipatan poin" htmlFor="t-mult" hint="1 = normal, 1,5 = poin 50% lebih banyak">
          <Input id="t-mult" inputMode="decimal" className="tabular-nums" value={f.mult} onChange={(e) => setF({ ...f, mult: e.target.value.replace(/[^0-9.,]/g, '') })} />
        </Field>
        <div className="space-y-1.5">
          <span className="block text-sm font-semibold">Warna</span>
          <div className="flex gap-2" role="radiogroup" aria-label="Warna tier">
            {TIER_COLORS.map((c) => (
              <button
                key={c}
                role="radio"
                aria-checked={f.color === c}
                aria-label={c}
                onClick={() => setF({ ...f, color: c })}
                className={cn('h-9 w-9 rounded-md border-2', f.color === c ? 'border-text' : 'border-transparent')}
                style={{ background: c }}
              />
            ))}
          </div>
        </div>
        <div className="sm:col-span-2">
          <Field label="Keuntungan (opsional)" htmlFor="t-perks">
            <Input id="t-perks" value={f.perks} maxLength={200} placeholder="Mis. upsize gratis setiap Jumat" onChange={(e) => setF({ ...f, perks: e.target.value })} />
          </Field>
        </div>
      </div>
    </Dialog>
  );
}

function RewardDialog({ reward, onClose }: { reward?: Reward; onClose: () => void }) {
  const refresh = useCustomerRefresh();
  const products = useQuery({ queryKey: ['products', 'reward-pick'], queryFn: () => api.get<{ id: string; name: string; basePrice: number }[]>('/catalog/products?status=active') });
  const [f, setF] = useState({
    name: reward?.name ?? '',
    kind: reward?.kind ?? ('amount' as 'amount' | 'free_item'),
    pointsCost: String(reward?.pointsCost ?? ''),
    value: String(reward?.value ?? ''),
    productId: reward?.productId ?? '',
  });
  const save = useMutation({
    mutationFn: (extra: { status?: 'active' | 'archived' } = {}) => {
      const body = {
        name: f.name.trim(),
        kind: f.kind,
        pointsCost: parseInt(f.pointsCost || '0', 10),
        value: f.kind === 'amount' ? digits(f.value) : 0,
        productId: f.kind === 'free_item' ? f.productId || null : null,
      };
      return reward ? api.patch(`/loyalty/rewards/${reward.id}`, extra.status ? extra : body) : api.post('/loyalty/rewards', body);
    },
    onSuccess: () => {
      toast.success('Hadiah disimpan');
      refresh();
      onClose();
    },
    onError: (e) => toast.error(errorText(e)),
  });
  const valid = f.name.trim() && parseInt(f.pointsCost || '0', 10) > 0 && (f.kind === 'amount' ? digits(f.value) > 0 : !!f.productId);
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={reward ? `Ubah ${reward.name}` : 'Tambah hadiah'}
      footer={
        <>
          {reward && (
            <Button variant="ghost" className="mr-auto" onClick={() => save.mutate({ status: reward.status === 'active' ? 'archived' : 'active' })}>
              {reward.status === 'active' ? 'Arsipkan' : 'Aktifkan'}
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Batal
          </Button>
          <Button variant="primary" disabled={!valid} loading={save.isPending} onClick={() => save.mutate({})}>
            Simpan
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <Field label="Nama hadiah" htmlFor="r-name">
            <Input id="r-name" value={f.name} maxLength={60} placeholder="Potongan 10rb" onChange={(e) => setF({ ...f, name: e.target.value })} />
          </Field>
        </div>
        <Field label="Jenis" htmlFor="r-kind">
          <Select id="r-kind" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as 'amount' | 'free_item' })}>
            <option value="amount">Potongan rupiah</option>
            <option value="free_item">Menu gratis</option>
          </Select>
        </Field>
        <Field label="Harga poin" htmlFor="r-pts">
          <Input id="r-pts" inputMode="numeric" className="tabular-nums" value={f.pointsCost} onChange={(e) => setF({ ...f, pointsCost: e.target.value.replace(/\D/g, '').slice(0, 7) })} />
        </Field>
        {f.kind === 'amount' ? (
          <Field label="Potongan" htmlFor="r-val" hint="Tidak bisa melebihi belanja; total tidak pernah minus">
            <Input id="r-val" inputMode="numeric" className="tabular-nums" value={moneyInput(f.value)} onChange={(e) => setF({ ...f, value: e.target.value })} />
          </Field>
        ) : (
          <Field label="Menu" htmlFor="r-prod" hint="Menu harus ada di pesanan; satu porsinya (dengan variannya) jadi gratis">
            <Select id="r-prod" value={f.productId} onChange={(e) => setF({ ...f, productId: e.target.value })}>
              <option value="">Pilih menu…</option>
              {(products.data ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
      </div>
    </Dialog>
  );
}
