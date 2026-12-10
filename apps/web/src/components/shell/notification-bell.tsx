'use client';

import * as DM from '@radix-ui/react-dropdown-menu';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { NOTIFICATION_KINDS, NOTIFICATION_LABEL, type NotificationKind } from '@tenant-os/contracts';
import {
  Bell,
  CalendarClock,
  ChartColumn,
  CheckCheck,
  ChevronLeft,
  ClipboardCheck,
  CloudOff,
  PackageMinus,
  Receipt,
  Settings2,
  ShieldAlert,
  ShoppingBag,
  Undo2,
  type LucideIcon,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';

type Item = { id: string; kind: NotificationKind; severity: 'info' | 'warning' | 'critical'; title: string; body: string; href: string | null; createdAt: string; read: boolean };
type List = { unread: number; mute: NotificationKind[]; items: Item[] };

const ICON: Record<NotificationKind, LucideIcon> = {
  order_new: ShoppingBag,
  low_stock: PackageMinus,
  expiring: CalendarClock,
  po_approval: ClipboardCheck,
  bill_due: Receipt,
  refund: Undo2,
  suspicious: ShieldAlert,
  sync_failed: CloudOff,
  daily_summary: ChartColumn,
};
const TONE = { info: 'bg-surface-2 text-muted', warning: 'bg-warning-bg text-warning-text', critical: 'bg-danger-bg text-danger-text' } as const;

function ago(iso: string) {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'baru saja';
  if (s < 3600) return `${Math.floor(s / 60)} mnt lalu`;
  if (s < 86400) return `${Math.floor(s / 3600)} jam lalu`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)} hari lalu`;
  return new Date(iso).toLocaleDateString('id-ID', { day: 'numeric', month: 'short' });
}

/** Phase 8d: the notification centre in the header: stock, purchasing, refunds, unusual activity and the daily summary. */
export function NotificationBell() {
  const router = useRouter();
  const qc = useQueryClient();
  const [view, setView] = useState<'list' | 'settings'>('list');
  const q = useQuery({ queryKey: ['notifications'], queryFn: () => api.get<List>('/notifications?limit=30'), refetchInterval: 30_000, refetchIntervalInBackground: false });
  const read = useMutation({
    mutationFn: (ids?: string[]) => api.post('/notifications/read', ids ? { ids } : {}),
    onSettled: () => qc.invalidateQueries({ queryKey: ['notifications'] }),
  });
  const mute = useMutation({
    mutationFn: (m: NotificationKind[]) => api.patch('/auth/me/preferences', { notifications: { mute: m } }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['notifications'] }),
  });
  const data = q.data;
  const unread = data?.unread ?? 0;
  const muted = data?.mute ?? [];

  return (
    <DM.Root onOpenChange={(o) => !o && setView('list')}>
      <DM.Trigger
        data-tour="notifications"
        data-testid="notif-bell"
        className="relative grid h-9 w-9 place-items-center rounded-md text-muted hover:bg-surface-2 hover:text-text"
        aria-label={unread ? `Notifikasi, ${unread} belum dibaca` : 'Notifikasi'}
      >
        <Bell className="h-[18px] w-[18px]" />
        {unread > 0 && (
          <span data-testid="notif-count" className="tabular-nums absolute -right-0.5 -top-0.5 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-primary px-1 text-[11px] font-bold text-primary-ink">
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </DM.Trigger>
      <DM.Portal>
        <DM.Content align="end" sideOffset={8} className="z-50 flex max-h-[min(560px,80vh)] w-[min(400px,calc(100vw-24px))] flex-col rounded-md border border-border bg-raised shadow-[0_12px_32px_rgba(0,0,0,0.18)]">
          <div className="flex items-center gap-2 border-b border-border px-3 py-2.5">
            {view === 'settings' ? (
              <>
                <button onClick={() => setView('list')} className="grid h-7 w-7 place-items-center rounded-md text-muted hover:bg-surface-2" aria-label="Kembali">
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <p className="text-sm font-semibold">Jenis notifikasi</p>
              </>
            ) : (
              <>
                <p className="text-sm font-semibold">Notifikasi</p>
                {unread > 0 && <span className="tabular-nums text-xs text-muted">{unread} belum dibaca</span>}
                <button
                  onClick={() => read.mutate(undefined)}
                  disabled={!unread || read.isPending}
                  data-testid="notif-read-all"
                  className="ml-auto flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-primary-text hover:bg-surface-2 disabled:opacity-40"
                >
                  <CheckCheck className="h-3.5 w-3.5" /> Tandai semua dibaca
                </button>
                <button onClick={() => setView('settings')} className="grid h-7 w-7 place-items-center rounded-md text-muted hover:bg-surface-2" aria-label="Atur jenis notifikasi" data-testid="notif-settings">
                  <Settings2 className="h-4 w-4" />
                </button>
              </>
            )}
          </div>

          {view === 'settings' ? (
            <div className="overflow-y-auto p-1.5">
              <p className="px-2.5 pb-1.5 pt-1 text-xs text-muted">Hanya untuk akun Anda. Notifikasi yang tidak sesuai izin Anda tetap tidak muncul.</p>
              {NOTIFICATION_KINDS.map((k) => {
                const Icon = ICON[k];
                const on = !muted.includes(k);
                return (
                  <DM.CheckboxItem
                    key={k}
                    checked={on}
                    onSelect={(e) => e.preventDefault()}
                    onCheckedChange={(c) => mute.mutate(c ? muted.filter((m) => m !== k) : [...muted, k])}
                    data-testid={`notif-kind-${k}`}
                    className="flex cursor-pointer items-center gap-3 rounded-md px-2.5 py-2 text-sm outline-none data-[highlighted]:bg-surface-2"
                  >
                    <Icon className="h-4 w-4 text-muted" />
                    <span className="flex-1">{NOTIFICATION_LABEL[k]}</span>
                    <span aria-hidden className={`relative h-5 w-9 rounded-full transition-colors ${on ? 'bg-primary' : 'bg-edge'}`}>
                      <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${on ? 'left-[18px]' : 'left-0.5'}`} />
                    </span>
                  </DM.CheckboxItem>
                );
              })}
            </div>
          ) : (
            <div className="overflow-y-auto p-1.5" data-testid="notif-list">
              {q.isLoading && <p className="px-3 py-6 text-center text-sm text-muted">Memuat…</p>}
              {q.isError && <p className="px-3 py-6 text-center text-sm text-muted">Notifikasi tidak dapat dimuat.</p>}
              {data && !data.items.length && (
                <div className="px-3 py-8 text-center">
                  <Bell className="mx-auto mb-2 h-6 w-6 text-muted" />
                  <p className="text-sm font-medium">Belum ada notifikasi</p>
                  <p className="mt-1 text-xs text-muted">Stok menipis, PO, tagihan, refund, dan ringkasan harian akan muncul di sini.</p>
                </div>
              )}
              {data?.items.map((n) => {
                const Icon = ICON[n.kind] ?? Bell;
                return (
                  <DM.Item
                    key={n.id}
                    onSelect={() => {
                      if (!n.read) read.mutate([n.id]);
                      if (n.href) router.push(n.href);
                    }}
                    data-testid="notif-item"
                    data-kind={n.kind}
                    className="flex cursor-pointer gap-3 rounded-md px-2.5 py-2.5 outline-none data-[highlighted]:bg-surface-2"
                  >
                    <span className={`mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-md ${TONE[n.severity] ?? TONE.info}`}>
                      <Icon className="h-4 w-4" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-start gap-2">
                        <span className={`flex-1 text-sm leading-snug ${n.read ? 'text-muted' : 'font-semibold text-text'}`}>{n.title}</span>
                        {!n.read && <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-primary" aria-label="Belum dibaca" />}
                      </span>
                      <span className="mt-0.5 block text-xs leading-snug text-muted">{n.body}</span>
                      <span className="tabular-nums mt-1 block text-[11px] text-muted">{ago(n.createdAt)}</span>
                    </span>
                  </DM.Item>
                );
              })}
            </div>
          )}
        </DM.Content>
      </DM.Portal>
    </DM.Root>
  );
}
