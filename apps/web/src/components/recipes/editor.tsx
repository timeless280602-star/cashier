'use client';
import { useMutation } from '@tanstack/react-query';
import { ChevronDown, ChevronUp, Plus, SlidersHorizontal, Trash2 } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { api, ApiError } from '@/lib/api';
import { newKey, ORDER_TYPE_LABEL, rp } from '@/lib/sales';
import { parseQty, unitChoices, type InventoryItem } from '@/lib/stock';
import { ItemSelect, useItems, useStockRefresh } from '@/components/stock/dialogs';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import type { OrderTypeKey, RecipeLine } from './types';

interface Draft {
  k: string;
  itemId: string;
  qty: string;
  unit: string;
  conditions: { optionId: string; selected: boolean }[];
  orderTypes: OrderTypeKey[];
  open: boolean;
}

const fromLine = (l: RecipeLine): Draft => ({
  k: newKey(),
  itemId: l.itemId,
  qty: String(l.qty).replace('.', ','),
  unit: l.unit,
  conditions: l.conditions,
  orderTypes: l.orderTypes,
  open: false,
});
const blank = (): Draft => ({
  k: newKey(),
  itemId: '',
  qty: '',
  unit: '',
  conditions: [],
  orderTypes: [],
  open: false,
});

export interface OptionChoice {
  id: string;
  name: string;
  group: string;
}

/**
 * Recipe lines editor. Saving always creates a new version: past orders keep the recipe they were made with.
 * Lines may apply only when an option is (not) chosen, or only for some order types (a cup and lid for takeaway).
 */
export function RecipeEditor({
  endpoint,
  initial,
  options,
  costOf,
  title,
  onSaved,
}: {
  endpoint: string;
  initial: RecipeLine[];
  /** options that conditions may refer to; empty for an add-on option's own recipe */
  options: OptionChoice[];
  costOf: (item: InventoryItem) => number;
  title: string;
  onSaved: () => void;
}) {
  const items = useItems();
  const refresh = useStockRefresh();
  const [lines, setLines] = useState<Draft[]>(() => (initial.length ? initial.map(fromLine) : [blank()]));
  const [when, setWhen] = useState<'now' | 'later'>('now');
  const [at, setAt] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<{ text: string; line?: number } | null>(null);
  const baseline = useRef(JSON.stringify(initial.map((l) => [l.itemId, l.qty, l.conditions, l.orderTypes])));
  const byId = (id: string) => items.data?.find((i) => i.id === id);
  const upd = (k: string, p: Partial<Draft>) =>
    setLines((ls) => ls.map((l) => (l.k === k ? { ...l, ...p } : l)));

  const parsed = useMemo(
    () =>
      lines.map((l) => {
        const it = byId(l.itemId);
        const v = parseQty(l.qty);
        const f = it
          ? (unitChoices(it.baseUnit, it.units).find((c) => c.name === (l.unit || it.baseUnit))?.factor ?? 1)
          : 1;
        const qty = v === null ? null : Math.round(v * f * 1000) / 1000;
        return { d: l, it, qty, cost: it && qty ? Math.round(qty * costOf(it)) : 0 };
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lines, items.data],
  );
  const filled = parsed.filter((p) => p.d.itemId);
  const valid = filled.every((p) => p.qty !== null && p.qty > 0) && (when === 'now' || !!at);
  const baseCost = filled
    .filter((p) => !p.d.conditions.some((c) => c.selected) && !p.d.orderTypes.length)
    .reduce((a, p) => a + p.cost, 0);
  const dirty =
    JSON.stringify(filled.map((p) => [p.d.itemId, p.qty, p.d.conditions, p.d.orderTypes])) !==
      baseline.current || when === 'later';

  const save = useMutation({
    mutationFn: () =>
      api.put<{ version: number; effectiveFrom: string }>(endpoint, {
        lines: filled.map((p) => ({
          itemId: p.d.itemId,
          qty: p.qty,
          conditions: p.d.conditions,
          orderTypes: p.d.orderTypes,
        })),
        ...(when === 'later' && at ? { effectiveFrom: new Date(at).toISOString() } : {}),
        note: note.trim() || null,
      }),
    onSuccess: (r) => {
      const future = new Date(r.effectiveFrom).getTime() > Date.now() + 60_000;
      toast.success(
        future
          ? `Resep v${r.version} dijadwalkan ${new Date(r.effectiveFrom).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' })}`
          : `Resep v${r.version} berlaku sekarang`,
      );
      setError(null);
      setNote('');
      setWhen('now');
      refresh();
      onSaved();
    },
    onError: (e) => {
      const li =
        e instanceof ApiError ? (e.details as { lineIndex?: unknown } | undefined)?.lineIndex : undefined;
      const line = typeof li === 'number' ? li : undefined;
      setError({
        text:
          e instanceof ApiError && e.details?.fields
            ? (Object.values(e.details.fields)[0] ?? e.message)
            : e instanceof Error
              ? e.message
              : 'Gagal menyimpan',
        line,
      });
    },
  });

  const optName = (id: string) => options.find((o) => o.id === id)?.name ?? 'pilihan terhapus';
  return (
    <section aria-label={title}>
      <ol className="divide-y divide-border rounded-md border border-border">
        {parsed.map(({ d, it, cost }, i) => {
          const choices = it ? unitChoices(it.baseUnit, it.units) : [];
          const rules = [
            ...d.conditions.map((c) => `${c.selected ? 'jika' : 'kecuali'} ${optName(c.optionId)}`),
            ...(d.orderTypes.length ? [`hanya ${d.orderTypes.map((t) => ORDER_TYPE_LABEL[t]).join('/')}`] : []),
          ];
          const bad = error?.line !== undefined && error.line === filled.findIndex((f) => f.d.k === d.k);
          return (
            <li key={d.k} className={cn('space-y-2 p-3', bad && 'bg-danger-bg/40')}>
              <div className="flex items-center gap-2">
                <span className="w-5 shrink-0 text-xs tabular-nums text-muted">{i + 1}</span>
                <div className="min-w-0 flex-1">
                  {items.data && (
                    <ItemSelect
                      id={`rl-${d.k}`}
                      label={`Bahan baris ${i + 1}`}
                      items={items.data}
                      value={d.itemId}
                      onChange={(v) => upd(d.k, { itemId: v, unit: byId(v)?.baseUnit ?? '' })}
                    />
                  )}
                </div>
                <LineActions d={d} upd={upd} remove={() => setLines((ls) => ls.filter((x) => x.k !== d.k))} />
              </div>
              <div className="flex items-center gap-2 pl-7">
                <QtyCell d={d} choices={choices} upd={upd} i={i} />
                <p className={cn('min-w-0 flex-1 truncate text-xs', rules.length ? 'text-copper' : 'text-muted')}>{rules.length ? rules.join(' · ') : 'Semua pesanan'}</p>
                <span className="w-20 text-right text-sm tabular-nums">{cost ? rp(cost) : '—'}</span>
              </div>
              {d.open && (
                <div className="ml-7 grid gap-3 rounded-md bg-surface-2 p-3">
                  {options.length > 0 && (
                    <div>
                      <p className="mb-1.5 text-xs font-semibold text-muted">Hanya dipakai bila pilihan…</p>
                      <ul className="space-y-1.5">
                        {d.conditions.map((c, ci) => (
                          <li key={ci} className="flex items-center gap-1.5">
                            <Select
                              aria-label="Syarat"
                              className="h-9 w-32"
                              value={c.selected ? 'yes' : 'no'}
                              onChange={(e) => upd(d.k, { conditions: d.conditions.map((x, xi) => (xi === ci ? { ...x, selected: e.target.value === 'yes' } : x)) })}
                            >
                              <option value="yes">dipilih</option>
                              <option value="no">tidak dipilih</option>
                            </Select>
                            <Select
                              aria-label="Pilihan"
                              className="h-9 min-w-0 flex-1"
                              value={c.optionId}
                              onChange={(e) => upd(d.k, { conditions: d.conditions.map((x, xi) => (xi === ci ? { ...x, optionId: e.target.value } : x)) })}
                            >
                              {options.map((o) => (
                                <option key={o.id} value={o.id}>
                                  {o.group}: {o.name}
                                </option>
                              ))}
                            </Select>
                            <button
                              type="button"
                              className="rounded p-1.5 text-muted hover:text-danger-text"
                              aria-label="Hapus syarat"
                              onClick={() => upd(d.k, { conditions: d.conditions.filter((_, xi) => xi !== ci) })}
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </li>
                        ))}
                      </ul>
                      {d.conditions.length < 4 && (
                        <Button type="button" size="sm" variant="ghost" onClick={() => upd(d.k, { conditions: [...d.conditions, { optionId: options[0]!.id, selected: true }] })}>
                          <Plus className="h-4 w-4" /> Syarat pilihan
                        </Button>
                      )}
                    </div>
                  )}
                  <fieldset>
                    <legend className="mb-1.5 text-xs font-semibold text-muted">Jenis pesanan (kosong = semua)</legend>
                    <div className="flex flex-wrap gap-1.5">
                      {(Object.keys(ORDER_TYPE_LABEL) as OrderTypeKey[]).map((t) => {
                        const on = d.orderTypes.includes(t);
                        return (
                          <button
                            key={t}
                            type="button"
                            aria-pressed={on}
                            onClick={() => upd(d.k, { orderTypes: on ? d.orderTypes.filter((x) => x !== t) : [...d.orderTypes, t] })}
                            className={cn('min-h-9 rounded-md border px-2.5 text-sm', on ? 'border-copper bg-select font-semibold' : 'border-border bg-surface')}
                          >
                            {ORDER_TYPE_LABEL[t]}
                          </button>
                        );
                      })}
                    </div>
                  </fieldset>
                </div>
              )}
            </li>
          );
        })}
      </ol>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        {lines.length < 40 && (
          <Button type="button" size="sm" variant="ghost" onClick={() => setLines((ls) => [...ls, blank()])}>
            <Plus className="h-4 w-4" /> Tambah bahan
          </Button>
        )}
        <p className="text-sm text-muted">
          HPP dasar (baris tanpa syarat):{' '}
          <span className="font-semibold tabular-nums text-text">{rp(baseCost)}</span>
        </p>
      </div>

      <div className="mt-4 space-y-3 border-t border-border pt-4">
        <fieldset>
          <legend className="mb-1.5 text-sm font-semibold">Mulai berlaku</legend>
          <div className="flex flex-wrap items-center gap-2">
            {(['now', 'later'] as const).map((w) => (
              <label
                key={w}
                className={cn(
                  'flex min-h-10 cursor-pointer items-center gap-2 rounded-md border px-3 text-sm',
                  when === w ? 'border-copper bg-select font-semibold' : 'border-border',
                )}
              >
                <input
                  type="radio"
                  name={`when-${endpoint}`}
                  checked={when === w}
                  onChange={() => setWhen(w)}
                />
                {w === 'now' ? 'Sekarang' : 'Jadwalkan'}
              </label>
            ))}
            {when === 'later' && (
              <Input
                type="datetime-local"
                aria-label="Tanggal berlaku"
                className="w-auto"
                value={at}
                min={new Date(Date.now() - new Date().getTimezoneOffset() * 60_000)
                  .toISOString()
                  .slice(0, 16)}
                onChange={(e) => setAt(e.target.value)}
              />
            )}
          </div>
        </fieldset>
        <Field label="Catatan perubahan (opsional)" htmlFor={`rnote-${endpoint}`}>
          <Input
            id={`rnote-${endpoint}`}
            value={note}
            maxLength={200}
            placeholder="mis. Ganti susu ke pemasok baru"
            onChange={(e) => setNote(e.target.value)}
          />
        </Field>
        {error && (
          <p role="alert" className="text-sm text-danger-text">
            {error.line !== undefined ? `Baris ${error.line + 1}: ` : ''}
            {error.text}
          </p>
        )}
        <div className="flex items-center justify-end gap-2">
          <p className="mr-auto text-xs text-muted">Pesanan yang sudah dibuat tetap memakai resep lamanya.</p>
          <Button
            variant="primary"
            disabled={!valid || !dirty}
            loading={save.isPending}
            onClick={() => save.mutate()}
          >
            Simpan versi baru
          </Button>
        </div>
      </div>
    </section>
  );
}

function QtyCell({
  d,
  choices,
  upd,
  i,
}: {
  d: Draft;
  choices: { name: string; factor: number }[];
  upd: (k: string, p: Partial<Draft>) => void;
  i: number;
}) {
  return (
    <div className="flex gap-1">
      <Input
        inputMode="decimal"
        aria-label={`Takaran baris ${i + 1}`}
        className="w-[72px] px-2 text-right tabular-nums"
        value={d.qty}
        placeholder="0"
        onChange={(e) => upd(d.k, { qty: e.target.value })}
      />
      <Select
        aria-label={`Satuan baris ${i + 1}`}
        className="w-[72px] px-1.5"
        value={d.unit}
        disabled={!choices.length}
        onChange={(e) => upd(d.k, { unit: e.target.value })}
      >
        {choices.map((c) => (
          <option key={c.name} value={c.name}>
            {c.name}
          </option>
        ))}
      </Select>
    </div>
  );
}

function LineActions({ d, upd, remove }: { d: Draft; upd: (k: string, p: Partial<Draft>) => void; remove: () => void }) {
  const has = d.conditions.length > 0 || d.orderTypes.length > 0;
  return (
    <div className="flex shrink-0">
      <button
        type="button"
        className={cn('flex min-h-10 items-center gap-1 rounded px-2 text-xs font-semibold hover:bg-surface-2', has || d.open ? 'text-copper' : 'text-muted')}
        aria-expanded={d.open}
        onClick={() => upd(d.k, { open: !d.open })}
      >
        <SlidersHorizontal className="h-4 w-4" aria-hidden /> Syarat {d.open ? <ChevronUp className="h-3.5 w-3.5" aria-hidden /> : <ChevronDown className="h-3.5 w-3.5" aria-hidden />}
      </button>
      <button type="button" className="rounded p-2 text-muted hover:text-danger-text" aria-label={`Hapus baris`} onClick={remove}>
        <Trash2 className="h-4 w-4" />
      </button>
    </div>
  );
}
