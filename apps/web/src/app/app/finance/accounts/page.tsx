'use client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Archive, ArchiveRestore, BookOpen, PencilLine, Plus } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { acct, ACCOUNT_TYPE, jno, type Account, type AccountType, type Ledger, type Posting } from '@/lib/finance';
import { can, useMe, useRevealOnNarrow } from '@/lib/hooks';
import { rp } from '@/lib/sales';
import { fmtDate } from '@/lib/stock';
import { errorText, useAccounts, useMoneyRefresh } from '@/components/money/common';
import { PeriodBar, rangeQuery, useFinance } from '@/components/money/finance-shell';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';
import { Badge, EmptyState, ErrorState, Skeleton, TableSkeleton } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

const ORDER: AccountType[] = ['asset', 'liability', 'equity', 'revenue', 'cogs', 'expense', 'other_income', 'other_expense'];

export default function AccountsPage() {
  return (
    <Suspense>
      <Accounts />
    </Suspense>
  );
}

function Accounts() {
  const me = useMe();
  const f = useFinance();
  const sp = useSearchParams();
  const [showArchived, setShowArchived] = useState(false);
  const list = useQuery({ queryKey: ['accounts', 'all'], queryFn: () => api.get<Account[]>('/finance/accounts?all=1') });
  const [sel, setSel] = useState<string | null>(sp.get('id'));
  const panelRef = useRevealOnNarrow<HTMLDivElement>(sel);
  const [editing, setEditing] = useState<Account | 'new' | null>(null);
  const applied = useRef(false);
  // a link from a report carries its period along
  useEffect(() => {
    const from = sp.get('from');
    const to = sp.get('to');
    if (!applied.current && from && to) {
      applied.current = true;
      f.setRange(from, to);
    }
  }, [sp, f]);
  const manage = can(me.data, 'finance.manage');
  const rows = (list.data ?? []).filter((a) => showArchived || a.status === 'active');
  const selected = list.data?.find((a) => a.id === sel);

  return (
    <>
      <PeriodBar>
        {manage && (
          <Button variant="primary" onClick={() => setEditing('new')}>
            <Plus className="h-4 w-4" /> Akun baru
          </Button>
        )}
      </PeriodBar>
      <div className="grid items-start gap-5 xl:grid-cols-[400px_minmax(0,1fr)]">
        <section aria-label="Daftar akun" className="overflow-hidden rounded-lg border border-border bg-surface">
          <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
            <h2 className="text-xs font-bold uppercase tracking-wide text-muted">Bagan akun</h2>
            <label className="flex items-center gap-2 text-xs text-muted">
              <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Tampilkan arsip
            </label>
          </div>
          {list.isLoading ? (
            <TableSkeleton cols={2} rows={10} />
          ) : list.error ? (
            <ErrorState message={list.error.message} onRetry={() => list.refetch()} />
          ) : (
            <div className="max-h-[calc(100vh-280px)] overflow-y-auto">
              {ORDER.map((t) => {
                const group = rows.filter((a) => a.type === t);
                if (!group.length) return null;
                return (
                  <div key={t}>
                    <p className="sticky top-0 bg-surface-2 px-4 py-1.5 text-xs font-bold text-muted">{ACCOUNT_TYPE[t]}</p>
                    <ul>
                      {group.map((a) => (
                        <li key={a.id}>
                          <button
                            className={cn('flex w-full items-baseline justify-between gap-3 px-4 py-2 text-left text-sm', sel === a.id ? 'bg-select shadow-[inset_3px_0_0_var(--copper)]' : 'hover:bg-surface-2', a.status === 'archived' && 'text-muted')}
                            onClick={() => setSel(a.id)}
                          >
                            <span className="min-w-0">
                              <span className="mr-2 font-mono text-xs text-muted">{a.code}</span>
                              <span className={cn(sel === a.id && 'font-semibold')}>{a.name}</span>
                              {a.isCash && <span className="ml-2 text-[11px] font-semibold text-info-text">kas/bank</span>}
                            </span>
                            <span className={cn('whitespace-nowrap tabular-nums', !a.balance && 'text-muted', (a.balance ?? 0) < 0 && 'text-danger-text')}>{acct(a.balance ?? 0)}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            </div>
          )}
        </section>
        <div ref={panelRef} className="scroll-mt-4 xl:sticky xl:top-4">
          {sel && selected ? (
            <LedgerPanel account={selected} onEdit={() => setEditing(selected)} />
          ) : (
            <div className="hidden rounded-lg border border-dashed border-border p-6 text-sm text-muted xl:block">
              <BookOpen className="mb-2 h-6 w-6" aria-hidden />
              Pilih akun untuk membuka buku besarnya: saldo awal, setiap jurnal di periode ini, dan saldo berjalan.
            </div>
          )}
        </div>
      </div>
      {editing && <AccountDialog account={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} onSaved={setSel} />}
    </>
  );
}

function LedgerPanel({ account, onEdit }: { account: Account; onEdit: () => void }) {
  const me = useMe();
  const f = useFinance();
  const refresh = useMoneyRefresh();
  const led = useQuery({
    queryKey: ['ledger', account.id, f.from, f.to, f.outletId],
    queryFn: () => api.get<Ledger & { posting: Posting }>(`/finance/ledger/${account.id}?${rangeQuery(f)}`),
    placeholderData: (p) => (p?.account.id === account.id ? p : undefined),
  });
  const archive = useMutation({
    mutationFn: () => api.patch<Account>(`/finance/accounts/${account.id}`, { status: account.status === 'active' ? 'archived' : 'active' }),
    onSuccess: (a) => {
      toast.success(`${a.name} ${a.status === 'active' ? 'aktif lagi' : 'diarsipkan'}`);
      refresh();
    },
    onError: (e) => toast.error(errorText(e)),
  });
  const manage = can(me.data, 'finance.manage');
  return (
    <section aria-label={`Buku besar ${account.name}`} className="overflow-hidden rounded-lg border border-border bg-surface">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-border p-4">
        <div className="min-w-0">
          <p className="font-mono text-xs font-semibold text-muted">
            {account.code} · {ACCOUNT_TYPE[account.type]}
          </p>
          <h2 className="text-lg font-bold leading-snug">{account.name}</h2>
          {account.description && <p className="text-sm text-muted">{account.description}</p>}
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {account.systemKey && <Badge tone="info">Akun sistem</Badge>}
            {account.autoOnly && <Badge>Hanya otomatis</Badge>}
            {account.isCash && <Badge tone="success">Kas & bank</Badge>}
            {account.status === 'archived' && <Badge>Arsip</Badge>}
          </div>
        </div>
        {manage && (
          <div className="flex gap-2">
            <Button size="sm" onClick={onEdit}>
              <PencilLine className="h-4 w-4" /> Ubah
            </Button>
            {!account.systemKey && (
              <Button size="sm" variant="ghost" loading={archive.isPending} onClick={() => archive.mutate()}>
                {account.status === 'active' ? <Archive className="h-4 w-4" /> : <ArchiveRestore className="h-4 w-4" />}
                {account.status === 'active' ? 'Arsipkan' : 'Aktifkan'}
              </Button>
            )}
          </div>
        )}
      </header>
      {led.isLoading ? (
        <Skeleton className="h-64 w-full" />
      ) : led.error || !led.data ? (
        <ErrorState message={led.error?.message ?? 'Gagal memuat'} onRetry={() => led.refetch()} />
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-px border-b border-border bg-border text-sm sm:grid-cols-4">
            {[
              ['Saldo awal', led.data.opening],
              ['Debit', led.data.debit],
              ['Kredit', led.data.credit],
              ['Saldo akhir', led.data.closing],
            ].map(([l, v]) => (
              <div key={l as string} className="bg-surface px-4 py-2.5">
                <dt className="text-xs text-muted">{l}</dt>
                <dd className={cn('font-semibold tabular-nums', l === 'Saldo akhir' && 'font-bold')}>{acct(v as number)}</dd>
              </div>
            ))}
          </dl>
          {led.data.lines.length === 0 ? (
            <EmptyState title="Tidak ada mutasi di periode ini" body="Ubah periode di atas untuk melihat jurnal lain." />
          ) : (
            <div className="max-h-[calc(100vh-360px)] overflow-y-auto">
              <table className="w-full text-sm">
                <thead className="sticky top-0">
                  <tr className="bg-surface-2 text-xs text-muted">
                    <th className="px-4 py-2 text-left font-semibold">Tanggal</th>
                    <th className="px-3 py-2 text-left font-semibold">Keterangan</th>
                    <th className="px-3 py-2 text-right font-semibold">Debit</th>
                    <th className="px-3 py-2 text-right font-semibold">Kredit</th>
                    <th className="px-4 py-2 text-right font-semibold">Saldo</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {led.data.lines.map((l, i) => (
                    <tr key={`${l.journalId}-${i}`} className="align-top hover:bg-surface-2">
                      <td className="whitespace-nowrap px-4 py-2">
                        <Link href={`/app/finance/journals?id=${l.journalId}`} className="font-mono text-xs font-semibold text-info-text hover:underline">
                          {jno(l.number)}
                        </Link>
                        <p className="text-xs text-muted">{fmtDate(l.date)}</p>
                      </td>
                      <td className="px-3 py-2">
                        <p className="line-clamp-2">{l.description}</p>
                        <p className="text-xs text-muted">{[l.sourceLabel, l.outlet, l.memo].filter(Boolean).join(' · ')}</p>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{l.debit ? rp(l.debit) : ''}</td>
                      <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{l.credit ? rp(l.credit) : ''}</td>
                      <td className={cn('whitespace-nowrap px-4 py-2 text-right font-semibold tabular-nums', l.balance < 0 && 'text-danger-text')}>{acct(l.balance)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {led.data.truncated && <p className="border-t border-border px-4 py-2 text-xs text-muted">Menampilkan 2.000 baris pertama. Persempit periode untuk melihat sisanya.</p>}
            </div>
          )}
        </>
      )}
    </section>
  );
}

function AccountDialog({ account, onClose, onSaved }: { account?: Account; onClose: () => void; onSaved: (id: string) => void }) {
  const refresh = useMoneyRefresh();
  const all = useAccounts();
  const [code, setCode] = useState(account?.code ?? '');
  const [name, setName] = useState(account?.name ?? '');
  const [type, setType] = useState<AccountType>(account?.type ?? 'expense');
  const [isCash, setIsCash] = useState(account?.isCash ?? false);
  const [description, setDescription] = useState(account?.description ?? '');
  const suggested = (() => {
    const prefix = { asset: '1', liability: '2', equity: '3', revenue: '4', cogs: '5', expense: '6', other_income: '7', other_expense: '8' }[type];
    const nums = (all.data ?? []).map((a) => a.code).filter((c) => c.startsWith(`${prefix}-`)).map((c) => Number(c.slice(2))).filter(Number.isFinite);
    return `${prefix}-${nums.length ? Math.floor(Math.max(...nums) / 100) * 100 + 100 : 1000}`;
  })();
  const save = useMutation({
    mutationFn: () =>
      account
        ? api.patch<Account>(`/finance/accounts/${account.id}`, { code: code.trim(), name: name.trim(), description: description.trim() || null })
        : api.post<Account>('/finance/accounts', { code: (code || suggested).trim(), name: name.trim(), type, isCash: type === 'asset' && isCash, description: description.trim() || null }),
    onSuccess: (a) => {
      toast.success(account ? `${a.name} diperbarui` : `Akun ${a.code} ${a.name} dibuat`);
      refresh();
      onSaved(a.id);
      onClose();
    },
    onError: (e) => toast.error(errorText(e)),
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={account ? `Ubah ${account.name}` : 'Akun baru'}
      description={account?.systemKey ? 'Akun sistem tetap dipakai jurnal otomatis; nama dan kodenya boleh diubah.' : 'Jenis akun menentukan letaknya di laporan dan tidak bisa diubah setelah dipakai.'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Batal
          </Button>
          <Button variant="primary" disabled={!name.trim()} loading={save.isPending} onClick={() => save.mutate()}>
            Simpan
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-[140px_minmax(0,1fr)]">
        <Field label="Kode" htmlFor="acc-code">
          <Input id="acc-code" value={code} placeholder={suggested} maxLength={20} onChange={(e) => setCode(e.target.value)} className="font-mono" />
        </Field>
        <Field label="Nama akun" htmlFor="acc-name">
          <Input id="acc-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="mis. Beban listrik & air" />
        </Field>
        {!account && (
          <>
            <Field label="Jenis" htmlFor="acc-type">
              <Select id="acc-type" value={type} onChange={(e) => setType(e.target.value as AccountType)}>
                {ORDER.map((t) => (
                  <option key={t} value={t}>
                    {ACCOUNT_TYPE[t]}
                  </option>
                ))}
              </Select>
            </Field>
            <div className="flex items-end pb-3">
              {type === 'asset' && (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={isCash} onChange={(e) => setIsCash(e.target.checked)} /> Akun kas atau bank (muncul di arus kas & pembayaran)
                </label>
              )}
            </div>
          </>
        )}
        <div className="sm:col-span-2">
          <Field label="Keterangan (opsional)" htmlFor="acc-desc">
            <Input id="acc-desc" value={description} maxLength={200} onChange={(e) => setDescription(e.target.value)} />
          </Field>
        </div>
      </div>
    </Dialog>
  );
}
