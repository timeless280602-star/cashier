'use client';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeftRight, Boxes, ClipboardCheck, History, Package, Trash2, Warehouse } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { api } from '@/lib/api';
import { can, useMe } from '@/lib/hooks';
import { locLabel, type StockLocation } from '@/lib/stock';
import { Select } from '@/components/ui/input';
import { EmptyState, Skeleton } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

interface Ctx {
  locationId: string;
  location: StockLocation | null;
  locations: StockLocation[];
  setLocationId: (id: string) => void;
  perms: {
    manage: boolean;
    receive: boolean;
    adjust: boolean;
    count: boolean;
    transfer: boolean;
    approve: boolean;
  };
}
const StockCtx = createContext<Ctx | null>(null);
export const useStock = () => useContext(StockCtx)!;

const TABS = [
  { href: '/app/stock', label: 'Stok', icon: Boxes },
  { href: '/app/stock/movements', label: 'Pergerakan', icon: History },
  { href: '/app/stock/transfers', label: 'Transfer', icon: ArrowLeftRight },
  { href: '/app/stock/counts', label: 'Opname', icon: ClipboardCheck },
  { href: '/app/stock/waste', label: 'Waste', icon: Trash2 },
  { href: '/app/stock/items', label: 'Bahan', icon: Package },
  { href: '/app/stock/locations', label: 'Lokasi', icon: Warehouse },
];

/** Inventory workspace frame: the stock location every tab works on, and the tab strip. */
export function StockShell({ children }: { children: ReactNode }) {
  const me = useMe();
  const path = usePathname();
  const locs = useQuery({
    queryKey: ['stock-locations'],
    queryFn: () => api.get<StockLocation[]>('/inventory/locations'),
    enabled: can(me.data, 'inventory.read'),
  });
  const [locationId, setId] = useState('');
  useEffect(() => {
    const list = locs.data ?? [];
    if (!list.length) return;
    const saved = localStorage.getItem('tos-stock-loc');
    setId((cur) =>
      cur && list.some((l) => l.id === cur)
        ? cur
        : saved && list.some((l) => l.id === saved)
          ? saved
          : (list.find((l) => l.kind === 'outlet') ?? list[0]!).id,
    );
  }, [locs.data]);
  const setLocationId = (v: string) => {
    setId(v);
    localStorage.setItem('tos-stock-loc', v);
  };
  const perms = {
    manage: can(me.data, 'inventory.manage'),
    receive: can(me.data, 'inventory.receive'),
    adjust: can(me.data, 'inventory.adjust'),
    count: can(me.data, 'inventory.count'),
    transfer: can(me.data, 'inventory.transfer'),
    approve: can(me.data, 'inventory.approve'),
  };
  const list = locs.data ?? [];
  const location = list.find((l) => l.id === locationId) ?? null;
  const active = [...TABS]
    .sort((a, b) => b.href.length - a.href.length)
    .find((t) => path === t.href || path.startsWith(t.href + '/'));

  if (me.data && !can(me.data, 'inventory.read'))
    return (
      <EmptyState title="Tidak ada akses stok" body="Minta owner menambahkan izin lihat stok ke role Anda." />
    );
  return (
    <StockCtx.Provider value={{ locationId, location, locations: list, setLocationId, perms }}>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-4 border-b border-border pb-4">
        <div>
          <h1 className="text-[26px] font-bold leading-tight md:text-[30px]">Stok</h1>
          <p className="mt-1 text-sm text-muted">
            Setiap perubahan stok tercatat di buku besar. Saldo hanya ringkasan dari catatan itu.
          </p>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <span className="font-semibold text-muted">Lokasi</span>
          {locs.isLoading ? (
            <Skeleton className="h-10 w-48" />
          ) : (
            <Select
              aria-label="Lokasi stok"
              className="h-10 w-auto min-w-52"
              value={locationId}
              onChange={(e) => setLocationId(e.target.value)}
            >
              {list.map((l) => (
                <option key={l.id} value={l.id}>
                  {locLabel(l)}
                </option>
              ))}
            </Select>
          )}
        </label>
      </div>
      <nav aria-label="Bagian stok" className="mb-5 flex gap-1 overflow-x-auto border-b border-border">
        {TABS.map((t) => (
          <Link
            key={t.href}
            href={t.href}
            aria-current={active?.href === t.href ? 'page' : undefined}
            className={cn(
              '-mb-px flex min-h-11 shrink-0 items-center gap-2 border-b-[3px] px-3 text-sm font-semibold',
              active?.href === t.href
                ? 'border-copper text-text'
                : 'border-transparent text-muted hover:text-text',
            )}
          >
            <t.icon className="h-4 w-4" aria-hidden />
            {t.label}
          </Link>
        ))}
      </nav>
      {locationId || path.startsWith('/app/stock/items') || path.startsWith('/app/stock/locations') ? (
        children
      ) : locs.isLoading ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <EmptyState title="Belum ada lokasi stok" body="Lokasi stok dibuat otomatis untuk setiap outlet." />
      )}
    </StockCtx.Provider>
  );
}
