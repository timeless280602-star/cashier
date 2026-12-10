'use client';
import * as DM from '@radix-ui/react-dropdown-menu';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronsLeft, ChevronsRight, GraduationCap, LogOut, Menu, Palette, Search, X } from 'lucide-react';
import { AppearancePanel } from '@/components/appearance-panel';
import { appTourSteps, replayTour, Tour, useTour } from '@/components/tour';
import { Dialog } from '@/components/ui/dialog';
import { useLook } from '@/lib/appearance';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { api, ApiError, type Me } from '@/lib/api';
import { can, useMe } from '@/lib/hooks';
import { NotificationBell } from './notification-bell';
import { cn } from '@/lib/utils';
import { Skeleton } from '@/components/ui/misc';
import { NAV, PLATFORM_NAV, type NavItem } from './nav';

function useStoredBool(key: string, initial: boolean) {
  const [v, setV] = useState(initial);
  useEffect(() => {
    try {
      const s = localStorage.getItem(key);
      if (s !== null) setV(s === '1');
    } catch {}
  }, [key]);
  const set = (n: boolean) => {
    setV(n);
    try {
      localStorage.setItem(key, n ? '1' : '0');
    } catch {}
  };
  return [v, set] as const;
}

export function visibleNav(me: Me | undefined): NavItem[] {
  const items = NAV.filter((n) => !n.perm || (Array.isArray(n.perm) ? n.perm : [n.perm]).some((p) => can(me, p)));
  return me?.user.isPlatformAdmin ? [...items, PLATFORM_NAV] : items;
}

export function AppShell({ children }: { children: ReactNode }) {
  const me = useMe();
  const router = useRouter();
  const path = usePathname();
  const qc = useQueryClient();
  const [collapsed, setCollapsed] = useStoredBool('tos-sidebar-collapsed', false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [lookOpen, setLookOpen] = useState(false);
  useLook(me.data?.user.preferences?.appearance, me.data?.tenant?.brandColor, !!me.data && !lookOpen);
  const tour = useTour('app', me.data, !!me.data?.tenant && !me.data.device);

  useEffect(() => {
    if (me.error instanceof ApiError && me.error.status === 401) {
      router.replace(me.error.code === 'MFA_REQUIRED' ? '/mfa' : `/login?next=${encodeURIComponent(path)}`);
    }
  }, [me.error, router, path]);
  useEffect(() => {
    if (me.data?.mfaPending) router.replace('/mfa');
    if (me.data?.device) router.replace('/pos');
  }, [me.data, router]);
  useEffect(() => setMobileOpen(false), [path]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const nav = visibleNav(me.data);
  const current = [...nav].sort((a, b) => b.href.length - a.href.length).find((n) => path === n.href || path.startsWith(n.href + '/'));

  async function logout() {
    await api.post('/auth/logout').catch(() => undefined);
    qc.clear();
    router.replace('/login');
  }

  async function switchTenant(tenantId: string) {
    try {
      await api.post('/auth/switch-tenant', { tenantId });
      await qc.resetQueries();
      router.push('/app');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Gagal berganti bisnis');
    }
  }

  const sidebar = (mobile: boolean) => (
    <nav aria-label="Navigasi utama" className="flex h-full flex-col gap-1 p-3">
      <div className={cn('mb-4 flex items-center gap-3 px-2', collapsed && !mobile && 'justify-center px-0')}>
        {me.data?.tenant?.logoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={me.data.tenant.logoUrl} alt="" className="h-9 w-9 shrink-0 rounded-md bg-white object-contain p-0.5" />
        ) : (
          <div className="grid h-9 w-9 shrink-0 place-items-center rounded-md font-[family-name:var(--font-display)] text-sm font-extrabold text-white" style={{ background: me.data?.tenant?.brandColor ?? 'var(--copper)' }}>
            {(me.data?.tenant?.name ?? 'TO').slice(0, 2).toUpperCase()}
          </div>
        )}
        {(!collapsed || mobile) && (
          <div className="min-w-0">
            <p className="truncate text-sm font-bold text-shell-text">{me.data?.tenant?.name ?? 'TENANT OS'}</p>
            <p className="truncate text-xs text-shell-muted">{me.data?.tenant?.plan.name ? `Paket ${me.data.tenant.plan.name}` : ' '}</p>
          </div>
        )}
      </div>
      <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-1">
      {nav.map((n, i) => {
        const active = current?.href === n.href;
        const heading = n.group && n.group !== nav[i - 1]?.group ? n.group : null;
        return (
          <Fragment key={n.href}>
          {heading && i > 0 && collapsed && !mobile && <hr className="mx-2 my-2 border-shell-line" aria-hidden />}
          {heading && (!collapsed || mobile) && <p className={cn('px-3 pb-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-shell-muted', i > 0 && 'pt-4')}>{heading}</p>}
          <Link
            href={n.href}
            data-tour={mobile ? undefined : `nav-${n.href}`}
            title={collapsed && !mobile ? n.label : undefined}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'flex min-h-10 shrink-0 items-center gap-3 rounded-md px-3 text-sm font-medium text-shell-muted hover:bg-shell-2 hover:text-shell-text',
              active && 'bg-shell-2 font-semibold text-shell-text shadow-[inset_3px_0_0_var(--copper)]',
              collapsed && !mobile && 'justify-center px-0',
            )}
          >
            <n.icon className="h-[18px] w-[18px] shrink-0" aria-hidden />
            {(!collapsed || mobile) && n.label}
          </Link>
          </Fragment>
        );
      })}
      </div>
      {!mobile && (
        <button
          onClick={() => setCollapsed(!collapsed)}
          className={cn('mt-auto flex min-h-11 items-center gap-3 rounded-md px-3 text-sm text-shell-muted hover:bg-shell-2 hover:text-shell-text', collapsed && 'justify-center px-0')}
          aria-label={collapsed ? 'Lebarkan sidebar' : 'Ciutkan sidebar'}
        >
          {collapsed ? <ChevronsRight className="h-[18px] w-[18px]" /> : <ChevronsLeft className="h-[18px] w-[18px]" />}
          {!collapsed && 'Ciutkan'}
        </button>
      )}
    </nav>
  );

  if (me.isLoading || !me.data || me.data.mfaPending || me.data.device)
    return (
      <div className="flex min-h-screen">
        <div className="hidden w-60 bg-shell p-4 md:block">
          <Skeleton className="h-9 w-40" />
        </div>
        <div className="flex-1 p-8">
          <Skeleton className="mb-4 h-8 w-64" />
          <Skeleton className="h-40 w-full" />
        </div>
      </div>
    );

  return (
    <div className="flex min-h-screen">
      <aside className={cn('sticky top-0 hidden h-screen shrink-0 bg-shell md:block', collapsed ? 'w-[72px]' : 'w-60')}>{sidebar(false)}</aside>
      {mobileOpen && (
        <div className="fixed inset-0 z-40 md:hidden">
          <div className="absolute inset-0 bg-[rgba(20,24,21,0.5)]" onClick={() => setMobileOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-72 bg-shell">
            <button className="absolute right-3 top-3 p-2 text-shell-muted" onClick={() => setMobileOpen(false)} aria-label="Tutup menu">
              <X className="h-5 w-5" />
            </button>
            {sidebar(true)}
          </aside>
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-border bg-surface px-4 md:px-6">
          <button className="p-2 text-muted md:hidden" onClick={() => setMobileOpen(true)} aria-label="Buka menu">
            <Menu className="h-5 w-5" />
          </button>
          <nav aria-label="Breadcrumb" className="min-w-0 truncate text-sm text-muted">
            <Link href="/app" className="hover:text-text">
              {me.data.tenant?.name ?? 'TENANT OS'}
            </Link>
            {current && current.href !== '/app' && (
              <>
                <span className="mx-2">/</span>
                <span className="text-text">{current.label}</span>
              </>
            )}
          </nav>
          <button
            onClick={() => setPaletteOpen(true)}
            data-tour="search"
            className="ml-auto hidden h-9 w-64 items-center justify-between rounded-md border border-edge bg-raised px-3 text-sm text-muted hover:text-text sm:flex"
          >
            <span className="flex items-center gap-2">
              <Search className="h-4 w-4" /> Cari halaman
            </span>
            <kbd className="rounded border border-border px-1.5 text-xs">⌘K</kbd>
          </button>
          {me.data.tenant && <NotificationBell />}
          <button onClick={() => setLookOpen(true)} className="grid h-9 w-9 place-items-center rounded-md text-muted hover:bg-surface-2 hover:text-text" aria-label="Tampilan" title="Tampilan: warna, ukuran tulisan, mode gelap" data-testid="look-open">
            <Palette className="h-[18px] w-[18px]" />
          </button>
          <DM.Root>
            <DM.Trigger data-tour="account" className="ml-1 grid h-9 w-9 place-items-center rounded-full bg-shell text-sm font-bold text-shell-text sm:ml-0" aria-label="Menu akun">
              {me.data.user.name.slice(0, 1).toUpperCase()}
            </DM.Trigger>
            <DM.Portal>
              <DM.Content align="end" sideOffset={8} className="z-50 min-w-64 rounded-md border border-border bg-raised p-1.5 shadow-[0_12px_32px_rgba(0,0,0,0.18)]">
                <div className="px-3 py-2">
                  <p className="text-sm font-semibold">{me.data.user.name}</p>
                  <p className="text-xs text-muted">{me.data.user.email}</p>
                </div>
                {me.data.memberships.length > 1 && (
                  <>
                    <DM.Separator className="my-1 h-px bg-border" />
                    <DM.Label className="px-3 py-1 text-xs text-muted">Ganti bisnis</DM.Label>
                    {me.data.memberships.map((m) => (
                      <DM.Item
                        key={m.tenantId}
                        disabled={m.tenantStatus !== 'active'}
                        onSelect={() => switchTenant(m.tenantId)}
                        className="flex cursor-pointer items-center justify-between rounded-md px-3 py-2 text-sm outline-none data-[disabled]:opacity-50 data-[highlighted]:bg-surface-2"
                      >
                        <span>{m.tenantName}</span>
                        {m.tenantId === me.data.tenant?.id && <span className="text-xs text-success-text">Aktif</span>}
                      </DM.Item>
                    ))}
                  </>
                )}
                <DM.Separator className="my-1 h-px bg-border" />
                <DM.Item onSelect={() => setLookOpen(true)} className="flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm outline-none data-[highlighted]:bg-surface-2">
                  <Palette className="h-4 w-4" /> Tampilan
                </DM.Item>
                <DM.Item onSelect={() => replayTour('app')} className="flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm outline-none data-[highlighted]:bg-surface-2" data-testid="tour-replay">
                  <GraduationCap className="h-4 w-4" /> Ulangi tutorial
                </DM.Item>
                <DM.Item onSelect={() => router.push('/app/security')} className="cursor-pointer rounded-md px-3 py-2 text-sm outline-none data-[highlighted]:bg-surface-2">
                  Keamanan akun
                </DM.Item>
                <DM.Item onSelect={logout} className="flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm text-danger-text outline-none data-[highlighted]:bg-surface-2">
                  <LogOut className="h-4 w-4" /> Keluar
                </DM.Item>
              </DM.Content>
            </DM.Portal>
          </DM.Root>
        </header>
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 md:px-8 md:py-7">
          {!me.data.tenant && !path.startsWith('/platform') && !path.startsWith('/app/security') ? <NoTenant me={me.data} /> : children}
        </main>
      </div>
      {paletteOpen && <CommandPalette items={nav} onClose={() => setPaletteOpen(false)} />}
      <Dialog open={lookOpen} onOpenChange={setLookOpen} title="Tampilan" description="Hanya untuk akun Anda, berlaku di semua perangkat. Perubahan langsung terlihat.">
        {lookOpen && <AppearancePanel initial={me.data.user.preferences?.appearance} brand={me.data.tenant?.brandColor ?? null} logoUrl={me.data.tenant?.logoUrl} onDone={() => setLookOpen(false)} />}
      </Dialog>
      {tour.open && <Tour steps={appTourSteps(me.data.user.name)} onFinish={tour.finish} />}
    </div>
  );
}

function NoTenant({ me }: { me: Me }) {
  return (
    <div className="mx-auto max-w-lg py-16 text-center">
      <h1 className="mb-2 text-2xl font-bold">Belum ada bisnis aktif</h1>
      <p className="text-muted">
        {me.memberships.some((m) => m.tenantStatus !== 'active')
          ? 'Layanan bisnis Anda sedang dinonaktifkan oleh admin platform.'
          : 'Akun Anda belum tergabung ke bisnis mana pun. Minta owner mengirim undangan.'}
      </p>
    </div>
  );
}

function CommandPalette({ items, onClose }: { items: NavItem[]; onClose: () => void }) {
  const router = useRouter();
  const [q, setQ] = useState('');
  const [i, setI] = useState(0);
  const results = useMemo(() => items.filter((n) => n.label.toLowerCase().includes(q.toLowerCase())), [items, q]);
  const go = (n?: NavItem) => {
    if (!n) return;
    onClose();
    router.push(n.href);
  };
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-[rgba(20,24,21,0.5)] px-4 pt-[15vh]" onClick={onClose} role="dialog" aria-label="Cari halaman">
      <div className="w-full max-w-lg overflow-hidden rounded-[10px] border border-border bg-surface shadow-[0_24px_60px_rgba(0,0,0,0.28)]" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2 border-b border-border px-4">
          <Search className="h-4 w-4 text-muted" />
          <input
            autoFocus
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setI(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              if (e.key === 'ArrowDown') setI((x) => Math.min(x + 1, results.length - 1));
              if (e.key === 'ArrowUp') setI((x) => Math.max(x - 1, 0));
              if (e.key === 'Enter') go(results[i]);
            }}
            placeholder="Ketik nama halaman"
            className="h-12 flex-1 bg-transparent text-base outline-none"
            aria-label="Cari halaman"
          />
        </div>
        <ul className="max-h-80 overflow-y-auto p-1.5">
          {results.length === 0 && <li className="px-3 py-6 text-center text-sm text-muted">Tidak ada halaman yang cocok</li>}
          {results.map((n, idx) => (
            <li key={n.href}>
              <button onMouseEnter={() => setI(idx)} onClick={() => go(n)} className={cn('flex w-full items-center gap-3 rounded-md px-3 py-2.5 text-left text-sm', idx === i && 'bg-select')}>
                <n.icon className="h-4 w-4 text-muted" /> {n.label}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
