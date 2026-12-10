'use client';
import { useQuery } from '@tanstack/react-query';
import { Printer } from 'lucide-react';
import Link from 'next/link';
import { api } from '@/lib/api';
import { acct, delta, periodLabel, type Pnl, type PnlSection } from '@/lib/finance';
import { useMe } from '@/lib/hooks';
import { rp } from '@/lib/sales';
import { DailyBars } from '@/components/money/charts';
import { PeriodBar, rangeQuery, rangeTitle, useFinance } from '@/components/money/finance-shell';
import { Button } from '@/components/ui/button';
import { ExportMenu } from '@/components/insight/export-menu';
import { ErrorState, Skeleton } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

/** Laba rugi: a printed-statement layout with the previous period beside it. */
export default function ProfitLossPage() {
  const f = useFinance();
  const me = useMe();
  const pnl = useQuery({
    queryKey: ['pnl', f.from, f.to, f.outletId],
    queryFn: () => api.get<Pnl>(`/finance/reports/profit-loss?${rangeQuery(f)}`),
    placeholderData: (p) => p,
  });
  const outlet = me.data?.tenant?.outlets.find((o) => o.id === f.outletId)?.name;
  return (
    <>
      <PeriodBar>
        <Button size="sm" variant="ghost" onClick={() => window.print()}>
          <Printer className="h-4 w-4" /> Cetak
        </Button>
        <ExportMenu params={{ from: f.from, to: f.to, outletId: f.outletId || undefined, report: 'profit-loss' }} disabled={!pnl.data} />
      </PeriodBar>
      {pnl.isLoading ? (
        <Skeleton className="h-[480px] w-full" />
      ) : pnl.error || !pnl.data ? (
        <ErrorState message={pnl.error?.message ?? 'Gagal memuat'} onRetry={() => pnl.refetch()} />
      ) : (
        <Statement p={pnl.data} title={`${me.data?.tenant?.name ?? ''}${outlet ? ` · ${outlet}` : ''}`} period={rangeTitle(f)} />
      )}
    </>
  );
}

function Statement({ p, title, period }: { p: Pnl; title: string; period: string }) {
  const net = p.net;
  const d = delta(net.amount, net.prev);
  const gm = p.salesNet > 0 ? Math.round((p.gross.amount / p.salesNet) * 1000) / 10 : null;
  const nm = p.salesNet > 0 ? Math.round((net.amount / p.salesNet) * 1000) / 10 : null;
  const prevLabel = periodLabel(p.previous.from, p.previous.to);
  const [revenue, cogs, expense, other] = p.sections as [PnlSection, PnlSection, PnlSection, PnlSection];
  return (
    <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
      <section aria-label="Laporan laba rugi" className="overflow-hidden rounded-lg border border-border bg-surface">
        <header className="border-b border-border px-5 py-4">
          <p className="text-xs font-bold uppercase tracking-wide text-muted">Laporan laba rugi</p>
          <h2 className="text-lg font-bold">{title}</h2>
          <p className="text-sm text-muted">{period}</p>
        </header>
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border bg-surface-2 text-xs text-muted">
              <th className="px-5 py-2 text-left font-semibold">Akun</th>
              <th className="px-3 py-2 text-right font-semibold">Periode ini</th>
              <th className="hidden px-3 py-2 text-right font-semibold sm:table-cell" title={prevLabel}>
                Periode lalu
              </th>
              <th className="hidden w-20 px-5 py-2 text-right font-semibold md:table-cell">Δ</th>
            </tr>
          </thead>
          <tbody>
            <Section s={revenue} p={p} />
            <Section s={cogs} p={p} cost />
            <Total label={p.gross.label} amount={p.gross.amount} prev={p.gross.prev} />
            <Section s={expense} p={p} cost />
            <Total label={p.operating.label} amount={p.operating.amount} prev={p.operating.prev} />
            {other.accounts.length > 0 && (
              <>
                <Section s={other} p={p} />
              </>
            )}
            <Total label={p.net.label} amount={p.net.amount} prev={p.net.prev} grand />
          </tbody>
        </table>
        <p className="border-t border-border px-5 py-3 text-xs text-muted">
          Periode lalu: {prevLabel}. Angka dalam kurung berarti mengurangi. Klik akun untuk melihat buku besarnya.
        </p>
      </section>

      <aside className="space-y-4 xl:sticky xl:top-4">
        <section aria-label="Ringkasan" className="rounded-lg border border-border bg-surface p-5">
          <p className="text-xs font-bold uppercase tracking-wide text-muted">Laba bersih</p>
          <p className={cn('mt-1 text-[40px] font-bold leading-none', net.amount < 0 && 'text-danger-text')}>{acct(net.amount)}</p>
          {d !== null && (
            <p className={cn('mt-2 text-sm font-semibold', d >= 0 ? 'text-success-text' : 'text-danger-text')}>
              {d >= 0 ? '▲' : '▼'} {Math.abs(d).toLocaleString('id-ID')}% <span className="font-normal text-muted">vs {prevLabel}</span>
            </p>
          )}
          <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 border-t border-border pt-4 text-sm">
            <div>
              <dt className="text-xs text-muted">Penjualan bersih</dt>
              <dd className="font-semibold tabular-nums">{rp(p.salesNet)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Food cost (HPP ÷ penjualan)</dt>
              <dd className={cn('font-semibold tabular-nums', p.foodCostPct !== null && p.foodCostPct > 35 && 'text-warning-text')}>
                {p.foodCostPct === null ? '—' : `${p.foodCostPct.toLocaleString('id-ID')}%`}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Margin kotor</dt>
              <dd className="font-semibold tabular-nums">{gm === null ? '—' : `${gm.toLocaleString('id-ID')}%`}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Margin bersih</dt>
              <dd className={cn('font-semibold tabular-nums', nm !== null && nm < 0 && 'text-danger-text')}>{nm === null ? '—' : `${nm.toLocaleString('id-ID')}%`}</dd>
            </div>
          </dl>
        </section>
        {p.series.length > 1 && (
          <section aria-label="Laba bersih harian" className="rounded-lg border border-border bg-surface p-5">
            <p className="mb-3 text-xs font-bold uppercase tracking-wide text-muted">Laba bersih per hari</p>
            <DailyBars
              label="Laba bersih per hari"
              points={p.series.map((s) => ({
                date: s.date,
                value: s.net,
                detail: [
                  ['Pendapatan', s.revenue],
                  ['HPP', s.cogs],
                  ['Beban', s.expense],
                ],
              }))}
            />
          </section>
        )}
      </aside>
    </div>
  );
}

function Section({ s, p, cost }: { s: PnlSection; p: Pnl; cost?: boolean }) {
  const q = new URLSearchParams({ from: p.period.from, to: p.period.to }).toString();
  return (
    <>
      <tr>
        <th colSpan={4} className="px-5 pb-1 pt-4 text-left text-xs font-bold uppercase tracking-wide text-muted">
          {s.label}
        </th>
      </tr>
      {s.accounts.length === 0 ? (
        <tr>
          <td colSpan={4} className="px-5 py-1.5 text-muted">
            Belum ada transaksi
          </td>
        </tr>
      ) : (
        s.accounts.map((a) => {
          const d = delta(a.amount, a.prev);
          return (
            <tr key={a.id} className="hover:bg-surface-2">
              <td className="py-1.5 pl-8 pr-3">
                <Link href={`/app/finance/accounts?id=${a.id}&${q}`} className="hover:underline">
                  <span className="mr-2 font-mono text-xs text-muted">{a.code}</span>
                  {a.name}
                </Link>
              </td>
              <td className="whitespace-nowrap px-3 py-1.5 text-right tabular-nums">{acct(a.amount)}</td>
              <td className="hidden whitespace-nowrap px-3 py-1.5 text-right tabular-nums text-muted sm:table-cell">{acct(a.prev)}</td>
              <td className="hidden px-5 py-1.5 text-right text-xs tabular-nums text-muted md:table-cell">{d === null ? '' : `${d > 0 ? '+' : ''}${d.toLocaleString('id-ID')}%`}</td>
            </tr>
          );
        })
      )}
      <tr className="border-t border-border">
        <td className="py-2 pl-5 pr-3 font-semibold">Total {s.label.toLowerCase()}</td>
        <td className="whitespace-nowrap px-3 py-2 text-right font-semibold tabular-nums">{acct(s.total)}</td>
        <td className="hidden whitespace-nowrap px-3 py-2 text-right tabular-nums text-muted sm:table-cell">{acct(s.prev)}</td>
        <td className="hidden px-5 py-2 text-right text-xs md:table-cell">
          <Delta cur={s.total} prev={s.prev} invert={cost} />
        </td>
      </tr>
    </>
  );
}

function Total({ label, amount, prev, grand }: { label: string; amount: number; prev: number; grand?: boolean }) {
  return (
    <tr className={cn('border-y-2', grand ? 'border-text bg-surface-2' : 'border-border')}>
      <td className={cn('py-2.5 pl-5 pr-3 font-bold', grand && 'text-base')}>{label}</td>
      <td className={cn('whitespace-nowrap px-3 py-2.5 text-right font-bold tabular-nums', grand && 'text-base', amount < 0 && 'text-danger-text')}>{acct(amount)}</td>
      <td className="hidden whitespace-nowrap px-3 py-2.5 text-right tabular-nums text-muted sm:table-cell">{acct(prev)}</td>
      <td className="hidden px-5 py-2.5 text-right text-xs md:table-cell">
        <Delta cur={amount} prev={prev} />
      </td>
    </tr>
  );
}

/** Change vs the previous period; for costs a rise is the bad direction. */
function Delta({ cur, prev, invert }: { cur: number; prev: number; invert?: boolean }) {
  const d = delta(cur, prev);
  if (d === null) return null;
  const good = invert ? d <= 0 : d >= 0;
  return (
    <span className={cn('font-semibold tabular-nums', good ? 'text-success-text' : 'text-danger-text')}>
      {d > 0 ? '+' : ''}
      {d.toLocaleString('id-ID')}%
    </span>
  );
}
