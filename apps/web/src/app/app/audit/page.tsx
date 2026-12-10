'use client';
import { useQuery } from '@tanstack/react-query';
import { ClipboardList } from 'lucide-react';
import { useState } from 'react';
import { api, qs, type AuditItem, type Page } from '@/lib/api';
import { useMe } from '@/lib/hooks';
import { formatDateTime } from '@/lib/utils';
import { Input, Select } from '@/components/ui/input';
import { Card, EmptyState, ErrorState, PageHeader, Pagination, TableSkeleton } from '@/components/ui/misc';

const ACTIONS: Record<string, string> = {
  'tenant.created': 'Bisnis dibuat',
  'tenant.updated': 'Profil bisnis diubah',
  'outlet.created': 'Outlet dibuat',
  'outlet.updated': 'Outlet diubah',
  'outlet.archived': 'Outlet diarsipkan',
  'outlet.restored': 'Outlet dipulihkan',
  'member.updated': 'Staf diubah',
  'member.pin_set': 'PIN diatur',
  'role.created': 'Role dibuat',
  'role.updated': 'Role diubah',
  'role.deleted': 'Role dihapus',
  'invitation.created': 'Undangan dibuat',
  'invitation.revoked': 'Undangan dibatalkan',
  'invitation.accepted': 'Undangan diterima',
  'device.created': 'Perangkat didaftarkan',
  'device.activated': 'Perangkat diaktifkan',
  'device.revoked': 'Perangkat dicabut',
  'auth.login': 'Masuk',
  'auth.pin_login': 'Masuk dengan PIN',
  'auth.pin_locked': 'PIN terkunci',
  'auth.mfa_enabled': 'MFA diaktifkan',
  'auth.mfa_disabled': 'MFA dimatikan',
  'auth.password_changed': 'Password diubah',
  'platform.tenant_updated': 'Diubah admin platform',
};

export default function AuditPage() {
  const me = useMe();
  const [page, setPage] = useState(1);
  const [action, setAction] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const q = useQuery({
    queryKey: ['audit', page, action, from, to],
    queryFn: () => api.get<Page<AuditItem>>(`/audit-logs${qs({ page, pageSize: 30, action, from: from || undefined, to: to ? `${to}T23:59:59` : undefined })}`),
    placeholderData: (p) => p,
  });
  const tz = me.data?.tenant?.timezone;
  return (
    <>
      <PageHeader title="Audit log" description="Catatan permanen setiap perubahan penting: siapa, kapan, dari perangkat mana. Tidak bisa diubah atau dihapus." />
      <Card>
        <div className="flex flex-wrap gap-3 border-b border-border p-4">
          <Select className="w-56" value={action} onChange={(e) => { setAction(e.target.value); setPage(1); }} aria-label="Filter aksi">
            <option value="">Semua aksi</option>
            {Object.entries(ACTIONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
          <Input type="date" className="w-44" value={from} onChange={(e) => { setFrom(e.target.value); setPage(1); }} aria-label="Dari tanggal" />
          <Input type="date" className="w-44" value={to} onChange={(e) => { setTo(e.target.value); setPage(1); }} aria-label="Sampai tanggal" />
        </div>
        {q.isLoading ? <TableSkeleton /> : q.error ? <ErrorState message={q.error.message} onRetry={() => q.refetch()} /> : !q.data?.items.length ? (
          <EmptyState icon={<ClipboardList className="h-8 w-8" />} title="Tidak ada catatan untuk filter ini" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-muted"><th className="px-4 py-3 font-semibold">Waktu</th><th className="px-4 py-3 font-semibold">Aksi</th><th className="px-4 py-3 font-semibold">Oleh</th><th className="px-4 py-3 font-semibold">Detail</th></tr></thead>
              <tbody className="divide-y divide-border border-t border-border">
                {q.data.items.map((a) => (
                  <tr key={a.id}>
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-muted">{formatDateTime(a.createdAt, 'id-ID', tz)}</td>
                    <td className="px-4 py-3 font-medium">{ACTIONS[a.action] ?? a.action}</td>
                    <td className="px-4 py-3 text-xs">{a.actor ? `${a.actor.name}` : 'Sistem'}{a.deviceId && <span className="text-muted"> · perangkat</span>}{a.ip && <span className="block text-muted">{a.ip}</span>}</td>
                    <td className="max-w-md px-4 py-3"><code className="break-all text-xs text-muted">{a.data ? JSON.stringify(a.data) : ''}</code></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {q.data && <Pagination page={page} pageSize={q.data.pageSize} total={q.data.total} onPage={setPage} />}
      </Card>
    </>
  );
}
