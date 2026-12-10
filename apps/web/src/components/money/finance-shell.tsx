'use client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { BookOpen, BookText, Landmark, Lock, Receipt, Scale, TrendingUp, Wallet, Waves } from 'lucide-react';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { addDays, periodLabel, presetRange, PRESETS, today, type Posting, type Preset } from '@/lib/finance';
import { can, useMe } from '@/lib/hooks';
import { fmtDate } from '@/lib/stock';
import { errorText, PostingStatus, useMoneyRefresh } from './common';
import { Segmented, Workspace } from './tabs';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';
import { EmptyState } from '@/components/ui/misc';

export interface FinanceSettings {
  closedThrough: string | null;
  closedAt: string | null;
  closedBy: string | null;
  today: string;
  posting: Posting;
}

interface Ctx {
  preset: Preset | 'custom';
  from: string;
  to: string;
  outletId: string;
  setPreset: (p: Preset) => void;
  setRange: (from: string, to: string) => void;
  setOutletId: (id: string) => void;
  settings?: FinanceSettings;
}
const FinanceCtx = createContext<Ctx | null>(null);
export const useFinance = () => useContext(FinanceCtx)!;

/** Keuangan workspace: one reporting period shared by every tab, and the closing state of the books. */
export function FinanceShell({ children }: { children: ReactNode }) {
  const me = useMe();
  const path = usePathname();
  const router = useRouter();
  const read = can(me.data, 'finance.read');
  const expense = can(me.data, 'finance.expense');
  const [preset, setP] = useState<Preset | 'custom'>('month');
  const [range, setR] = useState(presetRange('month'));
  const [outletId, setOutletId] = useState('');
  const [closing, setClosing] = useState(false);
  const settings = useQuery({ queryKey: ['finance-settings'], queryFn: () => api.get<FinanceSettings>('/finance/settings'), enabled: read });

  // someone who only records expenses lands on Biaya
  useEffect(() => {
    if (me.data && !read && expense && path !== '/app/finance/expenses') router.replace('/app/finance/expenses');
  }, [me.data, read, expense, path, router]);

  if (me.data && !read && !expense) return <EmptyState title="Tidak ada akses keuangan" body="Minta owner menambahkan izin lihat laporan keuangan ke role Anda." />;
  const s = settings.data;
  const ctx: Ctx = {
    preset,
    from: range.from,
    to: range.to,
    outletId,
    setPreset: (p) => {
      setP(p);
      setR(presetRange(p));
    },
    setRange: (from, to) => {
      setP('custom');
      setR({ from, to });
    },
    setOutletId,
    settings: s,
  };
  return (
    <FinanceCtx.Provider value={ctx}>
      <Workspace
        title="Keuangan"
        label="Bagian keuangan"
        description="Penjualan, HPP, pembelian, dan biaya masuk jurnal otomatis. Setiap jurnal seimbang; yang sudah diposting tidak bisa dihapus, hanya dibalik."
        aside={
          read && s ? (
            <div className="flex flex-col items-start gap-1.5 sm:items-end sm:text-right">
              <PostingStatus posting={s.posting} fetching={settings.isFetching} />
              <div className="flex items-center gap-2">
                <p className="text-xs text-muted">
                  <Lock className="mb-0.5 mr-1 inline h-3 w-3" aria-hidden />
                  {s.closedThrough ? `Buku ditutup s.d. ${fmtDate(s.closedThrough)}` : 'Belum ada periode yang ditutup'}
                </p>
                {can(me.data, 'finance.close') && (
                  <Button size="sm" onClick={() => setClosing(true)}>
                    Tutup buku
                  </Button>
                )}
              </div>
            </div>
          ) : undefined
        }
        tabs={[
          { href: '/app/finance', label: 'Laba rugi', icon: TrendingUp, show: read },
          { href: '/app/finance/balance-sheet', label: 'Neraca', icon: Scale, show: read },
          { href: '/app/finance/cash-flow', label: 'Arus kas', icon: Waves, show: read },
          { href: '/app/finance/journals', label: 'Jurnal', icon: BookText, show: read },
          { href: '/app/finance/accounts', label: 'Akun & buku besar', icon: BookOpen, show: read },
          { href: '/app/finance/expenses', label: 'Biaya', icon: Receipt },
          { href: '/app/finance/cash', label: 'Kas & bank', icon: Wallet, show: read },
        ]}
      >
        {children}
      </Workspace>
      {closing && s && <CloseDialog settings={s} onClose={() => setClosing(false)} />}
    </FinanceCtx.Provider>
  );
}

/** Period presets, custom dates and the outlet filter, in one row above the report. */
export function PeriodBar({ outlet = true, children }: { outlet?: boolean; children?: ReactNode }) {
  const me = useMe();
  const f = useFinance();
  const outlets = me.data?.tenant?.outlets ?? [];
  return (
    <div className="mb-4 flex flex-wrap items-center gap-3">
      <Segmented<Preset | 'custom'> label="Periode" value={f.preset} onChange={(p) => p !== 'custom' && f.setPreset(p)} options={PRESETS} />
      <div className="flex items-center gap-1.5">
        <Input type="date" aria-label="Dari tanggal" className="h-10 w-40" value={f.from} max={f.to} onChange={(e) => e.target.value && f.setRange(e.target.value, f.to)} />
        <span className="text-muted">–</span>
        <Input type="date" aria-label="Sampai tanggal" className="h-10 w-40" value={f.to} min={f.from} max={today()} onChange={(e) => e.target.value && f.setRange(f.from, e.target.value)} />
      </div>
      {outlet && outlets.length > 1 && (
        <Select aria-label="Outlet" className="h-10 w-auto min-w-44" value={f.outletId} onChange={(e) => f.setOutletId(e.target.value)}>
          <option value="">Semua outlet</option>
          {outlets.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </Select>
      )}
      {children && <div className="ml-auto flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

export const rangeQuery = (f: Pick<Ctx, 'from' | 'to' | 'outletId'>, outlet = true) =>
  new URLSearchParams({ from: f.from, to: f.to, ...(outlet && f.outletId ? { outletId: f.outletId } : {}) }).toString();

export const rangeTitle = (f: Pick<Ctx, 'from' | 'to'>) => periodLabel(f.from, f.to);

function CloseDialog({ settings, onClose }: { settings: FinanceSettings; onClose: () => void }) {
  const refresh = useMoneyRefresh();
  const lastMonthEnd = addDays(`${settings.today.slice(0, 8)}01`, -1);
  const [through, setThrough] = useState(settings.closedThrough && settings.closedThrough >= lastMonthEnd ? addDays(settings.today, -1) : lastMonthEnd);
  const save = useMutation({
    mutationFn: () => api.post<FinanceSettings>('/finance/close', { through }),
    onSuccess: (r) => {
      toast.success(`Buku ditutup sampai ${fmtDate(r.closedThrough)}`);
      refresh();
      onClose();
    },
    onError: (e) => toast.error(errorText(e)),
  });
  const invalid = through >= settings.today || (!!settings.closedThrough && through <= settings.closedThrough);
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Tutup buku"
      description="Setelah ditutup, tidak ada jurnal baru yang boleh bertanggal di periode itu. Transaksi terlambat (mis. refund) dicatat di hari buka berikutnya. Penutupan hanya maju, tidak bisa dibuka lagi."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Batal
          </Button>
          <Button variant="primary" disabled={invalid} loading={save.isPending} onClick={() => save.mutate()}>
            <Landmark className="h-4 w-4" /> Tutup sampai {fmtDate(through)}
          </Button>
        </>
      }
    >
      <Field
        label="Tutup sampai tanggal"
        htmlFor="close-through"
        error={invalid ? (through >= settings.today ? 'Hanya tanggal yang sudah lewat' : `Sudah ditutup sampai ${fmtDate(settings.closedThrough)}`) : undefined}
        hint={settings.closedThrough ? `Saat ini ditutup sampai ${fmtDate(settings.closedThrough)}${settings.closedBy ? ` oleh ${settings.closedBy}` : ''}` : undefined}
      >
        <Input id="close-through" type="date" value={through} max={addDays(settings.today, -1)} min={settings.closedThrough ? addDays(settings.closedThrough, 1) : undefined} onChange={(e) => setThrough(e.target.value)} />
      </Field>
      {settings.posting.pending > 0 && <p className="mt-3 text-sm font-semibold text-warning-text">{settings.posting.pending} transaksi masih dijurnal. Tunggu sebentar sebelum menutup buku.</p>}
    </Dialog>
  );
}
