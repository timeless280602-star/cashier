'use client';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Printer } from 'lucide-react';
import Link from 'next/link';
import { api } from '@/lib/api';
import { acct, type CashFlow } from '@/lib/finance';
import { rp } from '@/lib/sales';
import { DailyBars } from '@/components/money/charts';
import { PeriodBar, rangeQuery, rangeTitle, useFinance } from '@/components/money/finance-shell';
import { ExportMenu } from '@/components/insight/export-menu';
import { Button } from '@/components/ui/button';
import { ErrorState, Skeleton } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

const GROUPS: [CashFlow['lines'][number]['group'], string, 'operating' | 'investing' | 'financing'][] = [
  ['operating', 'Arus kas dari operasional', 'operating'],
  ['investing', 'Arus kas dari investasi', 'investing'],
  ['financing', 'Arus kas dari pendanaan', 'financing'],
];

/** Arus kas, direct method: where cash and bank money came from and went to. */
export default function CashFlowPage() {
  const f = useFinance();
  const cf = useQuery({
    queryKey: ['cash-flow', f.from, f.to, f.outletId],
    queryFn: () => api.get<CashFlow>(`/finance/reports/cash-flow?${rangeQuery(f)}`),
    placeholderData: (p) => p,
  });
  const q = new URLSearchParams({ from: f.from, to: f.to }).toString();
  return (
    <>
      <PeriodBar>
        <Button size="sm" variant="ghost" onClick={() => window.print()}>
          <Printer className="h-4 w-4" /> Cetak
        </Button>
        <ExportMenu params={{ from: f.from, to: f.to, outletId: f.outletId || undefined, report: 'cash-flow' }} disabled={!cf.data} />
      </PeriodBar>
      {cf.isLoading ? (
        <Skeleton className="h-[420px] w-full" />
      ) : cf.error || !cf.data ? (
        <ErrorState message={cf.error?.message ?? 'Gagal memuat'} onRetry={() => cf.refetch()} />
      ) : (
        <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_420px]">
          <section aria-label="Laporan arus kas" className="overflow-hidden rounded-lg border border-border bg-surface">
            <header className="flex flex-wrap items-end justify-between gap-3 border-b border-border px-5 py-4">
              <div>
                <p className="text-xs font-bold uppercase tracking-wide text-muted">Laporan arus kas · metode langsung</p>
                <h2 className="text-lg font-bold">{rangeTitle(f)}</h2>
              </div>
              <p className={cn('inline-flex items-center gap-1.5 text-sm font-semibold', cf.data.reconciles ? 'text-success-text' : 'text-danger-text')}>
                {cf.data.reconciles ? <CheckCircle2 className="h-4 w-4" aria-hidden /> : <AlertTriangle className="h-4 w-4" aria-hidden />}
                {cf.data.reconciles ? 'Cocok dengan saldo kas & bank' : 'Tidak cocok dengan saldo'}
              </p>
            </header>
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border bg-surface-2 text-xs text-muted">
                  <th className="px-5 py-2 text-left font-semibold">Keterangan</th>
                  <th className="hidden px-3 py-2 text-right font-semibold md:table-cell">Masuk</th>
                  <th className="hidden px-3 py-2 text-right font-semibold md:table-cell">Keluar</th>
                  <th className="px-5 py-2 text-right font-semibold">Bersih</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className="px-5 py-2.5 font-semibold">Saldo awal kas & bank</td>
                  <td className="hidden md:table-cell" />
                  <td className="hidden md:table-cell" />
                  <td className="px-5 py-2.5 text-right font-semibold tabular-nums">{acct(cf.data.opening)}</td>
                </tr>
                {GROUPS.map(([g, label, key]) => {
                  const lines = cf.data!.lines.filter((l) => l.group === g);
                  if (!lines.length && g !== 'operating') return null;
                  return (
                    <GroupRows key={g} label={label} total={cf.data![key]} lines={lines} />
                  );
                })}
                <tr className="border-t-2 border-border">
                  <td className="px-5 py-2.5 font-bold">{cf.data.net >= 0 ? 'Kenaikan kas bersih' : 'Penurunan kas bersih'}</td>
                  <td className="hidden md:table-cell" />
                  <td className="hidden md:table-cell" />
                  <td className={cn('px-5 py-2.5 text-right font-bold tabular-nums', cf.data.net < 0 && 'text-danger-text')}>{acct(cf.data.net)}</td>
                </tr>
                <tr className="border-y-2 border-text bg-surface-2">
                  <td className="px-5 py-2.5 text-base font-bold">Saldo akhir kas & bank</td>
                  <td className="hidden md:table-cell" />
                  <td className="hidden md:table-cell" />
                  <td className="px-5 py-2.5 text-right text-base font-bold tabular-nums">{acct(cf.data.closing)}</td>
                </tr>
              </tbody>
            </table>
            <p className="border-t border-border px-5 py-3 text-xs text-muted">
              Pindah dana antar kas, bank, dan payment gateway tidak dihitung sebagai masuk/keluar; biaya potongan gateway masuk ke biaya.
            </p>
          </section>

          <aside className="space-y-4 xl:sticky xl:top-4">
            <section aria-label="Per akun" className="overflow-hidden rounded-lg border border-border bg-surface">
              <h3 className="border-b border-border px-4 py-3 text-xs font-bold uppercase tracking-wide text-muted">Per akun kas & bank</h3>
              <ul className="divide-y divide-border">
                {cf.data.accounts.map((a) => (
                  <li key={a.id} className="px-4 py-2.5">
                    <div className="flex items-baseline justify-between gap-3">
                      <Link href={`/app/finance/accounts?id=${a.id}&${q}`} className="font-semibold hover:underline">
                        {a.name}
                      </Link>
                      <span className={cn('whitespace-nowrap font-bold tabular-nums', a.closing < 0 && 'text-danger-text')}>{acct(a.closing)}</span>
                    </div>
                    <p className="mt-0.5 text-xs tabular-nums text-muted">
                      Awal {acct(a.opening)} · masuk {rp(a.inflow)} · keluar {rp(a.outflow)}
                    </p>
                  </li>
                ))}
              </ul>
              {cf.data.accounts.some((a) => a.closing < 0) && (
                <p className="border-t border-border px-4 py-2.5 text-xs font-semibold text-warning-text">
                  Saldo negatif biasanya berarti modal awal atau setoran belum dicatat. Catat lewat jurnal manual (Dr kas / Cr modal).
                </p>
              )}
            </section>
            {cf.data.daily.length > 1 && (
              <section aria-label="Kas bersih per hari" className="rounded-lg border border-border bg-surface p-5">
                <p className="mb-1 text-xs font-bold uppercase tracking-wide text-muted">Kas bersih per hari</p>
                <p className="mb-3 flex gap-4 text-xs text-muted">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-sm" style={{ background: 'var(--chart-pos)' }} aria-hidden /> Masuk lebih besar
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-sm" style={{ background: 'var(--chart-neg)' }} aria-hidden /> Keluar lebih besar
                  </span>
                </p>
                <DailyBars label="Kas bersih per hari" points={cf.data.daily.map((d) => ({ date: d.date, value: d.net }))} />
              </section>
            )}
          </aside>
        </div>
      )}
    </>
  );
}

function GroupRows({ label, total, lines }: { label: string; total: number; lines: CashFlow['lines'] }) {
  return (
    <>
      <tr>
        <th colSpan={4} className="px-5 pb-1 pt-4 text-left text-xs font-bold uppercase tracking-wide text-muted">
          {label}
        </th>
      </tr>
      {lines.length === 0 ? (
        <tr>
          <td colSpan={4} className="px-8 py-1.5 text-muted">
            Tidak ada
          </td>
        </tr>
      ) : (
        lines.map((l) => (
          <tr key={l.key} className="hover:bg-surface-2">
            <td className="py-1.5 pl-8 pr-3">
              {l.label} <span className="text-xs text-muted">· {l.count} transaksi</span>
            </td>
            <td className="hidden whitespace-nowrap px-3 py-1.5 text-right tabular-nums text-muted md:table-cell">{l.inflow ? rp(l.inflow) : ''}</td>
            <td className="hidden whitespace-nowrap px-3 py-1.5 text-right tabular-nums text-muted md:table-cell">{l.outflow ? rp(l.outflow) : ''}</td>
            <td className="whitespace-nowrap px-5 py-1.5 text-right tabular-nums">{acct(l.net)}</td>
          </tr>
        ))
      )}
      <tr className="border-t border-border">
        <td className="py-2 pl-5 pr-3 font-semibold">Kas bersih {label.replace('Arus kas dari ', '')}</td>
        <td className="hidden md:table-cell" />
        <td className="hidden md:table-cell" />
        <td className={cn('whitespace-nowrap px-5 py-2 text-right font-semibold tabular-nums', total < 0 && 'text-danger-text')}>{acct(total)}</td>
      </tr>
    </>
  );
}
