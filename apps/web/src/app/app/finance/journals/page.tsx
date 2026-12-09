'use client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowUpRight, BookText, Plus, Search, Trash2, Undo2 } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useRef, useState } from 'react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { digits, jno, moneyInput, SOURCE_FILTERS, today, type JournalDetail, type JournalRow, type Posting } from '@/lib/finance';
import { can, useMe, useRevealOnNarrow } from '@/lib/hooks';
import { newKey, rp } from '@/lib/sales';
import { fmtDate, fmtTime } from '@/lib/stock';
import { errorText, PostingStatus, useAccounts, useMoneyRefresh } from '@/components/money/common';
import { PeriodBar, useFinance } from '@/components/money/finance-shell';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';
import { Badge, EmptyState, ErrorState, Pagination, Skeleton, TableSkeleton } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

export default function JournalsPage() {
  return (
    <Suspense>
      <Journals />
    </Suspense>
  );
}

function Journals() {
  const f = useFinance();
  const me = useMe();
  const sp = useSearchParams();
  const [sourceType, setSourceType] = useState('');
  const [term, setTerm] = useState('');
  const [page, setPage] = useState(1);
  const [sel, setSel] = useState<string | null>(sp.get('id'));
  const panelRef = useRevealOnNarrow<HTMLDivElement>(sel);
  const [manual, setManual] = useState(false);
  const list = useQuery({
    queryKey: ['journals', f.from, f.to, sourceType, term, page],
    queryFn: () =>
      api.get<{ total: number; page: number; pageSize: number; items: JournalRow[]; posting: Posting }>(
        `/finance/journals?${new URLSearchParams({ from: f.from, to: f.to, page: String(page), pageSize: '50', ...(sourceType ? { sourceType } : {}), ...(term.trim() ? { q: term.trim() } : {}) })}`,
      ),
    placeholderData: (p) => p,
  });

  return (
    <>
      <PeriodBar outlet={false}>
        {can(me.data, 'finance.manage') && (
          <Button variant="primary" onClick={() => setManual(true)}>
            <Plus className="h-4 w-4" /> Jurnal manual
          </Button>
        )}
      </PeriodBar>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Select className="h-10 w-48" aria-label="Sumber jurnal" value={sourceType} onChange={(e) => { setSourceType(e.target.value); setPage(1); }}>
          {SOURCE_FILTERS.map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </Select>
        <div className="relative w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
          <Input className="h-10 pl-9" aria-label="Cari keterangan" placeholder="Cari keterangan…" value={term} onChange={(e) => { setTerm(e.target.value); setPage(1); }} />
        </div>
        <div className="ml-auto">
          <PostingStatus posting={list.data?.posting} fetching={list.isFetching} />
        </div>
      </div>
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_460px]">
        <div className="overflow-hidden rounded-lg border border-border bg-surface">
          {list.isLoading ? (
            <TableSkeleton cols={4} />
          ) : list.error ? (
            <ErrorState message={list.error.message} onRetry={() => list.refetch()} />
          ) : !list.data?.items.length ? (
            <EmptyState icon={<BookText className="h-8 w-8" />} title="Tidak ada jurnal di periode ini" body="Jurnal dibuat otomatis dari penjualan, refund, stok, pembelian, dan biaya." />
          ) : (
            <>
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-surface-2 text-left text-xs text-muted">
                    <th className="px-4 py-2.5 font-semibold">No.</th>
                    <th className="px-3 py-2.5 font-semibold">Keterangan</th>
                    <th className="hidden px-3 py-2.5 font-semibold lg:table-cell">Akun</th>
                    <th className="px-4 py-2.5 text-right font-semibold">Jumlah</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {list.data.items.map((j) => (
                    <tr key={j.id} className={cn('cursor-pointer align-top', sel === j.id ? 'bg-select' : 'hover:bg-surface-2')} onClick={() => setSel(j.id)}>
                      <td className={cn('whitespace-nowrap px-4 py-2.5', sel === j.id && 'shadow-[inset_3px_0_0_var(--copper)]')}>
                        <button
                          className="font-mono font-semibold hover:underline"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSel(j.id);
                          }}
                        >
                          {jno(j.number)}
                        </button>
                        <p className="text-xs text-muted">{fmtDate(j.date)}</p>
                      </td>
                      <td className="px-3 py-2.5">
                        <p className={cn('line-clamp-2', j.reversed && 'text-muted line-through decoration-1')}>{j.description}</p>
                        <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted">
                          {j.sourceLabel}
                          {j.reversed && <Badge tone="neutral">Dibalik</Badge>}
                          {j.isReversal && <Badge tone="info">Pembalik</Badge>}
                          {j.originalDate && <span title="Tanggal asli jatuh di periode yang sudah ditutup">· asli {fmtDate(j.originalDate)}</span>}
                        </p>
                      </td>
                      <td className="hidden px-3 py-2.5 text-xs lg:table-cell">
                        {j.lines.slice(0, 3).map((l, i) => (
                          <p key={i} className={cn('truncate', l.credit && 'pl-4 text-muted')}>
                            {l.account.name}
                          </p>
                        ))}
                        {j.lines.length > 3 && <p className="text-muted">+{j.lines.length - 3} baris</p>}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-right font-semibold tabular-nums">{rp(j.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="border-t border-border px-4 py-2">
                <Pagination page={list.data.page} pageSize={list.data.pageSize} total={list.data.total} onPage={setPage} />
              </div>
            </>
          )}
        </div>
        <div ref={panelRef} className="scroll-mt-4 xl:sticky xl:top-4">
          {sel ? (
            <JournalPanel id={sel} onOpen={setSel} />
          ) : (
            <div className="hidden rounded-lg border border-dashed border-border p-6 text-sm text-muted xl:block">Pilih jurnal untuk melihat baris debit/kredit dan asal transaksinya.</div>
          )}
        </div>
      </div>
      {manual && <ManualJournalDialog onClose={() => setManual(false)} onSaved={setSel} />}
    </>
  );
}

/** Where an automatic journal came from, as a link into the right workspace. */
function sourceHref(s: JournalDetail['source']): string | null {
  if (!s) return null;
  switch (s.kind) {
    case 'order':
      return `/app/orders?id=${s.id}`;
    case 'purchase_order':
      return `/app/purchasing?id=${s.id}`;
    case 'bill':
      return `/app/purchasing/bills?id=${s.id}`;
    case 'purchase_return':
      return '/app/purchasing/returns';
    case 'transfer':
      return '/app/stock/transfers';
    case 'count':
      return '/app/stock/counts';
    case 'expense':
      return '/app/finance/expenses';
    default:
      return null;
  }
}

function JournalPanel({ id, onOpen }: { id: string; onOpen: (id: string) => void }) {
  const me = useMe();
  const j = useQuery({ queryKey: ['journal', id], queryFn: () => api.get<JournalDetail>(`/finance/journals/${id}`) });
  const [reversing, setReversing] = useState(false);
  if (j.isLoading) return <Skeleton className="h-80 w-full" />;
  if (j.error || !j.data) return <ErrorState message={j.error?.message ?? 'Jurnal tidak ditemukan'} onRetry={() => j.refetch()} />;
  const e = j.data;
  const debit = e.lines.reduce((a, l) => a + l.debit, 0);
  const credit = e.lines.reduce((a, l) => a + l.credit, 0);
  const href = e.source?.kind === 'journal' ? null : sourceHref(e.source);
  return (
    <section aria-label={`Jurnal ${jno(e.number)}`} className="overflow-hidden rounded-lg border border-border bg-surface">
      <header className="border-b border-border p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="font-mono text-xs font-semibold text-muted">
              {jno(e.number)} · {fmtDate(e.date)}
            </p>
            <h2 className="font-bold leading-snug">{e.description}</h2>
            <p className="text-sm text-muted">
              {e.sourceLabel}
              {e.createdBy ? ` · ${e.createdBy}` : ' · otomatis'} · {fmtTime(e.createdAt)}
            </p>
          </div>
          {e.reversedBy ? <Badge>Dibalik</Badge> : e.reversalOf ? <Badge tone="info">Pembalik</Badge> : <Badge tone="success">Terposting</Badge>}
        </div>
        {e.originalDate && (
          <p className="mt-2 rounded-md bg-warning-bg px-3 py-2 text-sm text-warning-text">
            Tanggal asli {fmtDate(e.originalDate)} sudah tutup buku, jadi jurnal ini dicatat di {fmtDate(e.date)}.
          </p>
        )}
        {e.source && (
          <p className="mt-2 text-sm">
            <span className="text-muted">Asal: </span>
            {e.source.kind === 'journal' ? (
              <button className="font-semibold text-info-text hover:underline" onClick={() => onOpen(e.source!.id)}>
                {e.source.label}
              </button>
            ) : href ? (
              <Link href={href} className="font-semibold text-info-text hover:underline">
                {e.source.label} <ArrowUpRight className="mb-0.5 inline h-3.5 w-3.5" aria-hidden />
              </Link>
            ) : (
              <span className="font-semibold">{e.source.label}</span>
            )}
          </p>
        )}
      </header>
      <table className="w-full text-sm">
        <thead>
          <tr className="bg-surface-2 text-xs text-muted">
            <th className="px-4 py-2 text-left font-semibold">Akun</th>
            <th className="px-2 py-2 text-right font-semibold">Debit</th>
            <th className="px-4 py-2 text-right font-semibold">Kredit</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {e.lines.map((l, i) => (
            <tr key={i}>
              <td className={cn('px-4 py-2', l.credit > 0 && 'pl-8')}>
                <Link href={`/app/finance/accounts?id=${l.account.id}`} className="hover:underline">
                  <span className="mr-1.5 font-mono text-xs text-muted">{l.account.code}</span>
                  {l.account.name}
                </Link>
                {(l.outlet || l.memo) && <p className="text-xs text-muted">{[l.outlet?.name, l.memo].filter(Boolean).join(' · ')}</p>}
              </td>
              <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums">{l.debit ? rp(l.debit) : ''}</td>
              <td className="whitespace-nowrap px-4 py-2 text-right tabular-nums">{l.credit ? rp(l.credit) : ''}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t-2 border-text bg-surface-2 font-bold">
            <td className="px-4 py-2">{debit === credit ? 'Seimbang' : 'Tidak seimbang'}</td>
            <td className="px-2 py-2 text-right tabular-nums">{rp(debit)}</td>
            <td className="px-4 py-2 text-right tabular-nums">{rp(credit)}</td>
          </tr>
        </tfoot>
      </table>
      <div className="space-y-2 border-t border-border p-4 text-sm">
        {e.reversedBy && (
          <p>
            Dibalik oleh{' '}
            <button className="font-semibold text-info-text hover:underline" onClick={() => onOpen(e.reversedBy!.id)}>
              {jno(e.reversedBy.number)}
            </button>{' '}
            pada {fmtDate(e.reversedBy.date)}.
          </p>
        )}
        {e.reversalOf && (
          <p>
            Membalik{' '}
            <button className="font-semibold text-info-text hover:underline" onClick={() => onOpen(e.reversalOf!.id)}>
              {jno(e.reversalOf.number)}
            </button>
            .
          </p>
        )}
        {e.canReverse && can(me.data, 'finance.manage') ? (
          <Button onClick={() => setReversing(true)}>
            <Undo2 className="h-4 w-4" /> Balik jurnal
          </Button>
        ) : (
          !e.reversedBy &&
          !e.reversalOf && <p className="text-xs text-muted">Jurnal otomatis tidak dibalik manual: koreksi lewat transaksinya (refund, opname, batal biaya).</p>
        )}
      </div>
      {reversing && <ReverseDialog journal={e} onClose={() => setReversing(false)} onDone={onOpen} />}
    </section>
  );
}

function ReverseDialog({ journal, onClose, onDone }: { journal: JournalDetail; onClose: () => void; onDone: (id: string) => void }) {
  const refresh = useMoneyRefresh();
  const [date, setDate] = useState(today());
  const [reason, setReason] = useState('');
  const save = useMutation({
    mutationFn: () => api.post<{ id: string; number: number }>(`/finance/journals/${journal.id}/reverse`, { date, reason: reason.trim() }),
    onSuccess: (r) => {
      toast.success(`${jno(journal.number)} dibalik oleh ${jno(r.number)}`);
      refresh();
      onDone(r.id);
      onClose();
    },
    onError: (e) => toast.error(errorText(e)),
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Balik ${jno(journal.number)}?`}
      description="Jurnal lama tetap ada. Jurnal baru dengan debit/kredit ditukar dibuat untuk menetralkannya."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Batal
          </Button>
          <Button variant="danger" disabled={reason.trim().length < 3} loading={save.isPending} onClick={() => save.mutate()}>
            Balik jurnal
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-[160px_minmax(0,1fr)]">
        <Field label="Tanggal pembalik" htmlFor="rev-date">
          <Input id="rev-date" type="date" value={date} max={today()} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="Alasan" htmlFor="rev-reason">
          <Input id="rev-reason" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder="mis. Salah akun" />
        </Field>
      </div>
    </Dialog>
  );
}

interface JLine {
  k: string;
  accountId: string;
  outletId: string;
  debit: string;
  credit: string;
  memo: string;
}
const jblank = (): JLine => ({ k: newKey(), accountId: '', outletId: '', debit: '', credit: '', memo: '' });

function ManualJournalDialog({ onClose, onSaved }: { onClose: () => void; onSaved: (id: string) => void }) {
  const me = useMe();
  const accounts = useAccounts();
  const refresh = useMoneyRefresh();
  const key = useRef(newKey());
  const [date, setDate] = useState(today());
  const [description, setDescription] = useState('');
  const [lines, setLines] = useState<JLine[]>([jblank(), jblank()]);
  const outlets = me.data?.tenant?.outlets ?? [];
  const usable = (accounts.data ?? []).filter((a) => a.status === 'active' && !a.autoOnly);
  const upd = (k: string, p: Partial<JLine>) => setLines((ls) => ls.map((l) => (l.k === k ? { ...l, ...p } : l)));
  const debit = lines.reduce((a, l) => a + digits(l.debit), 0);
  const credit = lines.reduce((a, l) => a + digits(l.credit), 0);
  const filled = lines.filter((l) => l.accountId && (digits(l.debit) > 0) !== (digits(l.credit) > 0));
  const ready = description.trim().length >= 3 && filled.length >= 2 && filled.length === lines.length && debit === credit && debit > 0;
  const save = useMutation({
    mutationFn: () =>
      api.post<{ id: string; number: number }>('/finance/journals', {
        clientRef: key.current,
        date,
        description: description.trim(),
        lines: lines.map((l) => ({ accountId: l.accountId, outletId: l.outletId || null, debit: digits(l.debit), credit: digits(l.credit), memo: l.memo.trim() || null })),
      }),
    onSuccess: (r) => {
      toast.success(`${jno(r.number)} terposting`);
      refresh();
      onSaved(r.id);
      onClose();
    },
    onError: (e) => toast.error(errorText(e)),
  });
  return (
    <Dialog
      open
      wide
      onOpenChange={(o) => !o && onClose()}
      title="Jurnal manual"
      description="Untuk modal awal, setoran pemilik, penyusutan, atau koreksi. Persediaan dan hutang usaha hanya berubah lewat stok dan tagihan."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Batal
          </Button>
          <Button variant="primary" disabled={!ready} loading={save.isPending} onClick={() => save.mutate()}>
            Posting jurnal
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-[160px_minmax(0,1fr)]">
        <Field label="Tanggal" htmlFor="mj-date">
          <Input id="mj-date" type="date" value={date} max={today()} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="Keterangan" htmlFor="mj-desc">
          <Input id="mj-desc" value={description} maxLength={200} onChange={(e) => setDescription(e.target.value)} placeholder="mis. Setoran modal awal pemilik" />
        </Field>
      </div>
      <div className="mt-4 space-y-2">
        <div className="hidden grid-cols-[minmax(0,1fr)_130px_120px_120px_36px] gap-2 text-xs font-semibold text-muted sm:grid">
          <span>Akun</span>
          <span>Outlet</span>
          <span className="text-right">Debit</span>
          <span className="text-right">Kredit</span>
          <span />
        </div>
        {lines.map((l, i) => (
          <div key={l.k} className="grid grid-cols-2 gap-2 sm:grid-cols-[minmax(0,1fr)_130px_120px_120px_36px]">
            <Select aria-label={`Akun baris ${i + 1}`} className="col-span-2 sm:col-span-1" value={l.accountId} onChange={(e) => upd(l.k, { accountId: e.target.value })}>
              <option value="">Pilih akun…</option>
              {usable.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.code} · {a.name}
                </option>
              ))}
            </Select>
            <Select aria-label={`Outlet baris ${i + 1}`} value={l.outletId} onChange={(e) => upd(l.k, { outletId: e.target.value })}>
              <option value="">Pusat</option>
              {outlets.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </Select>
            <Input aria-label={`Debit baris ${i + 1}`} inputMode="numeric" className="text-right tabular-nums" placeholder="0" value={l.debit} onChange={(e) => upd(l.k, { debit: moneyInput(e.target.value), credit: '' })} />
            <Input aria-label={`Kredit baris ${i + 1}`} inputMode="numeric" className="text-right tabular-nums" placeholder="0" value={l.credit} onChange={(e) => upd(l.k, { credit: moneyInput(e.target.value), debit: '' })} />
            <button
              className="flex h-11 items-center justify-center rounded-md text-muted hover:text-danger-text disabled:opacity-40"
              aria-label={`Hapus baris ${i + 1}`}
              disabled={lines.length <= 2}
              onClick={() => setLines((ls) => ls.filter((x) => x.k !== l.k))}
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        ))}
        <button className="text-sm font-semibold text-info-text hover:underline" onClick={() => setLines((ls) => [...ls, jblank()])}>
          + Tambah baris
        </button>
      </div>
      <div className={cn('mt-4 flex flex-wrap items-center justify-between gap-3 rounded-md px-3 py-2.5 text-sm', debit === credit && debit > 0 ? 'bg-success-bg text-success-text' : 'bg-surface-2')}>
        <span className="font-semibold">
          {debit === credit ? (debit > 0 ? 'Seimbang' : 'Isi debit dan kredit') : `Selisih ${rp(Math.abs(debit - credit))}`}
        </span>
        <span className="tabular-nums">
          Debit {rp(debit)} · Kredit {rp(credit)}
        </span>
      </div>
    </Dialog>
  );
}
