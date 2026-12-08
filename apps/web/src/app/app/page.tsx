'use client';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, Circle } from 'lucide-react';
import { api, type Device, type Member } from '@/lib/api';
import { can, useMe } from '@/lib/hooks';
import { Card, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';

interface TenantProfile {
  name: string;
  plan: { name: string; maxOutlets: number; maxMembers: number; maxDevices: number };
  usage: { outlets: number; members: number; devices: number };
}

export default function Overview() {
  const me = useMe();
  const t = useQuery({ queryKey: ['tenant'], queryFn: () => api.get<TenantProfile>('/tenant') });
  const members = useQuery({ queryKey: ['members', 'overview'], queryFn: () => api.get<{ items: Member[] }>('/members?pageSize=100'), enabled: can(me.data, 'member.read') });
  const devices = useQuery({ queryKey: ['devices'], queryFn: () => api.get<Device[]>('/devices'), enabled: can(me.data, 'device.manage') });

  if (t.error) return <ErrorState message={t.error.message} onRetry={() => t.refetch()} />;
  const u = t.data?.usage;
  const steps = [
    { done: (u?.outlets ?? 0) > 0, label: 'Buat outlet pertama', href: '/app/outlets', show: can(me.data, 'outlet.manage') },
    { done: (u?.members ?? 0) > 1, label: 'Undang staf', href: '/app/staff', show: can(me.data, 'member.manage') },
    { done: !!members.data?.items.some((m) => m.hasPin && !m.isSelf), label: 'Staf kasir memasang PIN', href: '/app/staff', show: can(me.data, 'member.read') },
    { done: !!devices.data?.some((d) => d.status === 'active'), label: 'Aktifkan perangkat POS', href: '/app/devices', show: can(me.data, 'device.manage') },
    { done: !!me.data?.user.mfaEnabled, label: 'Aktifkan verifikasi dua langkah', href: '/app/security', show: true },
  ].filter((s) => s.show);
  const done = steps.filter((s) => s.done).length;

  return (
    <>
      <PageHeader title={`Halo, ${me.data?.user.name.split(' ')[0] ?? ''}`} description="Status penyiapan bisnis Anda. Penjualan dan laporan hadir mulai Phase 2." />
      <div className="grid gap-4 md:grid-cols-3">
        {[
          ['Outlet aktif', u?.outlets, t.data?.plan.maxOutlets],
          ['Staf aktif', u?.members, t.data?.plan.maxMembers],
          ['Perangkat', u?.devices, t.data?.plan.maxDevices],
        ].map(([label, value, max]) => (
          <Card key={label as string} className="p-5">
            <p className="text-sm text-muted">{label}</p>
            {t.isLoading ? (
              <Skeleton className="mt-2 h-8 w-20" />
            ) : (
              <p className="mt-1 text-3xl font-bold tracking-tight">
                {value as number}
                <span className="ml-1 text-base font-medium text-muted">/ {max as number}</span>
              </p>
            )}
            <p className="mt-1 text-xs text-muted">Batas paket {t.data?.plan.name ?? ''}</p>
          </Card>
        ))}
      </div>
      <Card className="mt-6 p-5">
        <div className="mb-4 flex items-baseline justify-between">
          <h2 className="text-lg font-bold">Langkah penyiapan</h2>
          <span className="text-sm text-muted">
            {done} dari {steps.length} selesai
          </span>
        </div>
        <ul className="divide-y divide-border">
          {steps.map((s) => (
            <li key={s.label}>
              <Link href={s.href} className="flex min-h-12 items-center gap-3 py-2 text-sm hover:text-text">
                {s.done ? <CheckCircle2 className="h-5 w-5 text-success" /> : <Circle className="h-5 w-5 text-muted" />}
                <span className={s.done ? 'text-muted line-through' : 'font-medium'}>{s.label}</span>
              </Link>
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}
