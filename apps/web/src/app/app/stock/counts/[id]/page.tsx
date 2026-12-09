'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, Eye, EyeOff, Search } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { rp } from '@/lib/sales';
import {
  COUNT_STATUS,
  fmtTime,
  parseQty,
  q,
  sq,
  unitChoices,
  type BaseUnit,
  type CountSummary,
} from '@/lib/stock';
import { useStockRefresh } from '@/components/stock/dialogs';
import { useStock } from '@/components/stock/shell';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Input, Select } from '@/components/ui/input';
import { Badge, ErrorState, TableSkeleton } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

interface CountLine {
  itemId: string;
  name: string;
  sku: string;
  kind: string;
  unit: BaseUnit;
  units: { name: string; factor: number }[];
  systemQty: number | null;
  expectedQty: number | null;
  countedQty: number | null;
  variance: number | null;
  varianceValue: number | null;
  unitCost: number;
  countedBy: string | null;
  countedAt: string | null;
}
interface CountDetail extends Omit<CountSummary, 'lines' | 'counted'> {
  lines: CountLine[];
}

const signed = (v: number) => (v > 0 ? `+${rp(v)}` : v < 0 ? `−${rp(-v)}` : rp(0));

export default function CountSheetPage() {
  const { id } = useParams<{ id: string }>();
  const { perms } = useStock();
  const qc = useQueryClient();
  const refresh = useStockRefresh();
  const count = useQuery({
    queryKey: ['counts', 'detail', id],
    queryFn: () => api.get<CountDetail>(`/inventory/counts/${id}`),
  });
  const [filter, setFilter] = useState<'todo' | 'variance' | 'all'>('all');
  const [search, setSearch] = useState('');
  // blind count: the system quantity stays hidden until a line is counted, so the counter writes what is on the shelf
  const [reveal, setReveal] = useState(false);
  const [confirm, setConfirm] = useState<'post' | 'cancel' | null>(null);

  const save = useMutation({
    mutationFn: (lines: { itemId: string; countedQty: number | null }[]) =>
      api.put<CountDetail>(`/inventory/counts/${id}/lines`, { lines }),
    onSuccess: (c) => {
      qc.setQueryData(['counts', 'detail', id], c);
      qc.invalidateQueries({
        queryKey: ['counts'],
        exact: false,
        predicate: (x) => x.queryKey[1] !== 'detail',
      });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : 'Gagal menyimpan hitungan'),
  });
  const act = useMutation({
    mutationFn: (a: 'post' | 'cancel') => api.post<CountDetail>(`/inventory/counts/${id}/${a}`, {}),
    onSuccess: (c, a) => {
      qc.setQueryData(['counts', 'detail', id], c);
      refresh();
      setConfirm(null);
      toast.success(
        a === 'post'
          ? `Opname #${c.number} diposting · selisih ${signed(c.varianceValue ?? 0)}`
          : `Opname #${c.number} dibatalkan`,
      );
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : 'Gagal'),
  });

  const c = count.data;
  const lines = useMemo(() => {
    const s = search.trim().toLowerCase();
    return (c?.lines ?? []).filter(
      (l) =>
        (!s || l.name.toLowerCase().includes(s) || l.sku.toLowerCase().includes(s)) &&
        (filter === 'all' || (filter === 'todo' ? l.countedQty === null : (l.variance ?? 0) !== 0)),
    );
  }, [c, search, filter]);

  if (count.isLoading) return <TableSkeleton rows={8} cols={5} />;
  if (count.error || !c)
    return (
      <ErrorState
        message={count.error?.message ?? 'Opname tidak ditemukan'}
        onRetry={() => count.refetch()}
      />
    );
  const open = c.status === 'open';
  const counted = c.lines.filter((l) => l.countedQty !== null).length;
  const withVariance = c.lines.filter((l) => (l.variance ?? 0) !== 0);
  const editable = open && perms.count;

  return (
    <>
      <div className="mb-4 flex flex-wrap items-start gap-4">
        <Link
          href="/app/stock/counts"
          className="mt-1 inline-flex min-h-9 items-center gap-1 text-sm font-semibold text-muted hover:text-text"
        >
          <ArrowLeft className="h-4 w-4" /> Opname
        </Link>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-xl font-bold">
              Opname <span className="font-mono">#{c.number}</span> · {c.location.name}
            </h2>
            <Badge tone={COUNT_STATUS[c.status][1]}>{COUNT_STATUS[c.status][0]}</Badge>
          </div>
          <p className="mt-0.5 text-sm text-muted">
            Dimulai {fmtTime(c.createdAt)} oleh {c.createdBy ?? '—'}
            {c.postedAt ? ` · diposting ${fmtTime(c.postedAt)} oleh ${c.postedBy ?? '—'}` : ''}
            {c.note ? ` · ${c.note}` : ''}
          </p>
        </div>
        <dl className="flex gap-6 text-sm">
          <div>
            <dt className="text-xs text-muted">Dihitung</dt>
            <dd className="font-semibold tabular-nums">
              {counted}/{c.lines.length}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted">Ada selisih</dt>
            <dd className="font-semibold tabular-nums">{withVariance.length}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted">Selisih nilai</dt>
            <dd
              className={cn('font-semibold tabular-nums', (c.varianceValue ?? 0) < 0 && 'text-danger-text')}
            >
              {signed(c.varianceValue ?? 0)}
            </dd>
          </div>
        </dl>
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
            aria-hidden
          />
          <Input
            className="w-64 pl-9"
            placeholder="Cari bahan atau SKU"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Cari bahan"
          />
        </div>
        <div className="flex rounded-md border border-border p-0.5" role="group" aria-label="Saring baris">
          {(
            [
              ['all', 'Semua'],
              ['todo', `Belum dihitung (${c.lines.length - counted})`],
              ['variance', `Selisih (${withVariance.length})`],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              aria-pressed={filter === k}
              onClick={() => setFilter(k)}
              className={cn(
                'min-h-9 rounded px-3 text-sm font-semibold',
                filter === k ? 'bg-select text-text' : 'text-muted hover:text-text',
              )}
            >
              {label}
            </button>
          ))}
        </div>
        {open && (
          <Button variant="ghost" size="sm" onClick={() => setReveal((r) => !r)} aria-pressed={reveal}>
            {reveal ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}{' '}
            {reveal ? 'Sembunyikan stok sistem' : 'Tampilkan stok sistem'}
          </Button>
        )}
      </div>

      <div className="overflow-x-auto rounded-lg border border-border bg-surface">
        <table className="w-full min-w-[760px] text-sm">
          <thead>
            <tr className="bg-surface-2 text-left text-xs text-muted">
              <th className="px-4 py-2.5 font-semibold">Bahan</th>
              <th className="px-3 py-2.5 font-semibold">Hasil hitung</th>
              <th className="px-3 py-2.5 text-right font-semibold">Sistem saat dihitung</th>
              <th className="px-3 py-2.5 text-right font-semibold">Selisih</th>
              <th className="px-4 py-2.5 text-right font-semibold">Nilai</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {lines.map((l) => (
              <Row
                key={l.itemId}
                l={l}
                editable={editable}
                reveal={reveal || !open}
                saving={save.isPending && save.variables?.[0]?.itemId === l.itemId}
                onSave={(v) => save.mutate([{ itemId: l.itemId, countedQty: v }])}
              />
            ))}
            {!lines.length && (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-muted">
                  Tidak ada baris untuk saringan ini.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {open && (perms.approve || perms.count) && (
        <div className="sticky bottom-0 mt-4 flex flex-wrap items-center gap-3 border-t border-border bg-bg py-3 shadow-[0_-8px_16px_-12px_rgba(0,0,0,0.25)]">
          <p className="text-sm text-muted">
            {perms.approve
              ? 'Posting membuat pergerakan "Selisih opname" untuk bahan yang sudah dihitung. Bahan yang belum dihitung tidak diubah.'
              : 'Opname diposting oleh manajer setelah semua bahan dihitung.'}
          </p>
          <div className="ml-auto flex gap-2">
            {perms.count && (
              <Button variant="danger" onClick={() => setConfirm('cancel')}>
                Batalkan opname
              </Button>
            )}
            {perms.approve && (
              <Button variant="primary" disabled={!counted} onClick={() => setConfirm('post')}>
                <Check className="h-4 w-4" /> Posting opname
              </Button>
            )}
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={confirm === 'post' ? `Posting opname #${c.number}?` : `Batalkan opname #${c.number}?`}
        body={
          confirm === 'post'
            ? `${counted} dari ${c.lines.length} bahan sudah dihitung, ${withVariance.length} ada selisih senilai ${signed(c.varianceValue ?? 0)}. Saldo stok akan disesuaikan dan tidak bisa dibatalkan; koreksi berikutnya lewat opname atau koreksi baru.`
            : 'Hasil hitung yang sudah diisi dibuang dan stok tidak berubah.'
        }
        confirmLabel={confirm === 'post' ? 'Posting' : 'Batalkan opname'}
        danger={confirm === 'cancel'}
        loading={act.isPending}
        onConfirm={() => confirm && act.mutate(confirm)}
      />
    </>
  );
}

function Row({
  l,
  editable,
  reveal,
  saving,
  onSave,
}: {
  l: CountLine;
  editable: boolean;
  reveal: boolean;
  saving: boolean;
  onSave: (qty: number | null) => void;
}) {
  const choices = unitChoices(l.unit, l.units);
  const [unit, setUnit] = useState(choices[0]!.name);
  const factor = choices.find((c) => c.name === unit)?.factor ?? 1;
  const shown = l.countedQty === null ? '' : String(+(l.countedQty / factor).toFixed(3)).replace('.', ',');
  const [text, setText] = useState(shown);
  const [prev, setPrev] = useState(shown);
  if (shown !== prev) {
    setPrev(shown);
    setText(shown);
  }
  const commit = () => {
    const v = parseQty(text);
    if (text.trim() === '' && l.countedQty !== null) return onSave(null);
    if (v === null) return text.trim() && setText(shown);
    if (v < 0) return toast.error('Hasil hitung tidak boleh negatif');
    const base = Math.round(v * factor * 1000) / 1000;
    if (base !== l.countedQty) onSave(base);
  };
  const counted = l.countedQty !== null;
  const variance = l.variance ?? 0;
  return (
    <tr className={cn(counted && variance !== 0 && 'bg-warning-bg/30')}>
      <td className="px-4 py-2">
        <p className="font-semibold">{l.name}</p>
        <p className="text-xs text-muted">
          <span className="font-mono">{l.sku}</span>
          {l.countedBy ? ` · ${l.countedBy}${l.countedAt ? `, ${fmtTime(l.countedAt)}` : ''}` : ''}
        </p>
      </td>
      <td className="px-3 py-2">
        {editable ? (
          <div className="flex items-center gap-2">
            <Input
              inputMode="decimal"
              aria-label={`Hasil hitung ${l.name}`}
              className="w-28 text-right tabular-nums"
              value={text}
              placeholder="—"
              onChange={(e) => setText(e.target.value)}
              onBlur={commit}
              onKeyDown={(e) => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              }}
            />
            {choices.length > 1 ? (
              <Select
                aria-label={`Satuan ${l.name}`}
                className="w-24"
                value={unit}
                onChange={(e) => setUnit(e.target.value)}
              >
                {choices.map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.name}
                  </option>
                ))}
              </Select>
            ) : (
              <span className="text-muted">{l.unit}</span>
            )}
            {saving ? (
              <span className="text-xs text-muted">Menyimpan…</span>
            ) : (
              counted && <Check className="h-4 w-4 text-success-text" aria-label="Tersimpan" />
            )}
          </div>
        ) : (
          <span className="tabular-nums">{counted ? q(l.countedQty!, l.unit) : '—'}</span>
        )}
      </td>
      <td className="px-3 py-2 text-right tabular-nums text-muted">
        {counted ? (
          q(l.expectedQty ?? 0, l.unit)
        ) : reveal && l.systemQty !== null ? (
          <span title="Stok sistem saat ini">{q(l.systemQty, l.unit)}</span>
        ) : (
          <span aria-label="Disembunyikan sampai dihitung">•••</span>
        )}
      </td>
      <td
        className={cn(
          'px-3 py-2 text-right font-semibold tabular-nums',
          variance < 0 ? 'text-danger-text' : variance > 0 ? 'text-success-text' : 'text-muted',
        )}
      >
        {counted ? (variance === 0 ? 'Cocok' : sq(variance, l.unit)) : '—'}
      </td>
      <td
        className={cn('px-4 py-2 text-right tabular-nums', (l.varianceValue ?? 0) < 0 && 'text-danger-text')}
      >
        {counted && l.varianceValue ? signed(l.varianceValue) : '—'}
      </td>
    </tr>
  );
}
