'use client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { applyPromotions, clockAt, type OrderType, type PromoKind, type PromoRule } from '@tenant-os/domain';
import { Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { api, ApiError } from '@/lib/api';
import { DAY_SHORT, PROMO_KIND_LABEL, promoConditions, type LoyaltyProgram, type Promotion } from '@/lib/customers';
import { digits, moneyInput } from '@/lib/finance';
import { useMe } from '@/lib/hooks';
import { rp } from '@/lib/sales';
import { errorText } from '@/components/money/common';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { useCustomerRefresh } from './dialogs';

interface ProductLite {
  id: string;
  name: string;
  categoryId: string | null;
  basePrice: number;
}

export const useProductsLite = () => useQuery({ queryKey: ['products', 'lite'], queryFn: () => api.get<ProductLite[]>('/catalog/products?status=active') });
export const useCategoriesLite = () => useQuery({ queryKey: ['categories'], queryFn: () => api.get<{ id: string; name: string }[]>('/catalog/categories') });

const PERCENT: PromoKind[] = ['order_percent', 'item_percent', 'buy_x_get_y'];
const ITEM: PromoKind[] = ['item_percent', 'item_amount', 'buy_x_get_y'];
const TYPES: [OrderType, string][] = [
  ['dine_in', 'Dine-in'],
  ['takeaway', 'Takeaway'],
  ['delivery', 'Delivery'],
  ['pickup', 'Pickup'],
];

function Toggle<T extends string | number>({ items, value, onChange, label }: { items: [T, string][]; value: T[]; onChange: (v: T[]) => void; label: string }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      {items.map(([k, l]) => {
        const on = value.includes(k);
        return (
          <button
            key={String(k)}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(on ? value.filter((x) => x !== k) : [...value, k])}
            className={cn('h-9 rounded-md border px-3 text-sm font-semibold', on ? 'border-shell bg-shell text-shell-text' : 'border-border bg-raised text-muted hover:text-text')}
          >
            {l}
          </button>
        );
      })}
    </div>
  );
}

/** Create or edit a promotion; the preview prices a sample order with the same engine the till uses. */
export function PromoDialog({ promo, onClose, onSaved }: { promo?: Promotion; onClose: () => void; onSaved: (id: string) => void }) {
  const me = useMe();
  const refresh = useCustomerRefresh();
  const outlets = me.data?.tenant?.outlets ?? [];
  const products = useProductsLite();
  const categories = useCategoriesLite();
  const program = useQuery({ queryKey: ['loyalty'], queryFn: () => api.get<LoyaltyProgram>('/loyalty') });
  const tiers = (program.data?.tiers ?? []).filter((t) => t.status === 'active');
  const [f, setF] = useState({
    name: promo?.name ?? '',
    description: promo?.description ?? '',
    kind: promo?.kind ?? ('order_percent' as PromoKind),
    value: String(promo?.value ?? ''),
    maxDiscount: promo?.maxDiscount ? String(promo.maxDiscount) : '',
    buyQty: String(promo?.buyQty ?? 2),
    getQty: String(promo?.getQty ?? 1),
    priority: String(promo?.priority ?? 100),
    stackable: promo?.stackable ?? true,
    productIds: promo?.productIds ?? [],
    categoryIds: promo?.categoryIds ?? [],
    minSubtotal: promo?.minSubtotal ? String(promo.minSubtotal) : '',
    orderTypes: promo?.orderTypes ?? [],
    channels: promo?.channels ?? [],
    outletIds: promo?.outletIds ?? [],
    daysOfWeek: promo?.daysOfWeek ?? [],
    timeStart: promo?.timeStart ?? '',
    timeEnd: promo?.timeEnd ?? '',
    startsOn: promo?.startsOn ?? '',
    endsOn: promo?.endsOn ?? '',
    who: promo?.tierIds.length ? 'tiers' : promo?.memberOnly ? 'members' : 'all',
    tierIds: promo?.tierIds ?? [],
    voucherOnly: promo?.voucherOnly ?? false,
  });
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [term, setTerm] = useState('');
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const percent = PERCENT.includes(f.kind);
  const item = ITEM.includes(f.kind);
  const value = percent ? parseInt(f.value || '0', 10) : digits(f.value);

  const body = {
    name: f.name.trim(),
    description: f.description.trim() || null,
    kind: f.kind,
    value: f.kind === 'buy_x_get_y' && !f.value ? 100 : value,
    maxDiscount: f.kind === 'order_percent' || f.kind === 'item_percent' ? (digits(f.maxDiscount) || null) : null,
    buyQty: f.kind === 'buy_x_get_y' ? parseInt(f.buyQty || '0', 10) : null,
    getQty: f.kind === 'buy_x_get_y' ? parseInt(f.getQty || '0', 10) : null,
    priority: parseInt(f.priority || '100', 10),
    stackable: f.stackable,
    productIds: item ? f.productIds : [],
    categoryIds: item ? f.categoryIds : [],
    minSubtotal: digits(f.minSubtotal) || null,
    orderTypes: f.orderTypes,
    channels: f.channels,
    outletIds: f.outletIds,
    daysOfWeek: f.daysOfWeek,
    timeStart: f.timeStart || null,
    timeEnd: f.timeEnd || null,
    startsOn: f.startsOn || null,
    endsOn: f.endsOn || null,
    memberOnly: f.who !== 'all',
    tierIds: f.who === 'tiers' ? f.tierIds : [],
    voucherOnly: f.voucherOnly,
  };
  const rule: PromoRule = { id: promo?.id ?? 'preview', ...body } as PromoRule;

  // a sample order of up to three targeted menus at today's prices, priced like the till would
  const preview = useMemo(() => {
    const list = (products.data ?? []).filter((p) => !item || (!f.productIds.length && !f.categoryIds.length) || f.productIds.includes(p.id) || (p.categoryId && f.categoryIds.includes(p.categoryId)));
    const picked = list.slice(0, f.kind === 'buy_x_get_y' ? 1 : 3);
    if (!picked.length || !body.value) return null;
    const qty = f.kind === 'buy_x_get_y' ? (body.buyQty ?? 1) + (body.getQty ?? 0) : 1;
    const lines = picked.map((p) => ({ productId: p.id, categoryId: p.categoryId, unitPrice: p.basePrice, qty, base: p.basePrice * qty }));
    const subtotal = lines.reduce((a, l) => a + l.base, 0);
    const out = applyPromotions(
      [{ ...rule, minSubtotal: null, daysOfWeek: [], timeStart: null, timeEnd: null, startsOn: null, endsOn: null, outletIds: [], channels: [], orderTypes: [], memberOnly: false, tierIds: [], voucherOnly: false }],
      { outletId: '', channel: 'pos', type: 'takeaway', clock: clockAt(new Date(), 'Asia/Jakarta'), member: null, voucherPromoId: null },
      lines,
    );
    return { text: picked.map((p) => `${qty}× ${p.name}`).join(', '), subtotal, discount: out.total };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [products.data, JSON.stringify(body)]);

  const save = useMutation({
    mutationFn: () => (promo ? api.patch<Promotion>(`/promotions/${promo.id}`, body) : api.post<Promotion>('/promotions', body)),
    onSuccess: (p) => {
      toast.success(promo ? 'Promo disimpan' : `Promo "${p.name}" dibuat`);
      refresh();
      onSaved(p.id);
      onClose();
    },
    onError: (e) => {
      if (e instanceof ApiError && e.details?.fields) setErrs(e.details.fields as Record<string, string>);
      else toast.error(errorText(e));
    },
  });
  const submit = () => {
    const e: Record<string, string> = {};
    if (!body.name) e.name = 'Isi nama promo';
    if (!body.value) e.value = 'Isi besar potongan';
    if (percent && body.value > 100) e.value = 'Persen maksimal 100';
    if (f.kind === 'buy_x_get_y' && (!body.buyQty || !body.getQty)) e.buyQty = 'Isi jumlah beli dan gratis';
    if (!!f.timeStart !== !!f.timeEnd) e.timeEnd = 'Isi jam mulai dan selesai';
    if (f.startsOn && f.endsOn && f.startsOn > f.endsOn) e.endsOn = 'Tanggal selesai sebelum tanggal mulai';
    if (f.who === 'tiers' && !f.tierIds.length) e.tierIds = 'Pilih tier';
    setErrs(e);
    if (!Object.keys(e).length) save.mutate();
  };
  const shown = (products.data ?? []).filter((p) => !term || p.name.toLowerCase().includes(term.toLowerCase()));
  const names = {
    products: new Map((products.data ?? []).map((p) => [p.id, p.name])),
    categories: new Map((categories.data ?? []).map((c) => [c.id, c.name])),
    outlets: new Map(outlets.map((o) => [o.id, o.name])),
    tiers: new Map(tiers.map((t) => [t.id, t.name])),
  };

  return (
    <Dialog
      open
      wide
      onOpenChange={(o) => !o && onClose()}
      title={promo ? `Ubah promo ${promo.name}` : 'Buat promo'}
      description="Kasir dan halaman QR menghitung promo yang sama. Server menghitung ulang setiap pesanan."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Batal
          </Button>
          <Button variant="primary" loading={save.isPending} onClick={submit}>
            {promo ? 'Simpan' : 'Buat promo'}
          </Button>
        </>
      }
    >
      <div className="grid gap-6">
        <section className="grid gap-4 sm:grid-cols-2">
          <Field label="Nama promo" htmlFor="pr-name" error={errs.name} hint="Tampil di layar kasir, struk, dan HP tamu">
            <Input id="pr-name" value={f.name} maxLength={60} placeholder="Happy hour kopi 20%" onChange={(e) => set('name', e.target.value)} />
          </Field>
          <Field label="Jenis" htmlFor="pr-kind">
            <Select id="pr-kind" value={f.kind} onChange={(e) => set('kind', e.target.value as PromoKind)}>
              {(Object.keys(PROMO_KIND_LABEL) as PromoKind[]).map((k) => (
                <option key={k} value={k}>
                  {PROMO_KIND_LABEL[k]}
                </option>
              ))}
            </Select>
          </Field>
          {f.kind === 'buy_x_get_y' ? (
            <div className="grid grid-cols-3 gap-3 sm:col-span-2">
              <Field label="Beli" htmlFor="pr-buy" error={errs.buyQty}>
                <Input id="pr-buy" inputMode="numeric" value={f.buyQty} onChange={(e) => set('buyQty', e.target.value.replace(/\D/g, '').slice(0, 2))} />
              </Field>
              <Field label="Gratis" htmlFor="pr-get">
                <Input id="pr-get" inputMode="numeric" value={f.getQty} onChange={(e) => set('getQty', e.target.value.replace(/\D/g, '').slice(0, 2))} />
              </Field>
              <Field label="Potongan yang gratis (%)" htmlFor="pr-val" error={errs.value} hint="100 = gratis penuh">
                <Input id="pr-val" inputMode="numeric" value={f.value || '100'} onChange={(e) => set('value', e.target.value.replace(/\D/g, '').slice(0, 3))} />
              </Field>
            </div>
          ) : (
            <>
              <Field label={percent ? 'Potongan (%)' : f.kind === 'item_amount' ? 'Potongan per item' : 'Potongan'} htmlFor="pr-val" error={errs.value}>
                <Input
                  id="pr-val"
                  inputMode="numeric"
                  className="tabular-nums"
                  value={percent ? f.value : moneyInput(f.value)}
                  onChange={(e) => set('value', percent ? e.target.value.replace(/\D/g, '').slice(0, 3) : e.target.value)}
                />
              </Field>
              {percent && (
                <Field label="Maksimal potongan (opsional)" htmlFor="pr-max">
                  <Input id="pr-max" inputMode="numeric" className="tabular-nums" value={moneyInput(f.maxDiscount)} onChange={(e) => set('maxDiscount', e.target.value)} />
                </Field>
              )}
            </>
          )}
        </section>

        {item && (
          <section className="grid gap-3">
            <h3 className="text-sm font-bold">Berlaku untuk menu</h3>
            <p className="-mt-2 text-sm text-muted">Kosongkan keduanya untuk semua menu.</p>
            <Toggle label="Kategori" items={(categories.data ?? []).map((c) => [c.id, c.name])} value={f.categoryIds} onChange={(v) => set('categoryIds', v)} />
            <div className="rounded-md border border-border">
              <div className="relative border-b border-border">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
                <input className="h-10 w-full bg-transparent pl-9 pr-3 text-sm focus:outline-none" placeholder="Cari menu…" aria-label="Cari menu" value={term} onChange={(e) => setTerm(e.target.value)} />
              </div>
              <ul className="max-h-48 overflow-y-auto">
                {shown.map((p) => (
                  <li key={p.id}>
                    <label className="flex cursor-pointer items-center gap-3 px-3 py-1.5 text-sm hover:bg-surface-2">
                      <input
                        type="checkbox"
                        className="h-4 w-4 accent-[var(--primary)]"
                        checked={f.productIds.includes(p.id)}
                        onChange={(e) => set('productIds', e.target.checked ? [...f.productIds, p.id] : f.productIds.filter((x) => x !== p.id))}
                      />
                      <span className="flex-1">{p.name}</span>
                      <span className="tabular-nums text-muted">{rp(p.basePrice)}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </div>
            {f.productIds.length > 0 && <p className="text-xs text-muted">{f.productIds.length} menu dipilih</p>}
          </section>
        )}

        <section className="grid gap-4">
          <h3 className="text-sm font-bold">Kapan & di mana</h3>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Mulai tanggal" htmlFor="pr-from">
              <Input id="pr-from" type="date" value={f.startsOn} onChange={(e) => set('startsOn', e.target.value)} />
            </Field>
            <Field label="Sampai tanggal" htmlFor="pr-to" error={errs.endsOn}>
              <Input id="pr-to" type="date" value={f.endsOn} onChange={(e) => set('endsOn', e.target.value)} />
            </Field>
            <Field label="Jam mulai" htmlFor="pr-ts" hint="Kosongkan untuk sepanjang hari">
              <Input id="pr-ts" type="time" value={f.timeStart} onChange={(e) => set('timeStart', e.target.value)} />
            </Field>
            <Field label="Jam selesai" htmlFor="pr-te" error={errs.timeEnd} hint="Boleh lewat tengah malam (22:00–02:00)">
              <Input id="pr-te" type="time" value={f.timeEnd} onChange={(e) => set('timeEnd', e.target.value)} />
            </Field>
          </div>
          <div className="grid gap-1.5">
            <span className="text-sm font-semibold">Hari</span>
            <Toggle label="Hari" items={[1, 2, 3, 4, 5, 6, 0].map((d) => [d, DAY_SHORT[d]!] as [number, string])} value={f.daysOfWeek} onChange={(v) => set('daysOfWeek', v)} />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <span className="text-sm font-semibold">Jenis pesanan</span>
              <Toggle label="Jenis pesanan" items={TYPES} value={f.orderTypes} onChange={(v) => set('orderTypes', v)} />
            </div>
            <div className="grid gap-1.5">
              <span className="text-sm font-semibold">Kanal</span>
              <Toggle
                label="Kanal"
                items={[
                  ['pos', 'Kasir'],
                  ['self_order', 'Pesan via QR'],
                ]}
                value={f.channels}
                onChange={(v) => set('channels', v)}
              />
            </div>
          </div>
          {outlets.length > 1 && (
            <div className="grid gap-1.5">
              <span className="text-sm font-semibold">Outlet</span>
              <Toggle label="Outlet" items={outlets.map((o) => [o.id, o.name])} value={f.outletIds} onChange={(v) => set('outletIds', v)} />
              {f.outletIds.length > 0 && f.channels.includes('self_order') && <p className="text-xs text-warning-text">Promo per outlet hanya berlaku di kasir; halaman QR tidak tahu outlet mana yang dipilih tamu.</p>}
            </div>
          )}
          <p className="-mt-2 text-xs text-muted">Pilihan kosong berarti semua.</p>
          <Field label="Minimal belanja (opsional)" htmlFor="pr-min" hint="Dihitung setelah diskon item">
            <Input id="pr-min" inputMode="numeric" className="tabular-nums sm:w-60" value={moneyInput(f.minSubtotal)} onChange={(e) => set('minSubtotal', e.target.value)} />
          </Field>
        </section>

        <section className="grid gap-3">
          <h3 className="text-sm font-bold">Untuk siapa</h3>
          <div role="radiogroup" aria-label="Untuk siapa" className="flex flex-wrap gap-1.5">
            {(
              [
                ['all', 'Semua pelanggan'],
                ['members', 'Khusus member'],
                ['tiers', 'Tier tertentu'],
              ] as const
            ).map(([k, l]) => (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={f.who === k}
                onClick={() => set('who', k)}
                className={cn('h-9 rounded-md border px-3 text-sm font-semibold', f.who === k ? 'border-shell bg-shell text-shell-text' : 'border-border bg-raised text-muted hover:text-text')}
              >
                {l}
              </button>
            ))}
          </div>
          {f.who === 'tiers' && <Toggle label="Tier" items={tiers.map((t) => [t.id, t.name])} value={f.tierIds} onChange={(v) => set('tierIds', v)} />}
          {errs.tierIds && <p className="text-sm text-danger-text">{errs.tierIds}</p>}
          {f.who !== 'all' && <p className="text-xs text-muted">Promo member hanya berlaku di kasir: nomor HP di halaman QR tidak bisa diverifikasi tanpa OTP.</p>}
          <label className="flex items-start gap-3 rounded-md border border-border bg-raised p-3 text-sm">
            <input type="checkbox" className="mt-0.5 h-5 w-5 accent-[var(--primary)]" checked={f.voucherOnly} onChange={(e) => set('voucherOnly', e.target.checked)} />
            <span>
              <b>Hanya dengan kode voucher.</b> Promo tidak jalan otomatis; buat kodenya di tab Kode voucher.
            </span>
          </label>
        </section>

        <section className="grid gap-4 sm:grid-cols-2">
          <label className="flex items-start gap-3 rounded-md border border-border bg-raised p-3 text-sm">
            <input type="checkbox" className="mt-0.5 h-5 w-5 accent-[var(--primary)]" checked={f.stackable} onChange={(e) => set('stackable', e.target.checked)} />
            <span>
              <b>Boleh digabung</b> dengan promo lain. Jika tidak, promo ini hanya dipakai bila potongannya lebih besar dari gabungan promo lain.
            </span>
          </label>
          <Field label="Urutan hitung" htmlFor="pr-prio" hint="Angka kecil dihitung lebih dulu (0–1000)">
            <Input id="pr-prio" inputMode="numeric" value={f.priority} onChange={(e) => set('priority', e.target.value.replace(/\D/g, '').slice(0, 4))} />
          </Field>
        </section>

        <section className="rounded-md border border-border bg-surface-2 p-3 text-sm" aria-live="polite">
          <p className="font-semibold">Ringkasan</p>
          <p className="text-muted">{promoConditions(rule, names).join(' · ') || 'Semua menu, setiap saat, semua pelanggan'}</p>
          {preview && (
            <p className="mt-1">
              Contoh: {preview.text} ({rp(preview.subtotal)}) → potongan <b className="tabular-nums">{rp(preview.discount)}</b>
              {f.minSubtotal && digits(f.minSubtotal) > preview.subtotal ? ' (jika minimal belanja terpenuhi)' : ''}
            </p>
          )}
        </section>
      </div>
    </Dialog>
  );
}
