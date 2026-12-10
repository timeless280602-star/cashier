'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Store } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { api, qs, type Outlet, type Page } from '@/lib/api';
import { can, useFormErrors, useMe } from '@/lib/hooks';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';
import { SalesSettingsDialog } from '@/components/sales-settings-dialog';
import { Badge, Card, EmptyState, ErrorState, PageHeader, Pagination, TableSkeleton } from '@/components/ui/misc';

const TIMEZONES = ['Asia/Jakarta', 'Asia/Makassar', 'Asia/Jayapura'];
type Form = { name: string; code: string; address: string; phone: string; timezone: string };
const empty: Form = { name: '', code: '', address: '', phone: '', timezone: 'Asia/Jakarta' };

export default function OutletsPage() {
  const me = useMe();
  const qc = useQueryClient();
  const manage = can(me.data, 'outlet.manage');
  const salesSettings = can(me.data, 'sales.settings');
  const [pricing, setPricing] = useState<Outlet | null>(null);
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('active');
  const list = useQuery({
    queryKey: ['outlets', page, q, status],
    queryFn: () => api.get<Page<Outlet>>(`/outlets${qs({ page, q, status, pageSize: 20 })}`),
    placeholderData: (p) => p,
  });
  const [editing, setEditing] = useState<Outlet | 'new' | null>(null);
  const [form, setForm] = useState<Form>(empty);
  const [confirm, setConfirm] = useState<Outlet | null>(null);
  const errs = useFormErrors();

  const save = useMutation({
    mutationFn: () => {
      const body = { ...form, address: form.address || undefined, phone: form.phone || undefined };
      return editing === 'new' ? api.post('/outlets', body) : api.patch(`/outlets/${(editing as Outlet).id}`, body);
    },
    onSuccess: () => {
      toast.success(editing === 'new' ? 'Outlet dibuat' : 'Outlet diperbarui');
      setEditing(null);
      qc.invalidateQueries({ queryKey: ['outlets'] });
      qc.invalidateQueries({ queryKey: ['me'] });
      qc.invalidateQueries({ queryKey: ['tenant'] });
    },
    onError: errs.handle,
  });
  const toggle = useMutation({
    mutationFn: (o: Outlet) => api.post(`/outlets/${o.id}/${o.status === 'active' ? 'archive' : 'restore'}`),
    onSuccess: (_d, o) => {
      toast.success(o.status === 'active' ? 'Outlet diarsipkan' : 'Outlet dipulihkan');
      setConfirm(null);
      qc.invalidateQueries({ queryKey: ['outlets'] });
      qc.invalidateQueries({ queryKey: ['me'] });
      qc.invalidateQueries({ queryKey: ['tenant'] });
    },
    onError: (e) => toast.error(e.message),
  });

  const open = (o: Outlet | 'new') => {
    errs.clear();
    setForm(o === 'new' ? empty : { name: o.name, code: o.code, address: o.address ?? '', phone: o.phone ?? '', timezone: o.timezone });
    setEditing(o);
  };
  const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm({ ...form, [k]: e.target.value });

  return (
    <>
      <PageHeader
        title="Outlet"
        description="Lokasi penjualan. Setiap staf dan perangkat ditugaskan ke outlet."
        actions={manage && <Button variant="primary" onClick={() => open('new')}><Plus className="h-4 w-4" /> Tambah outlet</Button>}
      />
      <Card>
        <div className="flex flex-wrap gap-3 border-b border-border p-4">
          <Input placeholder="Cari nama atau kode" className="max-w-xs" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} aria-label="Cari outlet" />
          <Select className="w-44" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} aria-label="Filter status">
            <option value="active">Aktif</option>
            <option value="archived">Diarsipkan</option>
            <option value="all">Semua</option>
          </Select>
        </div>
        {list.isLoading ? (
          <TableSkeleton cols={4} />
        ) : list.error ? (
          <ErrorState message={list.error.message} onRetry={() => list.refetch()} />
        ) : !list.data?.items.length ? (
          <EmptyState icon={<Store className="h-8 w-8" />} title={q ? 'Tidak ada outlet yang cocok' : 'Belum ada outlet'} body={q ? undefined : 'Buat outlet untuk mulai menugaskan staf dan perangkat.'} action={manage && !q && <Button variant="primary" onClick={() => open('new')}>Tambah outlet</Button>} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-muted">
                  <th className="px-4 py-3 font-semibold">Outlet</th>
                  <th className="px-4 py-3 font-semibold">Kode</th>
                  <th className="px-4 py-3 text-right font-semibold">Staf</th>
                  <th className="px-4 py-3 text-right font-semibold">Perangkat</th>
                  <th className="px-4 py-3 font-semibold">Status</th>
                  <th className="px-4 py-3" />
                </tr>
              </thead>
              <tbody className="divide-y divide-border border-t border-border">
                {list.data.items.map((o) => (
                  <tr key={o.id}>
                    <td className="px-4 py-3">
                      <p className="font-semibold">{o.name}</p>
                      <p className="text-xs text-muted">{[o.address, o.timezone].filter(Boolean).join(' · ')}</p>
                    </td>
                    <td className="px-4 py-3 font-mono text-xs">{o.code}</td>
                    <td className="px-4 py-3 text-right tabular-nums">{o.memberCount}</td>
                    <td className="px-4 py-3 text-right tabular-nums">{o.deviceCount}</td>
                    <td className="px-4 py-3"><Badge tone={o.status === 'active' ? 'success' : 'neutral'}>{o.status === 'active' ? 'Aktif' : 'Diarsipkan'}</Badge></td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      {salesSettings && o.status === 'active' && <Button size="sm" variant="ghost" onClick={() => setPricing(o)}>Pajak &amp; service</Button>}
                      {manage && (
                        <>
                          <Button size="sm" variant="ghost" onClick={() => open(o)}>Ubah</Button>
                          <Button size="sm" variant={o.status === 'active' ? 'danger' : 'secondary'} onClick={() => setConfirm(o)}>
                            {o.status === 'active' ? 'Arsipkan' : 'Pulihkan'}
                          </Button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {list.data && <Pagination page={page} pageSize={list.data.pageSize} total={list.data.total} onPage={setPage} />}
      </Card>

      <Dialog
        open={editing !== null}
        onOpenChange={(o) => !o && setEditing(null)}
        title={editing === 'new' ? 'Tambah outlet' : 'Ubah outlet'}
        footer={<><Button variant="ghost" onClick={() => setEditing(null)}>Batal</Button><Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>Simpan</Button></>}
      >
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <Field label="Nama outlet" htmlFor="o-name" error={errs.fields.name}><Input id="o-name" value={form.name} onChange={set('name')} /></Field>
          <Field label="Kode" htmlFor="o-code" error={errs.fields.code} hint="2-8 huruf/angka, dipakai di nomor pesanan. Contoh: KMG">
            <Input id="o-code" value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })} maxLength={8} />
          </Field>
          <Field label="Alamat" htmlFor="o-addr" error={errs.fields.address}><Input id="o-addr" value={form.address} onChange={set('address')} /></Field>
          <Field label="Telepon" htmlFor="o-phone" error={errs.fields.phone}><Input id="o-phone" inputMode="tel" value={form.phone} onChange={set('phone')} /></Field>
          <Field label="Zona waktu" htmlFor="o-tz" error={errs.fields.timezone}>
            <Select id="o-tz" value={form.timezone} onChange={set('timezone')}>{TIMEZONES.map((t) => <option key={t}>{t}</option>)}</Select>
          </Field>
          <button type="submit" className="hidden" />
        </form>
      </Dialog>
      {pricing && <SalesSettingsDialog outlet={pricing} onClose={() => setPricing(null)} />}
      <ConfirmDialog
        open={!!confirm}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={confirm?.status === 'active' ? `Arsipkan ${confirm?.name}?` : `Pulihkan ${confirm?.name}?`}
        body={confirm?.status === 'active' ? 'Perangkat di outlet ini akan langsung dicabut dan harus diaktifkan ulang jika outlet dipulihkan.' : 'Outlet akan aktif kembali dan dihitung dalam batas paket.'}
        confirmLabel={confirm?.status === 'active' ? 'Arsipkan' : 'Pulihkan'}
        danger={confirm?.status === 'active'}
        loading={toggle.isPending}
        onConfirm={() => confirm && toggle.mutate(confirm)}
      />
    </>
  );
}
