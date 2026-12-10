'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { api, qs, type Page } from '@/lib/api';
import { useMe } from '@/lib/hooks';
import { formatDateTime } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Input, Select } from '@/components/ui/input';
import { Badge, Card, ErrorState, PageHeader, Pagination, Skeleton, TableSkeleton } from '@/components/ui/misc';

interface Plan { id: string; code: string; name: string; maxOutlets: number }
interface TenantRow {
  id: string; name: string; slug: string; status: 'active' | 'suspended'; createdAt: string;
  plan: { id: string; code: string; name: string }; owner: { name: string; email: string } | null;
  usage: { outlets: number; members: number; devices: number };
}

export default function PlatformPage() {
  const me = useMe();
  const router = useRouter();
  const qc = useQueryClient();
  useEffect(() => { if (me.data && !me.data.user.isPlatformAdmin) router.replace('/app'); }, [me.data, router]);
  const enabled = !!me.data?.user.isPlatformAdmin;
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const overview = useQuery({ queryKey: ['platform', 'overview'], queryFn: () => api.get<Record<string, number>>('/platform/overview'), enabled });
  const plans = useQuery({ queryKey: ['platform', 'plans'], queryFn: () => api.get<Plan[]>('/platform/plans'), enabled });
  const list = useQuery({ queryKey: ['platform', 'tenants', page, q, status], queryFn: () => api.get<Page<TenantRow>>(`/platform/tenants${qs({ page, q, status })}`), enabled, placeholderData: (p) => p });
  const [confirm, setConfirm] = useState<TenantRow | null>(null);
  const update = useMutation({
    mutationFn: ({ id, body }: { id: string; body: object }) => api.patch(`/platform/tenants/${id}`, body),
    onSuccess: () => { toast.success('Tenant diperbarui'); setConfirm(null); qc.invalidateQueries({ queryKey: ['platform'] }); },
    onError: (e) => toast.error(e.message),
  });

  return (
    <>
      <PageHeader title="Platform admin" description="Tenant, paket, dan status layanan. Data transaksi tenant tidak ditampilkan di sini." />
      <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-6">
        {[['tenants', 'Tenant'], ['active', 'Aktif'], ['suspended', 'Nonaktif'], ['users', 'Pengguna'], ['outlets', 'Outlet'], ['devices', 'Perangkat']].map(([k, l]) => (
          <Card key={k} className="p-4"><p className="text-xs text-muted">{l}</p>{overview.data ? <p className="text-2xl font-bold tabular-nums">{overview.data[k!]}</p> : <Skeleton className="mt-1 h-7 w-12" />}</Card>
        ))}
      </div>
      <Card>
        <div className="flex flex-wrap gap-3 border-b border-border p-4">
          <Input placeholder="Cari nama atau slug" className="max-w-xs" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} aria-label="Cari tenant" />
          <Select className="w-40" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} aria-label="Filter status"><option value="">Semua status</option><option value="active">Aktif</option><option value="suspended">Nonaktif</option></Select>
        </div>
        {list.isLoading ? <TableSkeleton cols={5} /> : list.error ? <ErrorState message={list.error.message} onRetry={() => list.refetch()} /> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-muted"><th className="px-4 py-3 font-semibold">Tenant</th><th className="px-4 py-3 font-semibold">Owner</th><th className="px-4 py-3 font-semibold">Paket</th><th className="px-4 py-3 text-right font-semibold">Outlet / staf / perangkat</th><th className="px-4 py-3 font-semibold">Status</th><th className="px-4 py-3" /></tr></thead>
              <tbody className="divide-y divide-border border-t border-border">
                {list.data?.items.map((t) => (
                  <tr key={t.id}>
                    <td className="px-4 py-3"><p className="font-semibold">{t.name}</p><p className="text-xs text-muted">{t.slug} · sejak {formatDateTime(t.createdAt)}</p></td>
                    <td className="px-4 py-3 text-xs">{t.owner ? <>{t.owner.name}<br /><span className="text-muted">{t.owner.email}</span></> : '-'}</td>
                    <td className="px-4 py-3">
                      <Select aria-label={`Paket ${t.name}`} className="h-9 w-36 text-sm" value={t.plan.id} onChange={(e) => update.mutate({ id: t.id, body: { planId: e.target.value } })}>
                        {plans.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                      </Select>
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums">{t.usage.outlets} / {t.usage.members} / {t.usage.devices}</td>
                    <td className="px-4 py-3"><Badge tone={t.status === 'active' ? 'success' : 'danger'}>{t.status === 'active' ? 'Aktif' : 'Nonaktif'}</Badge></td>
                    <td className="px-4 py-3 text-right"><Button size="sm" variant={t.status === 'active' ? 'danger' : 'secondary'} onClick={() => setConfirm(t)}>{t.status === 'active' ? 'Nonaktifkan' : 'Aktifkan'}</Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {list.data && <Pagination page={page} pageSize={list.data.pageSize} total={list.data.total} onPage={setPage} />}
      </Card>
      <ConfirmDialog
        open={!!confirm}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={confirm?.status === 'active' ? `Nonaktifkan ${confirm?.name}?` : `Aktifkan ${confirm?.name}?`}
        body={confirm?.status === 'active' ? 'Semua staf tenant ini langsung kehilangan akses dan perangkat POS-nya keluar. Data tidak dihapus.' : 'Staf tenant bisa masuk kembali.'}
        confirmLabel={confirm?.status === 'active' ? 'Nonaktifkan' : 'Aktifkan'}
        danger={confirm?.status === 'active'}
        loading={update.isPending}
        onConfirm={() => confirm && update.mutate({ id: confirm.id, body: { status: confirm.status === 'active' ? 'suspended' : 'active' } })}
      />
    </>
  );
}
