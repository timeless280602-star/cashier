'use client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ChevronDown, Receipt } from 'lucide-react';
import Link from 'next/link';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { addDays, BILL_STATUS, digits, jno, moneyInput, PAYMENT_LABEL, today, type Account, type ExpenseRow, type Payment } from '@/lib/finance';
import { can, useMe } from '@/lib/hooks';
import { newKey, rp } from '@/lib/sales';
import { fmtDate } from '@/lib/stock';
import { CashAccountSelect, errorText, SupplierSelect, useAccounts, useCashAccounts, useMoneyRefresh, useSuppliers } from '@/components/money/common';
import { PeriodBar, rangeTitle, useFinance } from '@/components/money/finance-shell';
import { Segmented } from '@/components/money/tabs';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';
import { Badge, EmptyState, ErrorState, TableSkeleton } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

interface ExpenseList {
  total: number;
  byAccount: { account: { id: string; code: string; name: string }; amount: number }[];
  items: ExpenseRow[];
}

/** Share of each account in the period, as one tall segmented bar (largest first, the rest folded). */
const SHADES = ['var(--chart-pos)', 'var(--chart-neg)', 'var(--chart-3)', 'var(--edge)'];

export default function ExpensesPage() {
  const f = useFinance();
  const me = useMe();
  const [open, setOpen] = useState<string | null>(null);
  const list = useQuery({
    queryKey: ['expenses', f.from, f.to, f.outletId],
    queryFn: () => api.get<ExpenseList>(`/finance/expenses?${new URLSearchParams({ from: f.from, to: f.to, ...(f.outletId ? { outletId: f.outletId } : {}) })}`),
    placeholderData: (p) => p,
  });
  const canRecord = can(me.data, 'finance.expense');
  const top = (list.data?.byAccount ?? []).slice(0, 3);
  const rest = (list.data?.byAccount ?? []).slice(3).reduce((a, x) => a + x.amount, 0);
  const parts = [...top.map((t) => ({ label: t.account?.name ?? '—', amount: t.amount })), ...(rest > 0 ? [{ label: 'Lainnya', amount: rest }] : [])];
  const total = list.data?.total ?? 0;

  return (
    <>
      <PeriodBar />
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_400px]">
        <div className="min-w-0 space-y-4">
          {total > 0 && (
            <section aria-label="Komposisi biaya" className="rounded-lg border border-border bg-surface p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="text-xs font-bold uppercase tracking-wide text-muted">Biaya {rangeTitle(f)}</p>
                <p className="text-xl font-bold">{rp(total)}</p>
              </div>
              <div
                className="mt-3 flex h-3 w-full gap-0.5"
                role="img"
                aria-label={parts.map((p) => `${p.label} ${rp(p.amount)} (${Math.round((p.amount / total) * 100)}%)`).join(', ')}
              >
                {parts.map((p, i) => (
                  <div key={p.label} className="h-full first:rounded-l last:rounded-r" style={{ width: `${(p.amount / total) * 100}%`, background: SHADES[i] }} title={`${p.label}: ${rp(p.amount)}`} />
                ))}
              </div>
              <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
                {parts.map((p, i) => (
                  <li key={p.label} className="inline-flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-sm" style={{ background: SHADES[i] }} aria-hidden />
                    <span className="text-muted">{p.label}</span> <span className="font-semibold tabular-nums">{rp(p.amount)}</span>
                    <span className="text-muted">· {Math.round((p.amount / total) * 100)}%</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <div className="overflow-hidden rounded-lg border border-border bg-surface">
            {list.isLoading ? (
              <TableSkeleton cols={4} />
            ) : list.error ? (
              <ErrorState message={list.error.message} onRetry={() => list.refetch()} />
            ) : !list.data?.items.length ? (
              <EmptyState icon={<Receipt className="h-8 w-8" />} title="Belum ada biaya di periode ini" body="Catat sewa, listrik, gaji, atau belanja operasional supaya laba rugi lengkap." />
            ) : (
              <ul className="divide-y divide-border">
                {list.data.items.map((e) => (
                  <ExpenseItem key={e.id} e={e} open={open === e.id} onToggle={() => setOpen(open === e.id ? null : e.id)} canVoid={canRecord} />
                ))}
              </ul>
            )}
          </div>
        </div>
        {canRecord && (
          <div className="xl:sticky xl:top-4">
            <ExpenseComposer />
          </div>
        )}
      </div>
    </>
  );
}

function ExpenseItem({ e, open, onToggle, canVoid }: { e: ExpenseRow; open: boolean; onToggle: () => void; canVoid: boolean }) {
  const me = useMe();
  const [voiding, setVoiding] = useState(false);
  const finance = can(me.data, 'finance.read');
  return (
    <li className={cn(e.voided && 'bg-surface-2/50')}>
      <button className="flex w-full items-start justify-between gap-3 px-4 py-3 text-left hover:bg-surface-2" aria-expanded={open} onClick={onToggle}>
        <span className="min-w-0">
          <span className={cn('block font-semibold', e.voided && 'text-muted line-through decoration-1')}>{e.description}</span>
          <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted">
            <span className="font-mono">{e.number}</span>· {fmtDate(e.spentOn)} · {e.account?.name}
            {e.outlet ? ` · ${e.outlet.name}` : ' · Pusat'}
            {e.voided && <Badge>Dibatalkan</Badge>}
            {e.bill && !e.voided && <Badge tone={BILL_STATUS[e.bill.status][1]}>{BILL_STATUS[e.bill.status][0]}</Badge>}
          </span>
        </span>
        <span className="flex items-center gap-2">
          <span className={cn('whitespace-nowrap font-semibold tabular-nums', e.voided && 'text-muted line-through')}>{rp(e.amount)}</span>
          <ChevronDown className={cn('h-4 w-4 text-muted transition-transform', open && 'rotate-180')} aria-hidden />
        </span>
      </button>
      {open && (
        <div className="space-y-2 border-t border-border bg-raised px-4 py-3 text-sm">
          <p>
            <span className="text-muted">Dibayar: </span>
            {PAYMENT_LABEL[e.payment]}
            {e.payAccount ? ` dari ${e.payAccount.name}` : ''}
            {e.supplier ? ` · ${e.supplier.name}` : ''}
            {e.reference ? ` · ref ${e.reference}` : ''}
          </p>
          {e.bill && (
            <p>
              <span className="text-muted">Tagihan: </span>
              <Link href={`/app/purchasing/bills?id=${e.bill.id}`} className="font-semibold text-info-text hover:underline">
                {e.bill.number}
              </Link>
            </p>
          )}
          <p className="text-muted">
            Jurnal{' '}
            {finance ? (
              <Link href={`/app/finance/journals?id=${e.journal.id}`} className="font-semibold text-info-text hover:underline">
                {jno(e.journal.number)}
              </Link>
            ) : (
              jno(e.journal.number)
            )}
            {e.voided?.journal && (
              <>
                {' '}
                · dibalik{' '}
                {finance ? (
                  <Link href={`/app/finance/journals?id=${e.voided.journal.id}`} className="font-semibold text-info-text hover:underline">
                    {jno(e.voided.journal.number)}
                  </Link>
                ) : (
                  jno(e.voided.journal.number)
                )}
              </>
            )}
            {e.voided?.reason ? ` · ${e.voided.reason}` : ''}
          </p>
          {!e.voided && canVoid && (
            <Button size="sm" variant="danger" onClick={() => setVoiding(true)}>
              Batalkan biaya
            </Button>
          )}
        </div>
      )}
      {voiding && <VoidDialog e={e} onClose={() => setVoiding(false)} />}
    </li>
  );
}

function VoidDialog({ e, onClose }: { e: ExpenseRow; onClose: () => void }) {
  const refresh = useMoneyRefresh();
  const [reason, setReason] = useState('');
  const save = useMutation({
    mutationFn: () => api.post(`/finance/expenses/${e.id}/void`, { reason: reason.trim() }),
    onSuccess: () => {
      toast.success(`${e.number} dibatalkan dengan jurnal pembalik`);
      refresh();
      onClose();
    },
    onError: (x) => toast.error(errorText(x)),
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Batalkan ${e.number}?`}
      description="Jurnalnya tidak dihapus; jurnal pembalik dibuat. Biaya tempo hanya bisa dibatalkan selama tagihannya belum dibayar."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Kembali
          </Button>
          <Button variant="danger" disabled={reason.trim().length < 3} loading={save.isPending} onClick={() => save.mutate()}>
            Batalkan biaya
          </Button>
        </>
      }
    >
      <Field label="Alasan" htmlFor="void-reason">
        <Input id="void-reason" value={reason} maxLength={200} onChange={(x) => setReason(x.target.value)} placeholder="mis. Tercatat dua kali" />
      </Field>
    </Dialog>
  );
}

const EXPENSE_GROUPS: [Account['type'], string][] = [
  ['expense', 'Beban operasional'],
  ['cogs', 'HPP'],
  ['other_expense', 'Beban lain'],
  ['asset', 'Aset (peralatan, dibayar di muka)'],
];

/** Always-open form: most expenses are entered in a row, one after another. */
function ExpenseComposer() {
  const me = useMe();
  const f = useFinance();
  const accounts = useAccounts();
  const cash = useCashAccounts();
  const suppliers = useSuppliers();
  const refresh = useMoneyRefresh();
  const key = useRef(newKey());
  const outlets = me.data?.tenant?.outlets ?? [];
  const allOutlets = !!me.data?.tenant?.allOutlets;
  const [accountId, setAccountId] = useState('');
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [spentOn, setSpentOn] = useState(today());
  const [outletId, setOutletId] = useState<string | null>(null);
  const [payment, setPayment] = useState<Payment>('cash');
  const [payAccountId, setPayAccountId] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [dueOn, setDueOn] = useState('');
  const [reference, setReference] = useState('');
  const outlet = outletId ?? (f.outletId || (allOutlets ? '' : (outlets[0]?.id ?? '')));
  const usable = (accounts.data ?? []).filter((a) => a.status === 'active' && !a.isCash && !a.autoOnly && EXPENSE_GROUPS.some(([t]) => t === a.type));
  const cashList = (cash.data ?? []).filter((a) => (payment === 'bank' ? a.systemKey !== 'CASH' && a.systemKey !== 'PETTY_CASH' : a.systemKey !== 'BANK' && a.systemKey !== 'GATEWAY'));
  const payAcc = payAccountId || cashList.find((a) => a.systemKey === (payment === 'bank' ? 'BANK' : 'CASH'))?.id || cashList[0]?.id || '';
  const value = digits(amount);
  const ready = accountId && description.trim().length >= 2 && value > 0 && (payment === 'payable' ? !!supplierId : !!payAcc);
  const save = useMutation({
    mutationFn: () =>
      api.post<{ id: string; number: string }>('/finance/expenses', {
        clientRef: key.current,
        outletId: outlet || null,
        accountId,
        spentOn,
        amount: value,
        description: description.trim(),
        payment,
        payAccountId: payment === 'payable' ? null : payAcc,
        supplierId: supplierId || null,
        dueOn: payment === 'payable' && dueOn ? dueOn : null,
        reference: reference.trim() || null,
      }),
    onSuccess: (r) => {
      toast.success(`${r.number} tercatat`, { description: `${description.trim()} · ${rp(value)}${payment === 'payable' ? ' · masuk tagihan' : ''}` });
      refresh();
      key.current = newKey();
      setDescription('');
      setAmount('');
      setReference('');
    },
    onError: (e) => toast.error(errorText(e)),
  });
  return (
    <section aria-label="Catat biaya" className="rounded-lg border border-border bg-surface">
      <h2 className="border-b border-border px-4 py-3 font-bold">Catat biaya</h2>
      <div className="space-y-3 p-4">
        <Field label="Akun biaya" htmlFor="exp-account">
          <Select id="exp-account" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
            <option value="">Pilih akun…</option>
            {EXPENSE_GROUPS.map(([t, label]) => {
              const g = usable.filter((a) => a.type === t);
              return g.length ? (
                <optgroup key={t} label={label}>
                  {g.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </optgroup>
              ) : null;
            })}
          </Select>
        </Field>
        <Field label="Keterangan" htmlFor="exp-desc">
          <Input id="exp-desc" value={description} maxLength={200} onChange={(e) => setDescription(e.target.value)} placeholder="mis. Token listrik Desember" />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Jumlah" htmlFor="exp-amount">
            <Input id="exp-amount" inputMode="numeric" className="tabular-nums" value={amount} onChange={(e) => setAmount(moneyInput(e.target.value))} placeholder="0" />
          </Field>
          <Field label="Tanggal" htmlFor="exp-date">
            <Input id="exp-date" type="date" value={spentOn} max={today()} onChange={(e) => setSpentOn(e.target.value)} />
          </Field>
        </div>
        {(outlets.length > 1 || allOutlets) && (
          <Field label="Dibebankan ke" htmlFor="exp-outlet">
            <Select id="exp-outlet" value={outlet} onChange={(e) => setOutletId(e.target.value)}>
              {allOutlets && <option value="">Kantor pusat (semua outlet)</option>}
              {outlets.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <div>
          <p className="mb-1.5 text-sm font-semibold">Dibayar dengan</p>
          <Segmented<Payment>
            label="Dibayar dengan"
            value={payment}
            onChange={(p) => {
              setPayment(p);
              setPayAccountId('');
            }}
            options={[
              ['cash', 'Tunai'],
              ['bank', 'Bank'],
              ['payable', 'Tempo'],
            ]}
          />
        </div>
        {payment === 'payable' ? (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Pemasok" htmlFor="exp-supplier">
              <SupplierSelect id="exp-supplier" value={supplierId} onChange={setSupplierId} suppliers={suppliers.data ?? []} />
            </Field>
            <Field label="Jatuh tempo" htmlFor="exp-due" hint="Kosong = tempo pemasok">
              <Input id="exp-due" type="date" value={dueOn} min={spentOn} onChange={(e) => setDueOn(e.target.value)} placeholder={addDays(spentOn, 14)} />
            </Field>
          </div>
        ) : (
          <Field label="Dari akun" htmlFor="exp-pay">
            <CashAccountSelect id="exp-pay" value={payAcc} onChange={setPayAccountId} accounts={cashList} />
          </Field>
        )}
        <Field label="No. nota / referensi (opsional)" htmlFor="exp-ref">
          <Input id="exp-ref" value={reference} maxLength={60} onChange={(e) => setReference(e.target.value)} />
        </Field>
        <Button variant="primary" className="w-full" disabled={!ready} loading={save.isPending} onClick={() => save.mutate()}>
          Simpan biaya {value ? rp(value) : ''}
        </Button>
      </div>
    </section>
  );
}
