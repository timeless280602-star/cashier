'use client';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, ChevronDown, Printer } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '@/lib/api';
import { acct, ACCOUNT_TYPE, today, type AccountType, type BalanceSheet, type BsRow } from '@/lib/finance';
import { useMe } from '@/lib/hooks';
import { rp } from '@/lib/sales';
import { fmtDate } from '@/lib/stock';
import { useFinance } from '@/components/money/finance-shell';
import { ExportMenu } from '@/components/insight/export-menu';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ErrorState, Skeleton } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

interface Trial {
  asOf: string;
  rows: { id: string; code: string; name: string; type: AccountType; debit: number; credit: number }[];
  debit: number;
  credit: number;
  balanced: boolean;
}

export default function BalanceSheetPage() {
  const f = useFinance();
  const me = useMe();
  const [asOf, setAsOf] = useState(f.to);
  const [trialOpen, setTrialOpen] = useState(false);
  const bs = useQuery({ queryKey: ['balance-sheet', asOf], queryFn: () => api.get<BalanceSheet>(`/finance/reports/balance-sheet?asOf=${asOf}`), placeholderData: (p) => p });
  const tb = useQuery({ queryKey: ['trial-balance', asOf], queryFn: () => api.get<Trial>(`/finance/reports/trial-balance?asOf=${asOf}`), enabled: trialOpen });
  const ledger = (id: string) => `/app/finance/accounts?id=${id}&from=${asOf.slice(0, 4)}-01-01&to=${asOf}`;

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <label htmlFor="bs-asof" className="text-sm font-semibold">
          Posisi per
        </label>
        <Input id="bs-asof" type="date" className="h-10 w-44" value={asOf} max={today()} onChange={(e) => e.target.value && setAsOf(e.target.value)} />
        <Button size="sm" variant="ghost" onClick={() => setAsOf(today())}>
          Hari ini
        </Button>
        <Button size="sm" variant="ghost" className="ml-auto" onClick={() => window.print()}>
          <Printer className="h-4 w-4" /> Cetak
        </Button>
        <ExportMenu params={{ asOf, report: 'balance-sheet' }} disabled={!bs.data} />
      </div>
      {bs.isLoading ? (
        <Skeleton className="h-[420px] w-full" />
      ) : bs.error || !bs.data ? (
        <ErrorState message={bs.error?.message ?? 'Gagal memuat'} onRetry={() => bs.refetch()} />
      ) : (
        <>
          <section aria-label="Neraca" className="overflow-hidden rounded-lg border border-border bg-surface">
            <header className="flex flex-wrap items-end justify-between gap-3 border-b border-border px-5 py-4">
              <div>
                <p className="text-xs font-bold uppercase tracking-wide text-muted">Neraca</p>
                <h2 className="text-lg font-bold">{me.data?.tenant?.name}</h2>
                <p className="text-sm text-muted">Per {fmtDate(bs.data.asOf)}</p>
              </div>
              <p className={cn('inline-flex items-center gap-1.5 text-sm font-semibold', bs.data.balanced ? 'text-success-text' : 'text-danger-text')} role={bs.data.balanced ? undefined : 'alert'}>
                {bs.data.balanced ? <CheckCircle2 className="h-4 w-4" aria-hidden /> : <AlertTriangle className="h-4 w-4" aria-hidden />}
                {bs.data.balanced ? 'Seimbang: aset = kewajiban + ekuitas' : 'Tidak seimbang'}
              </p>
            </header>
            <div className="grid lg:grid-cols-2 lg:divide-x lg:divide-border">
              <Side title="Aset" rows={bs.data.assets.items} total={bs.data.assets.total} totalLabel="Total aset" ledger={ledger} />
              <div>
                <Side title="Kewajiban" rows={bs.data.liabilities.items} total={bs.data.liabilities.total} totalLabel="Total kewajiban" ledger={ledger} />
                <Side
                  title="Ekuitas"
                  rows={bs.data.equity.items}
                  extra={{ label: 'Laba ditahan & laba berjalan', amount: bs.data.equity.earnings }}
                  total={bs.data.equity.total}
                  totalLabel="Total ekuitas"
                  ledger={ledger}
                />
                <div className="flex justify-between border-t-2 border-text bg-surface-2 px-5 py-2.5 font-bold">
                  <span>Total kewajiban & ekuitas</span>
                  <span className="tabular-nums">{acct(bs.data.liabilities.total + bs.data.equity.total)}</span>
                </div>
              </div>
            </div>
          </section>

          {bs.data.checks.length > 0 && (
            <section aria-label="Cek silang" className="mt-5 rounded-lg border border-border bg-surface p-5">
              <h3 className="text-xs font-bold uppercase tracking-wide text-muted">Cek silang dengan buku pembantu</h3>
              <p className="mt-1 text-sm text-muted">Saldo jurnal dibandingkan dengan kartu stok dan daftar tagihan. Harus sama persis.</p>
              <ul className="mt-3 divide-y divide-border">
                {bs.data.checks.map((c) => (
                  <li key={c.key} className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm">
                    <span className="inline-flex items-center gap-2">
                      {c.ok ? <CheckCircle2 className="h-4 w-4 text-success-text" aria-label="Cocok" /> : <AlertTriangle className="h-4 w-4 text-danger-text" aria-label="Selisih" />}
                      {c.label}
                    </span>
                    <span className="tabular-nums text-muted">
                      Jurnal <span className="font-semibold text-text">{rp(c.journal)}</span> · sumber <span className="font-semibold text-text">{rp(c.source)}</span>
                      {!c.ok && <span className="ml-2 font-semibold text-danger-text">selisih {rp(c.journal - c.source)}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section aria-label="Neraca saldo" className="mt-5 overflow-hidden rounded-lg border border-border bg-surface">
            <button className="flex w-full items-center justify-between px-5 py-3 text-left" aria-expanded={trialOpen} onClick={() => setTrialOpen((o) => !o)}>
              <span>
                <span className="text-xs font-bold uppercase tracking-wide text-muted">Neraca saldo</span>
                <span className="ml-3 text-sm text-muted">Saldo debit/kredit semua akun per {fmtDate(asOf)}</span>
              </span>
              <ChevronDown className={cn('h-4 w-4 text-muted transition-transform', trialOpen && 'rotate-180')} aria-hidden />
            </button>
            {trialOpen &&
              (tb.isLoading ? (
                <Skeleton className="h-40 w-full" />
              ) : tb.data ? (
                <table className="w-full border-t border-border text-sm">
                  <thead>
                    <tr className="bg-surface-2 text-xs text-muted">
                      <th className="px-5 py-2 text-left font-semibold">Akun</th>
                      <th className="hidden px-3 py-2 text-left font-semibold sm:table-cell">Jenis</th>
                      <th className="px-3 py-2 text-right font-semibold">Debit</th>
                      <th className="px-5 py-2 text-right font-semibold">Kredit</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {tb.data.rows.map((r) => (
                      <tr key={r.id}>
                        <td className="px-5 py-1.5">
                          <Link href={ledger(r.id)} className="hover:underline">
                            <span className="mr-2 font-mono text-xs text-muted">{r.code}</span>
                            {r.name}
                          </Link>
                        </td>
                        <td className="hidden px-3 py-1.5 text-muted sm:table-cell">{ACCOUNT_TYPE[r.type]}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{r.debit ? rp(r.debit) : ''}</td>
                        <td className="px-5 py-1.5 text-right tabular-nums">{r.credit ? rp(r.credit) : ''}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t-2 border-text bg-surface-2 font-bold">
                      <td className="px-5 py-2">{tb.data.balanced ? 'Total (seimbang)' : 'Total (TIDAK seimbang)'}</td>
                      <td className="hidden sm:table-cell" />
                      <td className="px-3 py-2 text-right tabular-nums">{rp(tb.data.debit)}</td>
                      <td className="px-5 py-2 text-right tabular-nums">{rp(tb.data.credit)}</td>
                    </tr>
                  </tfoot>
                </table>
              ) : null)}
          </section>
        </>
      )}
    </>
  );
}

function Side({ title, rows, total, totalLabel, extra, ledger }: { title: string; rows: BsRow[]; total: number; totalLabel: string; extra?: { label: string; amount: number }; ledger: (id: string) => string }) {
  return (
    <div className="px-5 py-4">
      <h3 className="mb-1 text-xs font-bold uppercase tracking-wide text-muted">{title}</h3>
      <ul>
        {rows.length === 0 && !extra && <li className="py-1.5 text-sm text-muted">Tidak ada saldo</li>}
        {rows.map((r) => (
          <li key={r.id} className="flex items-baseline justify-between gap-3 py-1.5 text-sm">
            <Link href={ledger(r.id)} className="min-w-0 truncate hover:underline">
              <span className="mr-2 font-mono text-xs text-muted">{r.code}</span>
              {r.name}
            </Link>
            <span className={cn('whitespace-nowrap tabular-nums', r.amount < 0 && 'text-danger-text')}>{acct(r.amount)}</span>
          </li>
        ))}
        {extra && (
          <li className="flex items-baseline justify-between gap-3 py-1.5 text-sm">
            <span className="italic text-muted">{extra.label}</span>
            <span className="whitespace-nowrap tabular-nums">{acct(extra.amount)}</span>
          </li>
        )}
      </ul>
      <div className="mt-1 flex justify-between border-t border-border pt-2 text-sm font-semibold">
        <span>{totalLabel}</span>
        <span className="tabular-nums">{acct(total)}</span>
      </div>
    </div>
  );
}
