'use client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ClipboardCheck, Plus } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { rp } from '@/lib/sales';
import { COUNT_STATUS, fmtTime, type CountSummary } from '@/lib/stock';
import { useItems } from '@/components/stock/dialogs';
import { useStock } from '@/components/stock/shell';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { Badge, EmptyState, ErrorState, TableSkeleton } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

export default function CountsPage() {
  const { locationId, location, perms } = useStock();
  const list = useQuery({
    queryKey: ['counts', locationId],
    queryFn: () => api.get<CountSummary[]>(`/inventory/counts?locationId=${locationId}`),
    enabled: !!locationId,
  });
  const [starting, setStarting] = useState(false);
  const open = list.data?.find((c) => c.status === 'open');
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <p className="min-w-60 max-w-3xl flex-1 text-sm text-muted">
          Hitung fisik tanpa menutup toko. Stok sistem dicatat saat setiap bahan dihitung, jadi penjualan yang
          terjadi selama opname tidak membuat selisih palsu.
        </p>
        {perms.count && !open && (
          <Button variant="primary" className="ml-auto" onClick={() => setStarting(true)}>
            <Plus className="h-4 w-4" /> Mulai opname
          </Button>
        )}
        {open && (
          <Link
            href={`/app/stock/counts/${open.id}`}
            className="ml-auto inline-flex min-h-10 items-center rounded-md border border-primary bg-primary px-4 text-sm font-semibold text-primary-ink hover:bg-primary-hover"
          >
            Lanjutkan opname #{open.number}
          </Link>
        )}
      </div>
      <div className="overflow-hidden rounded-lg border border-border bg-surface">
        {list.isLoading ? (
          <TableSkeleton cols={5} />
        ) : list.error ? (
          <ErrorState message={list.error.message} onRetry={() => list.refetch()} />
        ) : !list.data?.length ? (
          <EmptyState
            icon={<ClipboardCheck className="h-8 w-8" />}
            title="Belum pernah opname"
            body={`Mulai opname pertama untuk ${location?.name ?? 'lokasi ini'} supaya saldo sistem cocok dengan rak.`}
          />
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-surface-2 text-left text-xs text-muted">
                <th className="px-4 py-2.5 font-semibold">Opname</th>
                <th className="px-3 py-2.5 font-semibold">Status</th>
                <th className="px-3 py-2.5 font-semibold">Progres</th>
                <th className="hidden px-3 py-2.5 font-semibold md:table-cell">Oleh</th>
                <th className="px-4 py-2.5 text-right font-semibold">Selisih nilai</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {list.data.map((c) => (
                <tr key={c.id} className="hover:bg-surface-2">
                  <td className="px-4 py-2.5">
                    <Link
                      href={`/app/stock/counts/${c.id}`}
                      className="font-mono font-semibold hover:underline"
                    >
                      #{c.number}
                    </Link>
                    <p className="text-xs text-muted">
                      {fmtTime(c.createdAt)}
                      {c.note ? ` · ${c.note}` : ''}
                    </p>
                  </td>
                  <td className="px-3 py-2.5">
                    <Badge tone={COUNT_STATUS[c.status][1]}>{COUNT_STATUS[c.status][0]}</Badge>
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="flex items-center gap-2">
                      <div className="h-1.5 w-24 overflow-hidden rounded-full bg-surface-2" aria-hidden>
                        <div
                          className="h-full bg-copper"
                          style={{ width: `${c.lines ? (c.counted / c.lines) * 100 : 0}%` }}
                        />
                      </div>
                      <span className="tabular-nums text-xs text-muted">
                        {c.counted}/{c.lines}
                      </span>
                    </div>
                  </td>
                  <td className="hidden px-3 py-2.5 text-muted md:table-cell">
                    {c.createdBy ?? '—'}
                    {c.postedBy && c.postedBy !== c.createdBy ? ` · posting ${c.postedBy}` : ''}
                  </td>
                  <td
                    className={cn(
                      'px-4 py-2.5 text-right tabular-nums',
                      (c.varianceValue ?? 0) < 0 && 'text-danger-text',
                    )}
                  >
                    {c.status === 'posted' && c.varianceValue !== null
                      ? c.varianceValue > 0
                        ? `+${rp(c.varianceValue)}`
                        : c.varianceValue < 0
                          ? `−${rp(-c.varianceValue)}`
                          : rp(0)
                      : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {starting && <StartDialog onClose={() => setStarting(false)} />}
    </>
  );
}

function StartDialog({ onClose }: { onClose: () => void }) {
  const { locationId, location } = useStock();
  const router = useRouter();
  const items = useItems();
  const [note, setNote] = useState('');
  const [scope, setScope] = useState<'all' | 'pick'>('all');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const active = (items.data ?? []).filter((i) => i.status === 'active');
  const start = useMutation({
    mutationFn: () =>
      api.post<{ id: string; number: number }>('/inventory/counts', {
        locationId,
        note: note.trim() || null,
        ...(scope === 'pick' ? { itemIds: [...picked] } : {}),
      }),
    onSuccess: (c) => {
      toast.success(`Opname #${c.number} dimulai`);
      router.push(`/app/stock/counts/${c.id}`);
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : 'Gagal memulai opname'),
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Mulai opname · ${location?.name ?? ''}`}
      description="Daftar hitung dibuat sekarang. Bahan bisa dihitung bertahap oleh beberapa orang."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Batal
          </Button>
          <Button
            variant="primary"
            loading={start.isPending}
            disabled={scope === 'pick' && !picked.size}
            onClick={() => start.mutate()}
          >
            Mulai
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Catatan (opsional)" htmlFor="count-note">
          <Input
            id="count-note"
            value={note}
            maxLength={200}
            placeholder="mis. Opname akhir bulan, bar depan"
            onChange={(e) => setNote(e.target.value)}
          />
        </Field>
        <fieldset>
          <legend className="mb-2 text-sm font-semibold">Bahan yang dihitung</legend>
          <div className="flex gap-2">
            {(['all', 'pick'] as const).map((s) => (
              <label
                key={s}
                className={cn(
                  'flex min-h-11 flex-1 cursor-pointer items-center gap-2 rounded-md border px-3 text-sm',
                  scope === s ? 'border-copper bg-select font-semibold' : 'border-border',
                )}
              >
                <input type="radio" name="count-scope" checked={scope === s} onChange={() => setScope(s)} />
                {s === 'all' ? `Semua bahan aktif (${active.length})` : 'Pilih sebagian'}
              </label>
            ))}
          </div>
        </fieldset>
        {scope === 'pick' && (
          <ul className="max-h-64 divide-y divide-border overflow-y-auto rounded-md border border-border">
            {active.map((i) => (
              <li key={i.id}>
                <label className="flex min-h-10 cursor-pointer items-center gap-3 px-3 text-sm">
                  <input
                    type="checkbox"
                    checked={picked.has(i.id)}
                    onChange={(e) =>
                      setPicked((p) => {
                        const n = new Set(p);
                        if (e.target.checked) n.add(i.id);
                        else n.delete(i.id);
                        return n;
                      })
                    }
                  />
                  <span className="flex-1">{i.name}</span>
                  <span className="font-mono text-xs text-muted">{i.sku}</span>
                </label>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  );
}
