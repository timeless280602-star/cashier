'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { normalizePhone } from '@tenant-os/domain';
import { useState } from 'react';
import { toast } from 'sonner';
import { api, ApiError } from '@/lib/api';
import type { CustomerDetail, SegmentRules } from '@/lib/customers';
import { useMe } from '@/lib/hooks';
import { errorText } from '@/components/money/common';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';

/** Everything that shows members, points or promotions, refreshed after a change. */
export function useCustomerRefresh() {
  const qc = useQueryClient();
  return () => {
    for (const k of ['customers', 'customer', 'segments', 'loyalty', 'promotions', 'promotion', 'vouchers', 'reviews', 'review-summary']) qc.invalidateQueries({ queryKey: [k] });
  };
}

const fieldErrors = (e: unknown) => (e instanceof ApiError && e.details?.fields ? (e.details.fields as Record<string, string>) : null);

export function CustomerDialog({ customer, onClose, onSaved }: { customer?: CustomerDetail; onClose: () => void; onSaved: (id: string) => void }) {
  const me = useMe();
  const refresh = useCustomerRefresh();
  const outlets = me.data?.tenant?.outlets ?? [];
  const [f, setF] = useState({
    name: customer?.name ?? '',
    phone: customer?.phone ?? '',
    email: customer?.email ?? '',
    birthDate: customer?.birthDate ?? '',
    note: customer?.note ?? '',
    homeOutletId: customer?.homeOutlet?.id ?? '',
    marketingOptIn: customer ? !!customer.consent.marketing?.granted : false,
    consent: !!customer,
    referralCode: '',
  });
  const [errs, setErrs] = useState<Record<string, string>>({});
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: f.name.trim(),
        phone: f.phone,
        email: f.email.trim() || null,
        birthDate: f.birthDate || null,
        note: f.note.trim() || null,
        homeOutletId: f.homeOutletId || null,
        marketingOptIn: f.marketingOptIn,
      };
      return customer
        ? api.patch<{ id: string }>(`/customers/${customer.id}`, body)
        : api.post<{ id: string }>('/customers', { ...body, consentMembership: true, referralCode: f.referralCode.trim() || null });
    },
    onSuccess: (r) => {
      toast.success(customer ? 'Data member disimpan' : `${f.name} terdaftar sebagai member`);
      refresh();
      onSaved(r.id);
      onClose();
    },
    onError: (e) => {
      const fe = fieldErrors(e);
      if (fe) setErrs(fe);
      else toast.error(errorText(e));
    },
  });
  const submit = () => {
    const e: Record<string, string> = {};
    if (!f.name.trim()) e.name = 'Isi nama';
    if (!normalizePhone(f.phone)) e.phone = 'Nomor HP Indonesia tidak valid';
    if (!customer && !f.consent) e.consentMembership = 'Pelanggan harus setuju datanya disimpan';
    setErrs(e);
    if (!Object.keys(e).length) save.mutate();
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={customer ? `Ubah ${customer.name}` : 'Tambah member'}
      description={customer ? 'Perubahan persetujuan promo tercatat dengan waktu dan siapa yang mengubah.' : 'Daftarkan hanya dengan persetujuan pelanggan (UU PDP).'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Batal
          </Button>
          <Button variant="primary" loading={save.isPending} onClick={submit}>
            {customer ? 'Simpan' : 'Daftarkan'}
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Nama" htmlFor="c-name" error={errs.name}>
          <Input id="c-name" value={f.name} maxLength={80} onChange={(e) => set('name', e.target.value)} />
        </Field>
        <Field label="Nomor HP" htmlFor="c-phone" error={errs.phone}>
          <Input id="c-phone" inputMode="tel" value={f.phone} maxLength={20} placeholder="0812-3456-7890" onChange={(e) => set('phone', e.target.value)} />
        </Field>
        <Field label="Email (opsional)" htmlFor="c-email" error={errs.email}>
          <Input id="c-email" type="email" value={f.email} maxLength={120} onChange={(e) => set('email', e.target.value)} />
        </Field>
        <Field label="Tanggal lahir (opsional)" htmlFor="c-bd" error={errs.birthDate} hint="Untuk segmen ulang tahun">
          <Input id="c-bd" type="date" value={f.birthDate} onChange={(e) => set('birthDate', e.target.value)} />
        </Field>
        {outlets.length > 1 && (
          <Field label="Outlet langganan" htmlFor="c-outlet">
            <Select id="c-outlet" value={f.homeOutletId} onChange={(e) => set('homeOutletId', e.target.value)}>
              <option value="">—</option>
              {outlets.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {!customer && (
          <Field label="Kode referral teman (opsional)" htmlFor="c-ref" error={errs.referralCode}>
            <Input id="c-ref" value={f.referralCode} maxLength={6} placeholder="6 huruf" onChange={(e) => set('referralCode', e.target.value.toUpperCase())} />
          </Field>
        )}
        <div className="sm:col-span-2">
          <Field label="Catatan (opsional)" htmlFor="c-note" error={errs.note}>
            <Input id="c-note" value={f.note} maxLength={300} placeholder="Mis. alergi kacang, suka less sugar" onChange={(e) => set('note', e.target.value)} />
          </Field>
        </div>
      </div>
      <div className="mt-4 grid gap-2">
        {!customer && (
          <label className="flex items-start gap-3 rounded-md border border-border bg-raised p-3 text-sm">
            <input type="checkbox" className="mt-0.5 h-5 w-5 accent-[var(--primary)]" checked={f.consent} onChange={(e) => set('consent', e.target.checked)} />
            <span>
              <b>Pelanggan setuju</b> nama dan nomor HP-nya disimpan untuk program member dan poin.
              {errs.consentMembership && <span className="mt-1 block font-semibold text-danger-text">{errs.consentMembership}</span>}
            </span>
          </label>
        )}
        <label className="flex items-start gap-3 rounded-md border border-border bg-raised p-3 text-sm">
          <input type="checkbox" className="mt-0.5 h-5 w-5 accent-[var(--primary)]" checked={f.marketingOptIn} onChange={(e) => set('marketingOptIn', e.target.checked)} />
          <span>Boleh dikirimi info promo. Bisa dicabut kapan saja; setiap perubahan tercatat.</span>
        </label>
      </div>
    </Dialog>
  );
}

export function PointsDialog({ customer, onClose }: { customer: CustomerDetail; onClose: () => void }) {
  const refresh = useCustomerRefresh();
  const [sign, setSign] = useState<1 | -1>(1);
  const [points, setPoints] = useState('');
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');
  const n = parseInt(points || '0', 10) * sign;
  const save = useMutation({
    mutationFn: () => api.post<{ balance: number }>(`/customers/${customer.id}/points`, { points: n, note: note.trim() }),
    onSuccess: (r) => {
      toast.success(`Saldo poin ${customer.name} sekarang ${r.balance}`);
      refresh();
      onClose();
    },
    onError: (e) => setErr(errorText(e)),
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Koreksi poin"
      description="Untuk saldo awal dari kartu lama atau koreksi. Tercatat di buku poin dan audit log dengan alasan; tidak bisa dihapus."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Batal
          </Button>
          <Button
            variant="primary"
            loading={save.isPending}
            onClick={() => {
              if (!n) return setErr('Isi jumlah poin');
              if (note.trim().length < 3) return setErr('Tulis alasan koreksi');
              if (customer.points + n < 0) return setErr(`Saldo hanya ${customer.points} poin`);
              setErr('');
              save.mutate();
            }}
          >
            Simpan koreksi
          </Button>
        </>
      }
    >
      <div className="grid gap-4">
        <div className="flex items-end gap-3">
          <div role="radiogroup" aria-label="Tambah atau kurangi" className="inline-flex rounded-md border border-border bg-raised p-0.5">
            {([1, -1] as const).map((s) => (
              <button key={s} role="radio" aria-checked={sign === s} onClick={() => setSign(s)} className={`h-10 rounded-[5px] px-4 text-sm font-semibold ${sign === s ? 'bg-shell text-shell-text' : 'text-muted'}`}>
                {s === 1 ? 'Tambah' : 'Kurangi'}
              </button>
            ))}
          </div>
          <Field label="Poin" htmlFor="p-n">
            <Input id="p-n" inputMode="numeric" className="w-32 tabular-nums" value={points} onChange={(e) => setPoints(e.target.value.replace(/\D/g, '').slice(0, 7))} />
          </Field>
        </div>
        <Field label="Alasan" htmlFor="p-note">
          <Input id="p-note" value={note} maxLength={200} placeholder="Mis. saldo awal dari kartu stempel" onChange={(e) => setNote(e.target.value)} />
        </Field>
        <p className="text-sm text-muted">
          Saldo sekarang <b className="tabular-nums text-text">{customer.points}</b> → <b className="tabular-nums text-text">{Math.max(0, customer.points + n)}</b> poin
        </p>
        {err && (
          <p className="text-sm font-semibold text-danger-text" role="alert">
            {err}
          </p>
        )}
      </div>
    </Dialog>
  );
}

export function EraseDialog({ customer, onClose }: { customer: CustomerDetail; onClose: () => void }) {
  const refresh = useCustomerRefresh();
  const [reason, setReason] = useState('');
  const [typed, setTyped] = useState('');
  const erase = useMutation({
    mutationFn: () => api.post(`/customers/${customer.id}/erase`, { reason: reason.trim() }),
    onSuccess: () => {
      toast.success('Data pribadi pelanggan dihapus');
      refresh();
      onClose();
    },
    onError: (e) => toast.error(errorText(e)),
  });
  const ok = reason.trim().length >= 3 && typed.trim().toLowerCase() === 'hapus';
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Hapus data ${customer.name}?`}
      description="Hak hapus data (UU PDP). Nama, nomor HP, email, tanggal lahir, catatan, dan komentar ulasan dihapus permanen. Angka penjualan tetap ada tanpa nama; sisa poin hangus. Tidak bisa dibatalkan."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Batal
          </Button>
          <Button variant="danger" disabled={!ok} loading={erase.isPending} onClick={() => erase.mutate()}>
            Hapus permanen
          </Button>
        </>
      }
    >
      <div className="grid gap-4">
        <Field label="Alasan" htmlFor="e-reason" hint="Tercatat di audit log">
          <Input id="e-reason" value={reason} maxLength={200} placeholder="Mis. permintaan pelanggan via WhatsApp" onChange={(e) => setReason(e.target.value)} />
        </Field>
        <Field label='Ketik "hapus" untuk konfirmasi' htmlFor="e-typed">
          <Input id="e-typed" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
        </Field>
      </div>
    </Dialog>
  );
}

export function SegmentDialog({ rules, onClose, onSaved }: { rules: SegmentRules; onClose: () => void; onSaved: (id: string) => void }) {
  const refresh = useCustomerRefresh();
  const [name, setName] = useState('');
  const save = useMutation({
    mutationFn: () => api.post<{ id: string }>('/customers/segments', { name: name.trim(), rules }),
    onSuccess: (s) => {
      toast.success(`Segmen "${name.trim()}" disimpan`);
      refresh();
      onSaved(s.id);
      onClose();
    },
    onError: (e) => toast.error(errorText(e)),
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Simpan sebagai segmen"
      description="Segmen dihitung ulang setiap dibuka: member baru yang cocok ikut masuk."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Batal
          </Button>
          <Button variant="primary" disabled={!name.trim()} loading={save.isPending} onClick={() => save.mutate()}>
            Simpan segmen
          </Button>
        </>
      }
    >
      <Field label="Nama segmen" htmlFor="s-name">
        <Input id="s-name" value={name} maxLength={60} placeholder="Mis. Pelanggan setia yang lama tidak datang" onChange={(e) => setName(e.target.value)} />
      </Field>
    </Dialog>
  );
}
