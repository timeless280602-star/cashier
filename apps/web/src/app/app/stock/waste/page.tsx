'use client';
import { useQuery } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { api } from '@/lib/api';
import { rp } from '@/lib/sales';
import { fmtTime, q, type BaseUnit } from '@/lib/stock';
import { WasteDialog } from '@/components/stock/dialogs';
import { useStock } from '@/components/stock/shell';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/input';
import { EmptyState, ErrorState, Skeleton, TableSkeleton } from '@/components/ui/misc';

interface WasteList {
  total: number;
  byReason: { reason: string; label: string; value: number }[];
  items: {
    id: string;
    createdAt: string;
    item: { id: string; name: string; unit: BaseUnit };
    qty: number;
    value: number;
    reason: string;
    reasonLabel: string;
    note: string | null;
    source: string | null;
    createdBy: string | null;
  }[];
}

const RANGES = {
  today: 'Hari ini',
  '7d': '7 hari terakhir',
  '30d': '30 hari terakhir',
  month: 'Bulan ini',
} as const;
type Range = keyof typeof RANGES;

function bounds(r: Range) {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  if (r === '7d') start.setDate(start.getDate() - 6);
  if (r === '30d') start.setDate(start.getDate() - 29);
  if (r === 'month') start.setDate(1);
  return { from: start.toISOString() };
}

export default function WastePage() {
  const { locationId, location, perms } = useStock();
  const [range, setRange] = useState<Range>('7d');
  const { from } = useMemo(() => bounds(range), [range]);
  const list = useQuery({
    queryKey: ['waste', locationId, range],
    queryFn: () =>
      api.get<WasteList>(`/inventory/waste?locationId=${locationId}&from=${encodeURIComponent(from)}`),
    enabled: !!locationId,
  });
  const [adding, setAdding] = useState(false);
  // top items by value: where the money actually goes
  const topItems = useMemo(() => {
    const m = new Map<string, { name: string; unit: BaseUnit; qty: number; value: number }>();
    for (const w of list.data?.items ?? []) {
      const cur = m.get(w.item.id) ?? { name: w.item.name, unit: w.item.unit, qty: 0, value: 0 };
      cur.qty += w.qty;
      cur.value += w.value;
      m.set(w.item.id, cur);
    }
    return [...m.values()].sort((a, b) => b.value - a.value).slice(0, 5);
  }, [list.data]);
  const max = Math.max(1, ...(list.data?.byReason.map((r) => r.value) ?? [1]));

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Select
          className="w-48"
          value={range}
          onChange={(e) => setRange(e.target.value as Range)}
          aria-label="Periode"
        >
          {Object.entries(RANGES).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </Select>
        <p className="min-w-60 max-w-3xl flex-1 text-sm text-muted">
          Waste dihitung dengan HPP saat bahan dibuang. Pesanan yang dibatalkan atau direfund setelah dibuat
          ikut tercatat di sini.
        </p>
        {perms.adjust && (
          <Button variant="primary" className="ml-auto" onClick={() => setAdding(true)}>
            <Plus className="h-4 w-4" /> Catat waste
          </Button>
        )}
      </div>

      {list.isLoading ? (
        <Skeleton className="mb-5 h-40 w-full" />
      ) : list.data && list.data.items.length > 0 ? (
        <section
          className="mb-5 grid gap-5 rounded-lg border border-border bg-surface p-5 lg:grid-cols-[220px_minmax(0,1fr)_minmax(0,1fr)]"
          aria-label="Ringkasan waste"
        >
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-muted">Total waste</p>
            <p className="mt-1 text-[28px] font-bold tabular-nums leading-tight">{rp(list.data.total)}</p>
            <p className="mt-1 text-sm text-muted">
              {list.data.items.length} catatan · {RANGES[range].toLowerCase()}
            </p>
          </div>
          <div>
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">Per alasan</p>
            <ul className="space-y-2">
              {list.data.byReason.map((r) => (
                <li
                  key={r.reason}
                  className="grid grid-cols-[120px_minmax(0,1fr)_auto] items-center gap-3 text-sm"
                >
                  <span className="truncate">{r.label}</span>
                  <span className="h-2.5 overflow-hidden rounded-sm bg-surface-2" aria-hidden>
                    <span
                      className="block h-full rounded-sm bg-copper"
                      style={{ width: `${(r.value / max) * 100}%` }}
                    />
                  </span>
                  <span className="tabular-nums">{rp(r.value)}</span>
                </li>
              ))}
            </ul>
          </div>
          <div>
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">
              Bahan terbuang terbesar
            </p>
            <ol className="space-y-1.5 text-sm">
              {topItems.map((t, i) => (
                <li key={t.name} className="flex items-baseline gap-2">
                  <span className="w-4 text-xs text-muted tabular-nums">{i + 1}</span>
                  <span className="min-w-0 flex-1 truncate">{t.name}</span>
                  <span className="text-xs text-muted tabular-nums">{q(t.qty, t.unit)}</span>
                  <span className="w-24 text-right tabular-nums">{rp(t.value)}</span>
                </li>
              ))}
            </ol>
          </div>
        </section>
      ) : null}

      <div className="overflow-hidden rounded-lg border border-border bg-surface">
        {list.isLoading ? (
          <TableSkeleton cols={5} />
        ) : list.error ? (
          <ErrorState message={list.error.message} onRetry={() => list.refetch()} />
        ) : !list.data?.items.length ? (
          <EmptyState
            icon={<Trash2 className="h-8 w-8" />}
            title="Tidak ada waste"
            body={`Belum ada bahan terbuang di ${location?.name ?? 'lokasi ini'} untuk ${RANGES[range].toLowerCase()}.`}
          />
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-surface-2 text-left text-xs text-muted">
                <th className="px-4 py-2.5 font-semibold">Waktu</th>
                <th className="px-3 py-2.5 font-semibold">Bahan</th>
                <th className="px-3 py-2.5 font-semibold">Alasan</th>
                <th className="px-3 py-2.5 text-right font-semibold">Jumlah</th>
                <th className="px-4 py-2.5 text-right font-semibold">Nilai</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {list.data.items.map((w) => (
                <tr key={w.id}>
                  <td className="whitespace-nowrap px-4 py-2.5 tabular-nums text-muted">
                    {fmtTime(w.createdAt)}
                  </td>
                  <td className="px-3 py-2.5">
                    <p className="font-semibold">{w.item.name}</p>
                    {(w.note || w.createdBy) && (
                      <p className="text-xs text-muted">
                        {[w.note, w.createdBy].filter(Boolean).join(' · ')}
                      </p>
                    )}
                  </td>
                  <td className="px-3 py-2.5">
                    {w.reasonLabel}
                    {w.source && <p className="text-xs text-muted">{w.source}</p>}
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{q(w.qty, w.item.unit)}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{rp(w.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {adding && location && (
        <WasteDialog locationId={locationId} locationName={location.name} onClose={() => setAdding(false)} />
      )}
    </>
  );
}
