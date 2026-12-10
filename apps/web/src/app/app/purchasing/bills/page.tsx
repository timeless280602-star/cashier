'use client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowUpRight, Banknote, FileText, Undo2 } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useRef, useState } from 'react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { AGING, BILL_STATUS, digits, jno, moneyInput, today, type Aging, type Bill, type BillDetail } from '@/lib/finance';
import { can, useMe, useRevealOnNarrow } from '@/lib/hooks';
import { newKey, rp } from '@/lib/sales';
import { daysUntil, fmtDate, fmtTime } from '@/lib/stock';
import { CashAccountSelect, errorText, Progress, useCashAccounts, useMoneyRefresh, useSuppliers } from '@/components/money/common';
import { Segmented } from '@/components/money/tabs';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';
import { Badge, EmptyState, ErrorState, Skeleton, TableSkeleton } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

type View = 'open' | 'paid' | '';

/** Colour per aging bucket: older debt reads hotter. */
const BUCKET_TONE: Record<string, string> = {
  current: 'bg-shell',
  d1_30: 'bg-warning',
  d31_60: 'bg-copper',
  d61_90: 'bg-danger/80',
  d90_plus: 'bg-danger',
};

export default function BillsPage() {
  return (
    <Suspense>
      <Bills />
    </Suspense>
  );
}

function Bills() {
  const sp = useSearchParams();
  const [view, setView] = useState<View>('open');
  const [supplierId, setSupplierId] = useState('');
  const suppliers = useSuppliers();
  const aging = useQuery({ queryKey: ['aging'], queryFn: () => api.get<Aging>('/purchasing/aging') });
  const list = useQuery({
    queryKey: ['bills', view, supplierId],
    queryFn: () => api.get<{ today: string; items: Bill[] }>(`/purchasing/bills?${new URLSearchParams({ ...(view ? { status: view } : {}), ...(supplierId ? { supplierId } : {}) })}`),
    placeholderData: (p) => p,
  });
  const [sel, setSel] = useState<string | null>(sp.get('id'));
  const panelRef = useRevealOnNarrow<HTMLDivElement>(sel);

  return (
    <>
      <AgingStrip aging={aging.data} loading={aging.isLoading} onSupplier={(id) => { setSupplierId(id); setView('open'); }} />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Segmented<View>
          label="Status tagihan"
          value={view}
          onChange={setView}
          options={[
            ['open', 'Belum lunas'],
            ['paid', 'Lunas'],
            ['', 'Semua'],
          ]}
        />
        <Select className="h-10 w-56" aria-label="Filter pemasok" value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
          <option value="">Semua pemasok</option>
          {(suppliers.data ?? []).map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </Select>
      </div>
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_420px]">
        <div className="overflow-hidden rounded-lg border border-border bg-surface">
          {list.isLoading ? (
            <TableSkeleton cols={5} />
          ) : list.error ? (
            <ErrorState message={list.error.message} onRetry={() => list.refetch()} />
          ) : !list.data?.items.length ? (
            <EmptyState
              icon={<FileText className="h-8 w-8" />}
              title={view === 'open' ? 'Tidak ada tagihan terbuka' : 'Belum ada tagihan'}
              body="Tagihan muncul otomatis dari penerimaan barang tempo dan biaya yang dibayar belakangan."
            />
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-surface-2 text-left text-xs text-muted">
                  <th className="px-4 py-2.5 font-semibold">Tagihan</th>
                  <th className="px-3 py-2.5 font-semibold">Pemasok</th>
                  <th className="px-3 py-2.5 font-semibold">Jatuh tempo</th>
                  <th className="hidden px-3 py-2.5 font-semibold md:table-cell">Status</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Sisa</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {list.data.items.map((b) => {
                  const settled = b.status === 'paid' || b.status === 'void';
                  const left = daysUntil(b.dueOn);
                  return (
                    <tr key={b.id} className={cn('cursor-pointer', sel === b.id ? 'bg-select' : 'hover:bg-surface-2')} onClick={() => setSel(b.id)}>
                      <td className={cn('px-4 py-2.5', sel === b.id && 'shadow-[inset_3px_0_0_var(--copper)]')}>
                        <button
                          className="font-mono font-semibold hover:underline"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSel(b.id);
                          }}
                        >
                          {b.number}
                        </button>
                        <p className="text-xs text-muted">{b.sourceType === 'receipt' ? 'Penerimaan barang' : 'Biaya'}</p>
                      </td>
                      <td className="px-3 py-2.5">
                        <p className="font-semibold">{b.supplier.name}</p>
                        {b.reference && <p className="text-xs text-muted">No. pemasok {b.reference}</p>}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5">
                        <p>{fmtDate(b.dueOn)}</p>
                        {!settled && (
                          <p className={cn('text-xs font-semibold', b.overdue ? 'text-danger-text' : left <= 3 ? 'text-warning-text' : 'text-muted')}>
                            {b.overdue ? `Telat ${b.daysLate} hari` : left === 0 ? 'Hari ini' : `${left} hari lagi`}
                          </p>
                        )}
                      </td>
                      <td className="hidden px-3 py-2.5 md:table-cell">
                        <Badge tone={b.overdue ? 'danger' : BILL_STATUS[b.status][1]}>{b.overdue ? 'Lewat jatuh tempo' : BILL_STATUS[b.status][0]}</Badge>
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-right tabular-nums">
                        <p className="font-semibold">{rp(b.open)}</p>
                        {b.open !== b.total && <p className="text-xs text-muted">dari {rp(b.total)}</p>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
        <div ref={panelRef} className="scroll-mt-4 xl:sticky xl:top-4">
          {sel ? (
            <BillPanel id={sel} />
          ) : (
            <div className="hidden rounded-lg border border-dashed border-border p-6 text-sm text-muted xl:block">
              Pilih tagihan untuk melihat asalnya, riwayat pembayaran, dan mencatat pembayaran.
            </div>
          )}
        </div>
      </div>
    </>
  );
}

/** One ribbon for the whole payable: how much is owed and how old it is. */
function AgingStrip({ aging, loading, onSupplier }: { aging?: Aging; loading: boolean; onSupplier: (id: string) => void }) {
  if (loading) return <Skeleton className="mb-5 h-28 w-full" />;
  if (!aging) return null;
  const late = aging.total - aging.buckets.current;
  return (
    <section aria-label="Umur hutang" className="mb-5 grid gap-5 rounded-lg border border-border bg-surface p-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,340px)]">
      <div className="min-w-0">
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <p className="text-xs font-bold uppercase tracking-wide text-muted">Hutang ke pemasok</p>
          {late > 0 && <p className="text-xs font-semibold text-danger-text">{rp(late)} lewat jatuh tempo</p>}
        </div>
        <p className="mt-1 text-[28px] font-bold leading-none tabular-nums">{rp(aging.total)}</p>
        <div className="mt-3 flex h-3 w-full overflow-hidden rounded-full bg-surface-2" aria-hidden>
          {AGING.map(([k]) =>
            aging.buckets[k] > 0 ? <div key={k} className={cn('h-full', BUCKET_TONE[k])} style={{ width: `${(aging.buckets[k] / aging.total) * 100}%` }} /> : null,
          )}
        </div>
        <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-xs sm:grid-cols-5">
          {AGING.map(([k, label]) => (
            <div key={k}>
              <dt className="flex items-center gap-1.5 text-muted">
                <span className={cn('h-2 w-2 rounded-full', BUCKET_TONE[k])} aria-hidden />
                {label}
              </dt>
              <dd className={cn('mt-0.5 font-semibold tabular-nums', aging.buckets[k] === 0 && 'text-muted')}>{rp(aging.buckets[k])}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="min-w-0 lg:border-l lg:border-border lg:pl-5">
        <p className="mb-2 text-xs font-bold uppercase tracking-wide text-muted">Per pemasok</p>
        {aging.suppliers.length === 0 ? (
          <p className="text-sm text-muted">Tidak ada hutang terbuka.</p>
        ) : (
          <ul className="space-y-1">
            {aging.suppliers.slice(0, 3).map((s) => {
              const lateS = s.total - s.buckets.current;
              return (
                <li key={s.supplierId}>
                  <button className="flex w-full items-baseline justify-between gap-3 rounded-md px-2 py-1 text-left text-sm hover:bg-surface-2" onClick={() => onSupplier(s.supplierId)}>
                    <span className="min-w-0">
                      <span className="block truncate font-semibold">{s.name}</span>
                      <span className={cn('block text-xs', lateS > 0 ? 'font-semibold text-danger-text' : 'text-muted')}>
                        {lateS > 0 ? `${rp(lateS)} lewat jatuh tempo` : s.nextDue ? `Jatuh tempo berikut ${fmtDate(s.nextDue)}` : ''}
                      </span>
                    </span>
                    <span className="whitespace-nowrap font-semibold tabular-nums">{rp(s.total)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}

function BillPanel({ id }: { id: string }) {
  const me = useMe();
  const bill = useQuery({ queryKey: ['bill', id], queryFn: () => api.get<BillDetail>(`/purchasing/bills/${id}`) });
  const [paying, setPaying] = useState(false);
  if (bill.isLoading) return <Skeleton className="h-96 w-full" />;
  if (bill.error || !bill.data) return <ErrorState message={bill.error?.message ?? 'Tagihan tidak ditemukan'} onRetry={() => bill.refetch()} />;
  const b = bill.data;
  const settledPct = b.total ? ((b.paid + b.credited) / b.total) * 100 : 0;
  const manage = can(me.data, 'finance.manage');
  const finance = can(me.data, 'finance.read');
  return (
    <section aria-label={`Detail ${b.number}`} className="overflow-hidden rounded-lg border border-border bg-surface">
      <header className="border-b border-border p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="font-mono text-xs font-semibold text-muted">{b.number}</p>
            <h2 className="text-lg font-bold leading-snug">{b.supplier.name}</h2>
            <p className="text-sm text-muted">
              Terbit {fmtDate(b.issuedOn)} · jatuh tempo{' '}
              <span className={cn(b.overdue && 'font-semibold text-danger-text')}>
                {fmtDate(b.dueOn)}
                {b.overdue ? ` (telat ${b.daysLate} hari)` : ''}
              </span>
            </p>
          </div>
          <Badge tone={b.overdue ? 'danger' : BILL_STATUS[b.status][1]}>{b.overdue ? 'Lewat jatuh tempo' : BILL_STATUS[b.status][0]}</Badge>
        </div>
      </header>
      <dl className="grid grid-cols-2 gap-px border-b border-border bg-border text-sm">
        {[
          ['Total tagihan', b.total],
          ['Sudah dibayar', b.paid],
          ['Dipotong retur', b.credited],
          ['Sisa', b.open],
        ].map(([l, v]) => (
          <div key={l as string} className="bg-surface px-4 py-2.5">
            <dt className="text-xs text-muted">{l}</dt>
            <dd className={cn('font-semibold tabular-nums', l === 'Sisa' && (v as number) > 0 && 'text-lg font-bold')}>{rp(v as number)}</dd>
          </div>
        ))}
      </dl>
      <div className="border-b border-border px-4 py-3">
        <Progress value={settledPct} tone={settledPct >= 100 ? 'success' : 'copper'} label={`Terbayar ${Math.round(settledPct)}%`} />
        {b.source && (
          <p className="mt-2 text-sm">
            <span className="text-muted">Asal: </span>
            {b.source.poId ? (
              <Link href={`/app/purchasing?id=${b.source.poId}`} className="font-semibold text-info-text hover:underline">
                {b.source.label} <ArrowUpRight className="mb-0.5 inline h-3.5 w-3.5" aria-hidden />
              </Link>
            ) : (
              <span className="font-semibold">{b.source.label}</span>
            )}
          </p>
        )}
        {b.reference && <p className="text-sm text-muted">No. faktur pemasok {b.reference}</p>}
      </div>
      {b.open > 0 && b.status !== 'void' && (
        <div className="border-b border-border p-4">
          {manage ? (
            <Button variant="primary" onClick={() => setPaying(true)}>
              <Banknote className="h-4 w-4" /> Catat pembayaran
            </Button>
          ) : (
            <p className="text-sm text-muted">Pembayaran tagihan dicatat oleh pengguna dengan izin kelola keuangan.</p>
          )}
        </div>
      )}
      <div className="border-b border-border p-4">
        <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-muted">Pembayaran</h3>
        {b.payments.length === 0 ? (
          <p className="text-sm text-muted">Belum ada pembayaran.</p>
        ) : (
          <ul className="space-y-2">
            {b.payments.map((p) => (
              <li key={p.id} className="rounded-md border border-border bg-raised px-3 py-2 text-sm">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-mono font-semibold">{p.number}</span>
                  <span className="font-semibold tabular-nums">{rp(p.amount)}</span>
                </div>
                <p className="text-xs text-muted">
                  {fmtDate(p.paidOn)}
                  {p.account ? ` · dari ${p.account.name}` : ''}
                  {p.reference ? ` · ${p.reference}` : ''}
                </p>
                {p.journal &&
                  (finance ? (
                    <Link href={`/app/finance/journals?id=${p.journal.id}`} className="text-xs font-semibold text-info-text hover:underline">
                      Jurnal {jno(p.journal.number)}
                    </Link>
                  ) : (
                    <p className="text-xs text-muted">Jurnal {jno(p.journal.number)}</p>
                  ))}
              </li>
            ))}
          </ul>
        )}
      </div>
      {b.returns.length > 0 && (
        <div className="p-4">
          <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-muted">Retur yang memotong tagihan</h3>
          <ul className="space-y-1 text-sm">
            {b.returns.map((r) => (
              <li key={r.id} className="flex items-baseline justify-between gap-2">
                <span>
                  <Undo2 className="mb-0.5 mr-1 inline h-3.5 w-3.5 text-muted" aria-hidden />
                  <span className="font-mono font-semibold">{r.number}</span> <span className="text-muted">· {r.reason} · {fmtTime(r.createdAt)}</span>
                </span>
                <span className="font-semibold tabular-nums">−{rp(r.total)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {paying && <PayDialog bill={b} onClose={() => setPaying(false)} />}
    </section>
  );
}

function PayDialog({ bill, onClose }: { bill: BillDetail; onClose: () => void }) {
  const refresh = useMoneyRefresh();
  const cash = useCashAccounts();
  const key = useRef(newKey());
  const [amount, setAmount] = useState(moneyInput(String(bill.open)));
  const [accountId, setAccountId] = useState('');
  const [paidOn, setPaidOn] = useState(today());
  const [reference, setReference] = useState('');
  const accounts = cash.data ?? [];
  const account = accountId || accounts.find((a) => a.systemKey === 'BANK')?.id || accounts[0]?.id || '';
  const value = digits(amount);
  const bal = accounts.find((a) => a.id === account)?.balance;
  const save = useMutation({
    mutationFn: () =>
      api.post<{ number: string; bill: BillDetail }>(`/purchasing/bills/${bill.id}/payments`, {
        clientRef: key.current,
        amount: value,
        accountId: account,
        paidOn,
        reference: reference.trim() || null,
      }),
    onSuccess: (r) => {
      toast.success(`${r.number} tercatat`, { description: r.bill.open > 0 ? `${bill.number} sisa ${rp(r.bill.open)}` : `${bill.number} lunas` });
      refresh();
      onClose();
    },
    onError: (e) => toast.error(errorText(e)),
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Bayar ${bill.number}`}
      description={`${bill.supplier.name} · sisa ${rp(bill.open)}. Jurnal: hutang usaha berkurang, kas/bank berkurang.`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Batal
          </Button>
          <Button variant="primary" disabled={!value || value > bill.open || !account} loading={save.isPending} onClick={() => save.mutate()}>
            Catat pembayaran {value ? rp(value) : ''}
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label="Jumlah"
          htmlFor="pay-amount"
          error={value > bill.open ? `Melebihi sisa tagihan ${rp(bill.open)}` : undefined}
          hint={
            value < bill.open ? (
              <button type="button" className="font-semibold text-info-text hover:underline" onClick={() => setAmount(moneyInput(String(bill.open)))}>
                Lunasi {rp(bill.open)}
              </button>
            ) : undefined
          }
        >
          <Input id="pay-amount" inputMode="numeric" value={amount} onChange={(e) => setAmount(moneyInput(e.target.value))} className="tabular-nums" />
        </Field>
        <Field label="Tanggal bayar" htmlFor="pay-date">
          <Input id="pay-date" type="date" value={paidOn} max={today()} onChange={(e) => setPaidOn(e.target.value)} />
        </Field>
        <Field label="Dibayar dari" htmlFor="pay-account" hint={bal !== undefined ? `Saldo ${rp(bal)}` : undefined}>
          <CashAccountSelect id="pay-account" value={account} onChange={setAccountId} accounts={accounts} label="Dibayar dari" />
        </Field>
        <Field label="Referensi (opsional)" htmlFor="pay-ref">
          <Input id="pay-ref" value={reference} maxLength={80} onChange={(e) => setReference(e.target.value)} placeholder="No. transfer" />
        </Field>
      </div>
    </Dialog>
  );
}
