'use client';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, ChevronRight, Circle } from 'lucide-react';
import { api, type Device, type Member } from '@/lib/api';
import { can, useMe } from '@/lib/hooks';
import { ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';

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

  const usage: [string, number | undefined, number | undefined][] = [
    ['Outlet aktif', u?.outlets, t.data?.plan.maxOutlets],
    ['Staf aktif', u?.members, t.data?.plan.maxMembers],
    ['Perangkat', u?.devices, t.data?.plan.maxDevices],
  ];

  return (
    <>
      <PageHeader
        title="Ringkasan"
        description={`Masuk sebagai ${me.data?.user.name ?? ''}. Status penyiapan bisnis Anda; penjualan dan laporan hadir mulai Phase 2.`}
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <section aria-labelledby="setup-h" className="rounded-lg border border-border bg-surface">
          <div className="flex items-baseline justify-between gap-4 border-b border-border px-5 py-4">
            <h2 id="setup-h" className="text-lg font-bold">
              Langkah penyiapan
            </h2>
            <span className="num text-sm text-muted">
              {done} dari {steps.length} selesai
            </span>
          </div>
          <div className="flex gap-1 px-5 pt-4" aria-hidden>
            {steps.map((s) => (
              <span key={s.label} className={s.done ? 'h-1.5 flex-1 rounded-[1px] bg-copper' : 'h-1.5 flex-1 rounded-[1px] bg-surface-2'} />
            ))}
          </div>
          <ol className="px-2 py-2">
            {steps.map((s, i) => (
              <li key={s.label} className="border-b border-border last:border-0">
                <Link href={s.href} className="grid min-h-14 grid-cols-[28px_minmax(0,1fr)_auto_20px] items-center gap-3 rounded-md px-3 text-sm hover:bg-raised">
                  <span className="num font-[family-name:var(--font-display)] font-bold text-muted">{i + 1}</span>
                  <span className={s.done ? 'text-muted' : 'font-semibold'}>{s.label}</span>
                  {s.done ? (
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-success-text">
                      <CheckCircle2 className="h-4 w-4" aria-hidden /> Selesai
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted">
                      <Circle className="h-4 w-4" aria-hidden /> Belum
                    </span>
                  )}
                  <ChevronRight className="h-4 w-4 text-muted" aria-hidden />
                </Link>
              </li>
            ))}
          </ol>
        </section>
        <section aria-labelledby="plan-h" className="self-start rounded-lg border border-border bg-surface">
          <div className="border-b border-border px-5 py-4">
            <h2 id="plan-h" className="text-lg font-bold">
              Kapasitas paket
            </h2>
            <p className="text-sm text-muted">Paket {t.data?.plan.name ?? '…'}</p>
          </div>
          <dl className="px-5 py-2">
            {usage.map(([label, value, max]) => (
              <div key={label} className="border-b border-border py-3 last:border-0">
                <div className="flex items-baseline justify-between gap-3">
                  <dt className="text-sm text-muted">{label}</dt>
                  {t.isLoading ? (
                    <Skeleton className="h-6 w-14" />
                  ) : (
                    <dd className="num font-[family-name:var(--font-display)] text-xl font-bold">
                      {value}
                      <span className="text-sm font-medium text-muted"> / {max}</span>
                    </dd>
                  )}
                </div>
                <div className="mt-2 h-1.5 rounded-[1px] bg-surface-2" aria-hidden>
                  <div className="h-full rounded-[1px] bg-shell" style={{ width: `${max ? Math.min(100, ((value ?? 0) / max) * 100) : 0}%` }} />
                </div>
              </div>
            ))}
          </dl>
        </section>
      </div>
    </>
  );
}
