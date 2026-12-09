'use client';
import { useQuery } from '@tanstack/react-query';
import { History } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { api, qs, type Page } from '@/lib/api';
import { rp } from '@/lib/sales';
import { fmtTime, MOVE_KIND, q, sq, type Movement } from '@/lib/stock';
import { ItemSelect, useItems } from '@/components/stock/dialogs';
import { useStock } from '@/components/stock/shell';
import { Input, Select } from '@/components/ui/input';
import { Badge, EmptyState, ErrorState, Pagination, TableSkeleton } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

export default function MovementsPage() {
  return (
    <Suspense>
      <Movements />
    </Suspense>
  );
}

function Movements() {
  const { locationId } = useStock();
  const sp = useSearchParams();
  const items = useItems();
  const [f, setF] = useState({ itemId: sp.get('itemId') ?? '', kind: '', from: '', to: '' });
  const [page, setPage] = useState(1);
  const set = (k: keyof typeof f, v: string) => {
    setF({ ...f, [k]: v });
    setPage(1);
  };
  const iso = (d: string, end = false) =>
    d ? new Date(`${d}T00:00:00`).getTime() + (end ? 86_400_000 : 0) : null;
  const list = useQuery({
    queryKey: ['movements', locationId, f, page],
    queryFn: () =>
      api.get<Page<Movement>>(
        `/inventory/movements${qs({ locationId, itemId: f.itemId, kind: f.kind, from: f.from ? new Date(iso(f.from)!).toISOString() : '', to: f.to ? new Date(iso(f.to, true)!).toISOString() : '', page, pageSize: 50 })}`,
      ),
    enabled: !!locationId,
    placeholderData: (p) => p,
  });
  const filtered = Object.values(f).some(Boolean);
  return (
    <div className="rounded-lg border border-border bg-surface">
      <div className="flex flex-wrap gap-3 border-b border-border p-4">
        <div className="w-64">
          <ItemSelect
            id="mv-item"
            label="Filter bahan"
            items={items.data ?? []}
            value={f.itemId}
            onChange={(v) => set('itemId', v)}
          />
        </div>
        <Select
          className="w-48"
          value={f.kind}
          onChange={(e) => set('kind', e.target.value)}
          aria-label="Jenis pergerakan"
        >
          <option value="">Semua jenis</option>
          {Object.entries(MOVE_KIND).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </Select>
        <Input
          type="date"
          className="w-40"
          value={f.from}
          onChange={(e) => set('from', e.target.value)}
          aria-label="Dari tanggal"
        />
        <Input
          type="date"
          className="w-40"
          value={f.to}
          onChange={(e) => set('to', e.target.value)}
          aria-label="Sampai tanggal"
        />
      </div>
      {list.isLoading ? (
        <TableSkeleton cols={7} rows={10} />
      ) : list.error ? (
        <ErrorState message={list.error.message} onRetry={() => list.refetch()} />
      ) : !list.data?.items.length ? (
        <EmptyState
          icon={<History className="h-8 w-8" />}
          title={filtered ? 'Tidak ada pergerakan yang cocok' : 'Belum ada pergerakan'}
          body={
            filtered ? undefined : 'Penerimaan, penjualan, waste, transfer dan opname akan tercatat di sini.'
          }
        />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-surface-2 text-left text-xs text-muted">
                <th className="px-4 py-2.5 font-semibold">Waktu</th>
                <th className="px-3 py-2.5 font-semibold">Bahan</th>
                <th className="px-3 py-2.5 font-semibold">Jenis · sumber</th>
                <th className="px-3 py-2.5 text-right font-semibold">Masuk / keluar</th>
                <th className="px-3 py-2.5 text-right font-semibold">Saldo setelah</th>
                <th className="px-3 py-2.5 text-right font-semibold">Nilai</th>
                <th className="px-4 py-2.5 font-semibold">Oleh</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {list.data.items.map((m) => (
                <tr key={m.id}>
                  <td className="whitespace-nowrap px-4 py-2.5 tabular-nums text-muted">
                    {fmtTime(m.createdAt)}
                  </td>
                  <td className="px-3 py-2.5 font-semibold">{m.item.name}</td>
                  <td className="px-3 py-2.5">
                    <span className="font-medium">{m.kindLabel}</span>
                    {m.source.label && <span className="text-muted"> · {m.source.label}</span>}
                    {m.batches?.length ? (
                      <span className="block font-mono text-xs text-muted">
                        {m.batches.map((b) => b.code).join(', ')}
                      </span>
                    ) : null}
                    {m.note && m.kind !== 'sale' && !m.source.label?.includes(m.note) && (
                      <span className="block text-xs text-muted">{m.note}</span>
                    )}
                  </td>
                  <td
                    className={cn(
                      'px-3 py-2.5 text-right font-semibold tabular-nums',
                      m.qty > 0 && 'text-success-text',
                    )}
                  >
                    {sq(m.qty, m.item.unit)}
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums">
                    <span className={cn(m.qtyAfter < 0 && 'text-danger-text')}>
                      {q(m.qtyAfter, m.item.unit)}
                    </span>
                    {m.negative && (
                      <span className="ml-1.5 align-middle">
                        <Badge tone="danger">Minus</Badge>
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums">
                    {m.value < 0 ? `−${rp(-m.value)}` : rp(m.value)}
                  </td>
                  <td className="px-4 py-2.5 text-muted">
                    {m.createdBy ?? (m.kind === 'sale' ? 'Pelanggan / sistem' : '—')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {list.data && (
        <Pagination page={page} pageSize={list.data.pageSize} total={list.data.total} onPage={setPage} />
      )}
    </div>
  );
}
