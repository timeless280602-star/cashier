'use client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowRight, Building2, CreditCard, Wallet } from 'lucide-react';
import Link from 'next/link';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { acct, digits, jno, moneyInput, today, type CashAccount, type JournalRow } from '@/lib/finance';
import { can, useMe } from '@/lib/hooks';
import { newKey, rp } from '@/lib/sales';
import { fmtDate } from '@/lib/stock';
import { CashAccountSelect, errorText, useCashAccounts, useMoneyRefresh } from '@/components/money/common';
import { useFinance } from '@/components/money/finance-shell';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/input';
import { Badge, ErrorState, Skeleton } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

const ICON: Record<string, typeof Wallet> = { CASH: Wallet, PETTY_CASH: Wallet, BANK: Building2, GATEWAY: CreditCard };

/** Kas & bank: what is in each drawer and account, and money moved between them. */
export default function CashPage() {
  const me = useMe();
  const f = useFinance();
  const cash = useCashAccounts();
  const transfers = useQuery({
    queryKey: ['journals', 'cash_transfer'],
    queryFn: () => api.get<{ items: JournalRow[] }>('/finance/journals?sourceType=cash_transfer&pageSize=15'),
  });
  const total = (cash.data ?? []).reduce((a, c) => a + (c.balance ?? 0), 0);
  const q = new URLSearchParams({ from: f.from, to: f.to }).toString();
  return (
    <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_400px]">
      <div className="min-w-0 space-y-5">
        <section aria-label="Saldo kas dan bank" className="overflow-hidden rounded-lg border border-border bg-surface">
          <header className="flex items-baseline justify-between gap-3 border-b border-border px-5 py-4">
            <div>
              <p className="text-xs font-bold uppercase tracking-wide text-muted">Saldo kas & bank hari ini</p>
              <p className="mt-1 text-[32px] font-bold leading-none">{acct(total)}</p>
            </div>
            <Link href="/app/finance/cash-flow" className="text-sm font-semibold text-info-text hover:underline">
              Arus kas <ArrowRight className="mb-0.5 inline h-3.5 w-3.5" aria-hidden />
            </Link>
          </header>
          {cash.isLoading ? (
            <Skeleton className="h-40 w-full" />
          ) : cash.error ? (
            <ErrorState message={cash.error.message} onRetry={() => cash.refetch()} />
          ) : (
            <ul className="divide-y divide-border">
              {(cash.data ?? []).map((a) => {
                const Icon = ICON[a.systemKey ?? ''] ?? Wallet;
                const bal = a.balance ?? 0;
                return (
                  <li key={a.id}>
                    <Link href={`/app/finance/accounts?id=${a.id}&${q}`} className="flex items-center gap-4 px-5 py-3 hover:bg-surface-2">
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-surface-2 text-muted">
                        <Icon className="h-5 w-5" aria-hidden />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block font-semibold">{a.name}</span>
                        <span className="font-mono text-xs text-muted">{a.code}</span>
                      </span>
                      <span className="text-right">
                        <span className={cn('block text-lg font-bold tabular-nums', bal < 0 && 'text-danger-text')}>{acct(bal)}</span>
                        {bal < 0 && <span className="text-xs font-semibold text-danger-text">minus: catat modal/setoran</span>}
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
        <section aria-label="Riwayat pindah dana" className="overflow-hidden rounded-lg border border-border bg-surface">
          <h2 className="border-b border-border px-5 py-3 text-xs font-bold uppercase tracking-wide text-muted">Pindah dana terakhir</h2>
          {transfers.isLoading ? (
            <Skeleton className="h-24 w-full" />
          ) : !transfers.data?.items.length ? (
            <p className="px-5 py-4 text-sm text-muted">Belum ada. Catat setoran kas ke bank atau pencairan saldo payment gateway di sini.</p>
          ) : (
            <ul className="divide-y divide-border">
              {transfers.data.items.map((j) => (
                <li key={j.id} className="flex items-baseline justify-between gap-3 px-5 py-2.5 text-sm">
                  <span className="min-w-0">
                    <Link href={`/app/finance/journals?id=${j.id}`} className="font-mono text-xs font-semibold text-info-text hover:underline">
                      {jno(j.number)}
                    </Link>
                    <span className="ml-2 text-muted">{fmtDate(j.date)}</span>
                    <span className={cn('block truncate', j.reversed && 'text-muted line-through')}>{j.description}</span>
                  </span>
                  <span className="flex items-center gap-2 whitespace-nowrap">
                    {j.reversed && <Badge>Dibalik</Badge>}
                    <span className="font-semibold tabular-nums">{rp(j.amount)}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
      {can(me.data, 'finance.manage') && cash.data && (
        <div className="xl:sticky xl:top-4">
          <TransferForm accounts={cash.data} />
        </div>
      )}
    </div>
  );
}

function TransferForm({ accounts }: { accounts: CashAccount[] }) {
  const me = useMe();
  const refresh = useMoneyRefresh();
  const key = useRef(newKey());
  const find = (k: string) => accounts.find((a) => a.systemKey === k)?.id ?? '';
  const [fromId, setFromId] = useState(find('CASH') || accounts[0]?.id || '');
  const [toId, setToId] = useState(find('BANK') || accounts[1]?.id || '');
  const [amount, setAmount] = useState('');
  const [fee, setFee] = useState('');
  const [date, setDate] = useState(today());
  const [outletId, setOutletId] = useState('');
  const [note, setNote] = useState('');
  const outlets = me.data?.tenant?.outlets ?? [];
  const value = digits(amount);
  const cost = digits(fee);
  const from = accounts.find((a) => a.id === fromId);
  const preset = (a: string, b: string) => {
    setFromId(find(a));
    setToId(find(b));
  };
  const save = useMutation({
    mutationFn: () =>
      api.post<{ number: number }>('/finance/transfers', { clientRef: key.current, fromAccountId: fromId, toAccountId: toId, amount: value, fee: cost, date, outletId: outletId || null, note: note.trim() || null }),
    onSuccess: (r) => {
      toast.success(`${jno(r.number)} tercatat`, { description: `${rp(value - cost)} masuk${cost ? `, biaya ${rp(cost)}` : ''}` });
      refresh();
      key.current = newKey();
      setAmount('');
      setFee('');
      setNote('');
    },
    onError: (e) => toast.error(errorText(e)),
  });
  const ready = fromId && toId && fromId !== toId && value > 0 && cost < value;
  return (
    <section aria-label="Pindah dana" className="rounded-lg border border-border bg-surface">
      <h2 className="border-b border-border px-4 py-3 font-bold">Pindah dana</h2>
      <div className="space-y-3 p-4">
        <div className="flex flex-wrap gap-2">
          {find('CASH') && find('BANK') && (
            <Button size="sm" variant="ghost" onClick={() => preset('CASH', 'BANK')}>
              Setor kas ke bank
            </Button>
          )}
          {find('GATEWAY') && find('BANK') && (
            <Button size="sm" variant="ghost" onClick={() => preset('GATEWAY', 'BANK')}>
              Pencairan gateway
            </Button>
          )}
        </div>
        <Field label="Dari" htmlFor="tf-from" hint={from?.balance !== undefined ? `Saldo ${acct(from.balance)}` : undefined}>
          <CashAccountSelect id="tf-from" value={fromId} onChange={setFromId} accounts={accounts} label="Dari" />
        </Field>
        <Field label="Ke" htmlFor="tf-to" error={fromId === toId ? 'Pilih akun yang berbeda' : undefined}>
          <CashAccountSelect id="tf-to" value={toId} onChange={setToId} accounts={accounts} label="Ke" />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Jumlah keluar" htmlFor="tf-amount">
            <Input id="tf-amount" inputMode="numeric" className="tabular-nums" value={amount} onChange={(e) => setAmount(moneyInput(e.target.value))} placeholder="0" />
          </Field>
          <Field label="Potongan / biaya" htmlFor="tf-fee" error={cost && cost >= value ? 'Harus lebih kecil dari jumlah' : undefined}>
            <Input id="tf-fee" inputMode="numeric" className="tabular-nums" value={fee} onChange={(e) => setFee(moneyInput(e.target.value))} placeholder="0" />
          </Field>
        </div>
        {value > 0 && (
          <p className="rounded-md bg-surface-2 px-3 py-2 text-sm">
            Masuk ke tujuan <span className="font-semibold tabular-nums">{rp(Math.max(0, value - cost))}</span>
            {cost > 0 && <span className="text-muted"> · {rp(cost)} dicatat sebagai biaya payment gateway & bank</span>}
          </p>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Tanggal" htmlFor="tf-date">
            <Input id="tf-date" type="date" value={date} max={today()} onChange={(e) => setDate(e.target.value)} />
          </Field>
          {outlets.length > 0 && (
            <Field label="Outlet" htmlFor="tf-outlet">
              <Select id="tf-outlet" value={outletId} onChange={(e) => setOutletId(e.target.value)}>
                <option value="">Pusat</option>
                {outlets.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
        </div>
        <Field label="Catatan (opsional)" htmlFor="tf-note">
          <Input id="tf-note" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} placeholder="mis. Setoran penjualan Senin" />
        </Field>
        <Button variant="primary" className="w-full" disabled={!ready} loading={save.isPending} onClick={() => save.mutate()}>
          Catat pindah dana
        </Button>
      </div>
    </section>
  );
}
