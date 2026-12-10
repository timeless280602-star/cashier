'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MonitorSmartphone, Plus } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { api, type Device } from '@/lib/api';
import { useFormErrors, useMe } from '@/lib/hooks';
import { formatDateTime } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';
import { Badge, Card, EmptyState, ErrorState, PageHeader, TableSkeleton } from '@/components/ui/misc';

export default function DevicesPage() {
  const me = useMe();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['devices'], queryFn: () => api.get<Device[]>('/devices') });
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState<{ name: string; code: string; expiry: string } | null>(null);
  const [revoke, setRevoke] = useState<Device | null>(null);
  const errs = useFormErrors();
  const outlets = me.data?.tenant?.outlets ?? [];
  const [form, setForm] = useState({ name: '', type: 'pos', outletId: '' });
  const create = useMutation({
    mutationFn: () => api.post<{ name: string; activationCode: string; activationExpiry: string }>('/devices', { ...form, outletId: form.outletId || outlets[0]?.id }),
    onSuccess: (d) => { setOpen(false); setCode({ name: d.name, code: d.activationCode, expiry: d.activationExpiry }); qc.invalidateQueries({ queryKey: ['devices'] }); },
    onError: errs.handle,
  });
  const rev = useMutation({
    mutationFn: (id: string) => api.post(`/devices/${id}/revoke`),
    onSuccess: () => { toast.success('Perangkat dicabut'); setRevoke(null); qc.invalidateQueries({ queryKey: ['devices'] }); },
    onError: (e) => toast.error(e.message),
  });

  return (
    <>
      <PageHeader title="Perangkat" description="Tablet kasir dan layar dapur. Perangkat didaftarkan sekali, lalu staf masuk dengan PIN." actions={<Button variant="primary" onClick={() => { errs.clear(); setForm({ name: '', type: 'pos', outletId: outlets[0]?.id ?? '' }); setOpen(true); }} disabled={!outlets.length}><Plus className="h-4 w-4" /> Daftarkan perangkat</Button>} />
      <Card>
        {list.isLoading ? <TableSkeleton /> : list.error ? <ErrorState message={list.error.message} onRetry={() => list.refetch()} /> : !list.data?.length ? (
          <EmptyState icon={<MonitorSmartphone className="h-8 w-8" />} title="Belum ada perangkat" body="Daftarkan tablet kasir, lalu buka /pos di tablet itu dan masukkan kode aktivasi." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-muted"><th className="px-4 py-3 font-semibold">Perangkat</th><th className="px-4 py-3 font-semibold">Outlet</th><th className="px-4 py-3 font-semibold">Status</th><th className="px-4 py-3 font-semibold">Terakhir aktif</th><th className="px-4 py-3" /></tr></thead>
              <tbody className="divide-y divide-border border-t border-border">
                {list.data.map((d) => (
                  <tr key={d.id}>
                    <td className="px-4 py-3"><p className="font-semibold">{d.name}</p><p className="text-xs text-muted">{d.type === 'pos' ? 'POS kasir' : 'KDS dapur/bar'}</p></td>
                    <td className="px-4 py-3">{d.outlet.name}</td>
                    <td className="px-4 py-3">{d.status === 'active' ? <Badge tone="success">Aktif</Badge> : <Badge tone="warning">Menunggu aktivasi</Badge>}</td>
                    <td className="px-4 py-3 text-xs text-muted">{d.lastSeenAt ? formatDateTime(d.lastSeenAt) : d.activationExpiry ? `Kode berlaku sampai ${formatDateTime(d.activationExpiry)}` : '-'}</td>
                    <td className="px-4 py-3 text-right"><Button size="sm" variant="danger" onClick={() => setRevoke(d)}>Cabut</Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <Dialog open={open} onOpenChange={setOpen} title="Daftarkan perangkat" footer={<><Button variant="ghost" onClick={() => setOpen(false)}>Batal</Button><Button variant="primary" loading={create.isPending} onClick={() => create.mutate()}>Buat kode aktivasi</Button></>}>
        <div className="space-y-4">
          <Field label="Nama perangkat" htmlFor="d-name" error={errs.fields.name}><Input id="d-name" placeholder="Kasir depan" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Jenis" htmlFor="d-type"><Select id="d-type" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}><option value="pos">POS kasir</option><option value="kds">KDS dapur/bar</option></Select></Field>
          <Field label="Outlet" htmlFor="d-outlet" error={errs.fields.outletId}><Select id="d-outlet" value={form.outletId} onChange={(e) => setForm({ ...form, outletId: e.target.value })}>{outlets.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</Select></Field>
        </div>
      </Dialog>
      <Dialog open={!!code} onOpenChange={(o) => !o && setCode(null)} title={`Kode aktivasi ${code?.name ?? ''}`} description="Buka /pos di perangkat tersebut dan masukkan kode ini. Kode hanya ditampilkan sekali dan berlaku 24 jam.">
        <p className="rounded-xl border border-border bg-bg py-6 text-center font-mono text-4xl font-bold tracking-[0.3em]">{code?.code}</p>
      </Dialog>
      <ConfirmDialog open={!!revoke} onOpenChange={(o) => !o && setRevoke(null)} title={`Cabut ${revoke?.name}?`} body="Semua sesi di perangkat ini langsung berakhir. Perangkat harus didaftarkan ulang untuk dipakai lagi." confirmLabel="Cabut perangkat" danger loading={rev.isPending} onConfirm={() => revoke && rev.mutate(revoke.id)} />
    </>
  );
}
