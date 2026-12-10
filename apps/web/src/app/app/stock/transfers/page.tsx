'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeftRight, ArrowRight, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { useRevealOnNarrow } from '@/lib/hooks';
import { api, ApiError } from '@/lib/api';
import { newKey, rp } from '@/lib/sales';
import { fmtTime, parseQty, q, type BaseUnit, type StockLocation, locLabel } from '@/lib/stock';
import { ItemSelect, UnitSelect, useItems, useStockRefresh } from '@/components/stock/dialogs';
import { useStock } from '@/components/stock/shell';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';
import { Badge, EmptyState, ErrorState, TableSkeleton } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

interface Transfer {
  id: string;
  code: string;
  status: 'requested' | 'approved' | 'sent' | 'received' | 'cancelled';
  from: { id: string; name: string };
  to: { id: string; name: string };
  note: string | null;
  requestedBy: string | null;
  requestedAt: string;
  approvedBy: string | null;
  approvedAt: string | null;
  sentBy: string | null;
  sentAt: string | null;
  receivedBy: string | null;
  receivedAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  value: number;
  lines: {
    id: string;
    item: { id: string; name: string; unit: BaseUnit };
    qtyRequested: number;
    qtySent: number | null;
    qtyReceived: number | null;
    unitCost: number | null;
    batches: { code: string; expiresOn: string | null; qty: number }[] | null;
  }[];
  can: { approve: boolean; send: boolean; receive: boolean; cancel: boolean };
}

const STATUS: Record<Transfer['status'], [string, 'neutral' | 'info' | 'warning' | 'success' | 'danger']> = {
  requested: ['Menunggu persetujuan', 'warning'],
  approved: ['Disetujui, siap kirim', 'info'],
  sent: ['Dalam perjalanan', 'info'],
  received: ['Diterima', 'success'],
  cancelled: ['Dibatalkan', 'neutral'],
};

export default function TransfersPage() {
  const { locationId, perms } = useStock();
  const [status, setStatus] = useState('open');
  const list = useQuery({
    queryKey: ['transfers', locationId, status],
    queryFn: () =>
      api.get<Transfer[]>(
        `/inventory/transfers?locationId=${locationId}${status ? `&status=${status}` : ''}`,
      ),
    enabled: !!locationId,
  });
  const [sel, setSel] = useState<string | null>(null);
  const panelRef = useRevealOnNarrow<HTMLDivElement>(sel);
  const [creating, setCreating] = useState(false);
  const current = list.data?.find((t) => t.id === sel) ?? null;
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Select
          className="w-56"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          aria-label="Status transfer"
        >
          <option value="open">Belum selesai</option>
          <option value="received">Diterima</option>
          <option value="cancelled">Dibatalkan</option>
          <option value="">Semua</option>
        </Select>
        <p className="min-w-60 max-w-3xl flex-1 text-sm text-muted">
          Transfer masuk dan keluar lokasi ini. Stok berpindah dengan HPP rata-rata lokasi asal.
        </p>
        {perms.transfer && (
          <Button variant="primary" className="ml-auto" onClick={() => setCreating(true)}>
            <Plus className="h-4 w-4" /> Minta / kirim stok
          </Button>
        )}
      </div>
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_420px]">
        <div className="overflow-hidden rounded-lg border border-border bg-surface">
          {list.isLoading ? (
            <TableSkeleton cols={5} />
          ) : list.error ? (
            <ErrorState message={list.error.message} onRetry={() => list.refetch()} />
          ) : !list.data?.length ? (
            <EmptyState
              icon={<ArrowLeftRight className="h-8 w-8" />}
              title="Tidak ada transfer"
              body="Minta stok dari gudang atau outlet lain, atau kirim kelebihan stok."
            />
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-surface-2 text-left text-xs text-muted">
                  <th className="px-4 py-2.5 font-semibold">Transfer</th>
                  <th className="px-3 py-2.5 font-semibold">Rute</th>
                  <th className="px-3 py-2.5 font-semibold">Status</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Nilai</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {list.data.map((t) => (
                  <tr
                    key={t.id}
                    className={cn('cursor-pointer', sel === t.id ? 'bg-select' : 'hover:bg-surface-2')}
                    onClick={() => setSel(t.id)}
                  >
                    <td className={cn('px-4 py-2.5', sel === t.id && 'shadow-[inset_3px_0_0_var(--copper)]')}>
                      <button
                        className="font-mono font-semibold hover:underline"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSel(t.id);
                        }}
                      >
                        {t.code}
                      </button>
                      <p className="text-xs text-muted">
                        {fmtTime(t.requestedAt)} · {t.lines.length} bahan
                      </p>
                    </td>
                    <td className="px-3 py-2.5">
                      <span className={cn(t.from.id === locationId && 'font-semibold')}>{t.from.name}</span>
                      <ArrowRight className="mx-1.5 inline h-3.5 w-3.5 text-muted" aria-label="ke" />
                      <span className={cn(t.to.id === locationId && 'font-semibold')}>{t.to.name}</span>
                    </td>
                    <td className="px-3 py-2.5">
                      <Badge tone={STATUS[t.status][1]}>{STATUS[t.status][0]}</Badge>
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{t.value ? rp(t.value) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <div ref={panelRef} className="scroll-mt-4 xl:sticky xl:top-4">
          {current ? (
            <Detail key={current.id + current.status} t={current} />
          ) : (
            <div className="hidden rounded-lg border border-dashed border-border p-6 text-sm text-muted xl:block">
              Pilih transfer untuk melihat isinya dan langkah berikutnya.
            </div>
          )}
        </div>
      </div>
      {creating && (
        <CreateDialog
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setSel(id);
            setStatus('open');
          }}
        />
      )}
    </>
  );
}

function Detail({ t }: { t: Transfer }) {
  const qc = useQueryClient();
  const refresh = useStockRefresh();
  const mode = t.can.receive ? 'receive' : t.can.send ? 'send' : null;
  const [qty, setQty] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      t.lines.map((l) => [
        l.id,
        String(mode === 'receive' ? (l.qtySent ?? 0) : l.qtyRequested).replace('.', ','),
      ]),
    ),
  );
  const [cancelReason, setCancelReason] = useState<string | null>(null);
  const act = useMutation({
    mutationFn: (a: 'approve' | 'send' | 'receive' | 'cancel') =>
      api.post<Transfer>(
        `/inventory/transfers/${t.id}/${a}`,
        a === 'approve'
          ? {}
          : a === 'cancel'
            ? { reason: cancelReason }
            : { lines: t.lines.map((l) => ({ lineId: l.id, qty: parseQty(qty[l.id] ?? '') ?? 0 })) },
      ),
    onSuccess: (r) => {
      toast.success(STATUS[r.status][0]);
      qc.invalidateQueries({ queryKey: ['transfers'] });
      refresh();
      setCancelReason(null);
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : 'Gagal'),
  });
  const steps: [string, string | null, string | null][] = [
    ['Diminta', t.requestedBy, t.requestedAt],
    ['Disetujui', t.approvedBy, t.approvedAt],
    ['Dikirim', t.sentBy, t.sentAt],
    ['Diterima', t.receivedBy, t.receivedAt],
  ];
  return (
    <aside className="rounded-lg border border-border bg-surface" aria-label={`Transfer ${t.code}`}>
      <div className="border-b border-border p-5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-mono text-lg font-bold">{t.code}</h2>
          <Badge tone={STATUS[t.status][1]}>{STATUS[t.status][0]}</Badge>
        </div>
        <p className="mt-1 text-sm">
          {t.from.name} <ArrowRight className="mx-1 inline h-3.5 w-3.5 text-muted" aria-label="ke" />{' '}
          {t.to.name}
        </p>
        {t.note && <p className="mt-2 whitespace-pre-line text-sm text-muted">{t.note}</p>}
        {t.status === 'cancelled' ? (
          <p className="mt-3 text-sm text-muted">
            Dibatalkan {t.cancelledAt && fmtTime(t.cancelledAt)}: {t.cancelReason}
          </p>
        ) : (
          <ol className="mt-4 grid grid-cols-4 gap-2 text-xs">
            {steps.map(([l, by, at]) => (
              <li
                key={l}
                className={cn('border-t-[3px] pt-1.5', at ? 'border-copper' : 'border-border text-muted')}
              >
                <p className="font-semibold">{l}</p>
                {at && <p className="text-muted">{fmtTime(at)}</p>}
                {by && <p className="truncate text-muted">{by}</p>}
              </li>
            ))}
          </ol>
        )}
      </div>
      <div className="p-5">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-muted">
              <th className="pb-2 font-semibold">Bahan</th>
              <th className="whitespace-nowrap pb-2 pl-3 text-right font-semibold">Diminta</th>
              <th className="whitespace-nowrap pb-2 pl-3 text-right font-semibold">{mode === 'send' ? 'Kirim' : 'Dikirim'}</th>
              <th className="whitespace-nowrap pb-2 pl-3 text-right font-semibold">{mode === 'receive' ? 'Terima' : 'Diterima'}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {t.lines.map((l) => (
              <tr key={l.id}>
                <td className="py-2 pr-2">
                  <p className="font-medium">{l.item.name}</p>
                  {l.batches?.length ? (
                    <p className="font-mono text-xs text-muted">{l.batches.map((b) => b.code).join(', ')}</p>
                  ) : null}
                </td>
                <td className="whitespace-nowrap py-2 pl-3 text-right tabular-nums text-muted">{q(l.qtyRequested, l.item.unit)}</td>
                <td className="whitespace-nowrap py-2 pl-3 text-right tabular-nums">
                  {mode === 'send' ? (
                    <QtyCell
                      value={qty[l.id] ?? ''}
                      onChange={(v) => setQty({ ...qty, [l.id]: v })}
                      unit={l.item.unit}
                      label={`Jumlah kirim ${l.item.name}`}
                    />
                  ) : l.qtySent === null ? (
                    '—'
                  ) : (
                    q(l.qtySent, l.item.unit)
                  )}
                </td>
                <td className="whitespace-nowrap py-2 pl-3 text-right tabular-nums">
                  {mode === 'receive' ? (
                    <QtyCell
                      value={qty[l.id] ?? ''}
                      onChange={(v) => setQty({ ...qty, [l.id]: v })}
                      unit={l.item.unit}
                      label={`Jumlah terima ${l.item.name}`}
                    />
                  ) : l.qtyReceived === null ? (
                    '—'
                  ) : (
                    <span
                      className={cn(
                        l.qtySent !== null && l.qtyReceived < l.qtySent && 'font-semibold text-danger-text',
                      )}
                    >
                      {q(l.qtyReceived, l.item.unit)}
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {mode === 'receive' && (
          <p className="mt-3 text-xs text-muted">
            Kurang dari yang dikirim? Selisihnya dicatat sebagai waste “hilang saat transfer”.
          </p>
        )}
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          {t.can.cancel && cancelReason === null && (
            <Button variant="ghost" size="sm" onClick={() => setCancelReason('')}>
              Batalkan
            </Button>
          )}
          {t.can.approve && t.status === 'requested' && (
            <Button
              size="sm"
              loading={act.isPending && act.variables === 'approve'}
              onClick={() => act.mutate('approve')}
            >
              Setujui
            </Button>
          )}
          {t.can.send && (
            <Button
              variant="primary"
              size="sm"
              loading={act.isPending && act.variables === 'send'}
              onClick={() => act.mutate('send')}
            >
              {t.status === 'requested' ? 'Setujui & kirim' : 'Kirim sekarang'}
            </Button>
          )}
          {t.can.receive && (
            <Button
              variant="primary"
              size="sm"
              loading={act.isPending && act.variables === 'receive'}
              onClick={() => act.mutate('receive')}
            >
              Terima barang
            </Button>
          )}
        </div>
        {cancelReason !== null && (
          <div className="mt-3 flex gap-2">
            <Input
              aria-label="Alasan batal"
              placeholder="Alasan batal"
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
            />
            <Button
              variant="danger"
              size="sm"
              className="h-11"
              disabled={cancelReason.trim().length < 3}
              loading={act.isPending}
              onClick={() => act.mutate('cancel')}
            >
              Batalkan
            </Button>
          </div>
        )}
      </div>
    </aside>
  );
}

function QtyCell({
  value,
  onChange,
  unit,
  label,
}: {
  value: string;
  onChange: (v: string) => void;
  unit: BaseUnit;
  label: string;
}) {
  return (
    <span className="inline-flex items-center gap-1">
      <Input
        aria-label={label}
        inputMode="decimal"
        className="h-9 w-20 px-2 text-right tabular-nums"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <span className="text-xs text-muted">{unit}</span>
    </span>
  );
}

function CreateDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const { locationId } = useStock();
  const qc = useQueryClient();
  const items = useItems();
  const all = useQuery({
    queryKey: ['stock-locations', 'transfer'],
    queryFn: () => api.get<StockLocation[]>('/inventory/locations?forTransfer=1'),
  });
  const others = (all.data ?? []).filter((l) => l.id !== locationId);
  const [dir, setDir] = useState<'in' | 'out'>('in');
  const [other, setOther] = useState('');
  const [note, setNote] = useState('');
  const [lines, setLines] = useState([{ k: newKey(), itemId: '', qty: '', unit: '' }]);
  const [error, setError] = useState('');
  const byId = (id: string) => items.data?.find((i) => i.id === id);
  const otherId = other || others[0]?.id || '';
  const ready =
    otherId &&
    lines.every((l) => l.itemId && (parseQty(l.qty) ?? 0) > 0) &&
    new Set(lines.map((l) => l.itemId)).size === lines.length;
  const save = useMutation({
    mutationFn: () =>
      api.post<Transfer>('/inventory/transfers', {
        fromLocationId: dir === 'in' ? otherId : locationId,
        toLocationId: dir === 'in' ? locationId : otherId,
        note: note.trim() || null,
        lines: lines.map((l) => ({
          itemId: l.itemId,
          qty: parseQty(l.qty),
          unit: l.unit || byId(l.itemId)?.baseUnit,
        })),
      }),
    onSuccess: (t) => {
      toast.success(`${t.code} dibuat`);
      qc.invalidateQueries({ queryKey: ['transfers'] });
      onCreated(t.id);
      onClose();
    },
    onError: (e) =>
      setError(
        e instanceof ApiError && e.details?.fields
          ? (Object.values(e.details.fields)[0] ?? e.message)
          : e instanceof Error
            ? e.message
            : 'Gagal',
      ),
  });
  return (
    <Dialog
      open
      wide
      onOpenChange={(o) => !o && onClose()}
      title="Transfer stok"
      description="Permintaan menunggu persetujuan lokasi asal. Stok baru berpindah saat dikirim."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Batal
          </Button>
          <Button variant="primary" disabled={!ready} loading={save.isPending} onClick={() => save.mutate()}>
            {dir === 'in' ? 'Kirim permintaan' : 'Buat transfer keluar'}
          </Button>
        </>
      }
    >
      {!all.isLoading && !others.length ? (
        <p className="text-sm text-muted">
          Belum ada lokasi lain. Tambahkan outlet atau gudang pusat di tab Lokasi.
        </p>
      ) : (
        <>
          <div className="mb-4 grid gap-3 sm:grid-cols-[auto_1fr] sm:items-end">
            <div className="flex gap-2" role="radiogroup" aria-label="Arah">
              {(
                [
                  ['in', 'Minta ke lokasi ini'],
                  ['out', 'Kirim dari lokasi ini'],
                ] as const
              ).map(([k, l]) => (
                <button
                  key={k}
                  role="radio"
                  aria-checked={dir === k}
                  onClick={() => setDir(k)}
                  className={`h-11 rounded-md border px-3 text-sm font-semibold ${dir === k ? 'border-primary bg-select text-primary-text' : 'border-border bg-raised text-muted'}`}
                >
                  {l}
                </button>
              ))}
            </div>
            <Field label={dir === 'in' ? 'Dari' : 'Ke'} htmlFor="tr-other">
              <Select id="tr-other" value={otherId} onChange={(e) => setOther(e.target.value)}>
                {others.map((l) => (
                  <option key={l.id} value={l.id}>
                    {locLabel(l)}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <div className="space-y-2">
            {lines.map((l, i) => (
              <div
                key={l.k}
                className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_110px_112px_40px] sm:items-end"
              >
                <Field label={`Bahan ${i + 1}`} htmlFor={`tr-it-${l.k}`}>
                  <ItemSelect
                    id={`tr-it-${l.k}`}
                    items={items.data ?? []}
                    value={l.itemId}
                    onChange={(v) =>
                      setLines(
                        lines.map((x) =>
                          x.k === l.k ? { ...x, itemId: v, unit: byId(v)?.baseUnit ?? '' } : x,
                        ),
                      )
                    }
                  />
                </Field>
                <Field label="Jumlah" htmlFor={`tr-q-${l.k}`}>
                  <Input
                    id={`tr-q-${l.k}`}
                    inputMode="decimal"
                    className="text-right tabular-nums"
                    value={l.qty}
                    onChange={(e) =>
                      setLines(lines.map((x) => (x.k === l.k ? { ...x, qty: e.target.value } : x)))
                    }
                  />
                </Field>
                <div className="space-y-1.5">
                  <span className="block text-sm font-semibold">Satuan</span>
                  <UnitSelect
                    item={byId(l.itemId)}
                    value={l.unit}
                    onChange={(u) => setLines(lines.map((x) => (x.k === l.k ? { ...x, unit: u } : x)))}
                    label={`Satuan transfer ${i + 1}`}
                  />
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-11"
                  aria-label={`Hapus baris ${i + 1}`}
                  disabled={lines.length === 1}
                  onClick={() => setLines(lines.filter((x) => x.k !== l.k))}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            ))}
          </div>
          <Button
            variant="ghost"
            size="sm"
            className="mt-3"
            onClick={() => setLines([...lines, { k: newKey(), itemId: '', qty: '', unit: '' }])}
          >
            <Plus className="h-4 w-4" /> Tambah baris
          </Button>
          <div className="mt-4">
            <Field label="Catatan (opsional)" htmlFor="tr-note">
              <Input id="tr-note" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
            </Field>
          </div>
          {error && (
            <p className="mt-3 text-sm text-danger-text" role="alert">
              {error}
            </p>
          )}
        </>
      )}
    </Dialog>
  );
}
